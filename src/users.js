// User accounts store (data/users.json).
//
// Each user: { id, email, passwordHash, passwordSalt, verified, verifyToken,
//              verifyTokenExpires, timezone, created, modified }.
// Passwords are hashed with Node's built-in scrypt (no external dependencies).

import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { logger } from './logger.js';
import { atomicWriteJson, backupFile, loadJsonWithRecovery, quarantineFile } from './jsonstore.js';

const scryptAsync = promisify(crypto.scrypt);

const SCHEMA_VERSION = 1;
const SCRYPT_KEYLEN = 64;
const VERIFY_TOKEN_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const RESET_TOKEN_TTL_MS = 60 * 60 * 1000; // 1 hour
const KEEP_BACKUPS = 30;

const isValidUsersDoc = (doc) => doc && typeof doc === 'object' && Array.isArray(doc.users);

let state = {
  config: null,
  users: [],
  writeChain: Promise.resolve(),
};

function nowISO() {
  return new Date().toISOString();
}

export function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function randomToken() {
  return crypto.randomBytes(32).toString('hex');
}

/** Hashes a plaintext password with a fresh random salt. Async so the scrypt work
 *  never blocks the event loop (a sync hash would stall the whole server). */
async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = await scryptAsync(String(password), salt, SCRYPT_KEYLEN);
  return { salt, hash: derived.toString('hex') };
}

/** Constant-time verification of a candidate password against a stored hash. */
export async function checkPassword(password, salt, expectedHash) {
  if (!salt || !expectedHash) return false;
  const actual = await scryptAsync(String(password), salt, SCRYPT_KEYLEN);
  const expected = Buffer.from(expectedHash, 'hex');
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

export async function init(config) {
  state.config = config;
  const res = loadJsonWithRecovery(config.usersPath, config.backupsDir, isValidUsersDoc);

  switch (res.status) {
    case 'ok':
      state.users = res.data.users;
      logger.info(`[users] loaded ${config.usersPath} (${state.users.length} users)`);
      break;
    case 'recovered':
      // The live file was corrupt; quarantine it and rebuild from the backup.
      logger.warn(`[users] recovered ${state.users?.length ?? ''} users from backup ${res.source}`);
      quarantineFile(config.usersPath);
      state.users = res.data.users;
      await persist();
      logger.warn(`[users] rebuilt ${config.usersPath} from backup (${state.users.length} users)`);
      break;
    case 'fresh':
      state.users = [];
      logger.info('[users] no users file found; starting with an empty user set');
      await persist();
      break;
    case 'corrupt':
    default:
      // Refuse to start rather than silently discard accounts. The corrupt file
      // is left in place for manual recovery.
      throw new Error(
        `users.json at ${config.usersPath} is corrupt and no valid backup was found in ${config.backupsDir}. ` +
          `Refusing to start so account data is not lost - restore a backup or fix the file, then restart.`
      );
  }
}

async function persist() {
  const payload = { version: SCHEMA_VERSION, users: state.users };
  await backupFile(state.config.usersPath, state.config.backupsDir, { keep: KEEP_BACKUPS });
  await atomicWriteJson(state.config.usersPath, payload);
}

function mutate(fn) {
  const run = state.writeChain.then(async () => {
    const result = await fn();
    await persist();
    return result;
  });
  state.writeChain = run.then(() => {}, () => {});
  return run;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Email-summary prefs for a user; opt-ins default on, weekly day defaults Sun. */
export function emailPrefs(user) {
  const p = user && user.prefs ? user.prefs : {};
  return {
    dailyEmail: p.dailyEmail !== false,
    weeklyEmail: p.weeklyEmail !== false,
    weeklyDay: WEEKDAYS.includes(p.weeklyDay) ? p.weeklyDay : 'Sun',
    // Master switch for the per-item "extra email nudging" reminders (default on).
    nudgeEmail: p.nudgeEmail !== false,
  };
}

/** Whether to send a user their per-item nudge reminders (master toggle, default on). */
export function nudgeEmailEnabled(user) {
  return emailPrefs(user).nudgeEmail;
}

/** Returns a valid IANA timezone string, or null if `tz` is not recognized. */
export function normalizeTimezone(tz) {
  if (typeof tz !== 'string' || !tz.trim()) return null;
  const name = tz.trim();
  try {
    // Throws RangeError for an unknown zone; otherwise the zone is usable.
    new Intl.DateTimeFormat('en-US', { timeZone: name });
    return name;
  } catch {
    return null;
  }
}

const FILTER_MODES = ['all', 'include', 'exclude'];

/**
 * A user's default category filter applied when opening the Actions/Projects
 * lists. Defaults to 'all' (show everything). For 'include'/'exclude' the
 * `categories` array names the categories the rule applies to ('' is the
 * "no category" bucket).
 */
export function filterDefaults(user) {
  const fd = user && user.prefs ? user.prefs.filterDefaults : null;
  const mode = fd && FILTER_MODES.includes(fd.mode) ? fd.mode : 'all';
  if (mode === 'all') return { mode: 'all', categories: [] };
  const categories = fd && Array.isArray(fd.categories) ? fd.categories.filter((c) => typeof c === 'string') : [];
  return { mode, categories };
}

/**
 * Which summary (if any) to send a user today, in timezone `tz`:
 *  - 'weekly' on their chosen weekly-review day (when weekly is on),
 *  - otherwise 'daily' (when daily is on),
 *  - else null (send nothing).
 */
export function scheduledSummaryType(user, tz) {
  const prefs = emailPrefs(user);
  const today = new Intl.DateTimeFormat('en-US', { timeZone: tz || 'UTC', weekday: 'short' }).format(new Date());
  if (prefs.weeklyEmail && today === prefs.weeklyDay) return 'weekly';
  if (prefs.dailyEmail) return 'daily';
  return null;
}

/** Public-safe projection of a user (never exposes hash/salt/token). */
export function publicUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    email: user.email,
    verified: !!user.verified,
    timezone: user.timezone || null,
    prefs: { ...emailPrefs(user), filterDefaults: filterDefaults(user) },
  };
}

export function findByEmail(email) {
  const e = normalizeEmail(email);
  return state.users.find((u) => u.email === e) || null;
}

export function findById(id) {
  return state.users.find((u) => u.id === id) || null;
}

export function listVerified() {
  return state.users.filter((u) => u.verified);
}

/**
 * Creates a new user. Returns { user } on success or { error } if the email
 * already exists. `verified` controls whether a verify token is issued.
 */
export function createUser({ email, password, verified = false, timezone = null }) {
  return mutate(async () => {
    const normEmail = normalizeEmail(email);
    if (findByEmail(normEmail)) return { error: 'email already registered' };

    const { salt, hash } = await hashPassword(password);
    const ts = nowISO();
    const user = {
      id: crypto.randomUUID(),
      email: normEmail,
      passwordHash: hash,
      passwordSalt: salt,
      verified: !!verified,
      verifyToken: verified ? null : randomToken(),
      verifyTokenExpires: verified ? null : new Date(Date.now() + VERIFY_TOKEN_TTL_MS).toISOString(),
      timezone,
      created: ts,
      modified: ts,
    };
    state.users.push(user);
    logger.info(`[users] created user ${user.id} <${user.email}> (verified=${user.verified})`);
    return { user };
  });
}

/** Issues a fresh verification token for an unverified user. Returns the token. */
export function refreshVerifyToken(id) {
  return mutate(async () => {
    const user = findById(id);
    if (!user || user.verified) return null;
    user.verifyToken = randomToken();
    user.verifyTokenExpires = new Date(Date.now() + VERIFY_TOKEN_TTL_MS).toISOString();
    user.modified = nowISO();
    logger.info(`[users] refreshed verify token for ${user.id} <${user.email}>`);
    return user.verifyToken;
  });
}

/**
 * Marks the user owning `token` as verified. Returns { user } on success, or
 * { error } if the token is unknown/expired.
 */
export function verifyByToken(token) {
  return mutate(async () => {
    if (!token) return { error: 'missing token' };
    const user = state.users.find((u) => u.verifyToken === token);
    if (!user) return { error: 'invalid or already-used link' };
    if (user.verifyTokenExpires && Date.parse(user.verifyTokenExpires) < Date.now()) {
      return { error: 'this confirmation link has expired' };
    }
    user.verified = true;
    user.verifyToken = null;
    user.verifyTokenExpires = null;
    user.modified = nowISO();
    logger.info(`[users] verified user ${user.id} <${user.email}>`);
    return { user };
  });
}

/** Issues a one-hour password-reset token for an existing user. Returns the token. */
export function setResetToken(id) {
  return mutate(async () => {
    const user = findById(id);
    if (!user) return null;
    user.resetToken = randomToken();
    user.resetTokenExpires = new Date(Date.now() + RESET_TOKEN_TTL_MS).toISOString();
    user.modified = nowISO();
    logger.info(`[users] issued password-reset token for ${user.id} <${user.email}>`);
    return user.resetToken;
  });
}

/**
 * Sets a new password for the user owning a valid reset token. A successful
 * reset also confirms the email (the user proved ownership of the inbox).
 * Returns { user } or { error }.
 */
export function resetPasswordByToken(token, newPassword) {
  return mutate(async () => {
    if (!token) return { error: 'missing token' };
    const user = state.users.find((u) => u.resetToken === token);
    if (!user) return { error: 'invalid or already-used link' };
    if (user.resetTokenExpires && Date.parse(user.resetTokenExpires) < Date.now()) {
      return { error: 'this reset link has expired' };
    }
    const { salt, hash } = await hashPassword(newPassword);
    user.passwordSalt = salt;
    user.passwordHash = hash;
    user.resetToken = null;
    user.resetTokenExpires = null;
    user.verified = true;
    user.modified = nowISO();
    logger.info(`[users] password reset for ${user.id} <${user.email}>`);
    return { user };
  });
}

/**
 * Updates a user's email-summary preferences. Only boolean fields present in the
 * patch are applied. Returns the user, or null if not found.
 */
export function setEmailPrefs(id, { dailyEmail, weeklyEmail, weeklyDay, nudgeEmail } = {}) {
  return mutate(async () => {
    const user = findById(id);
    if (!user) return null;
    if (!user.prefs || typeof user.prefs !== 'object') user.prefs = {};
    if (typeof dailyEmail === 'boolean') user.prefs.dailyEmail = dailyEmail;
    if (typeof weeklyEmail === 'boolean') user.prefs.weeklyEmail = weeklyEmail;
    if (typeof weeklyDay === 'string' && WEEKDAYS.includes(weeklyDay)) user.prefs.weeklyDay = weeklyDay;
    if (typeof nudgeEmail === 'boolean') user.prefs.nudgeEmail = nudgeEmail;
    user.modified = nowISO();
    const p = emailPrefs(user);
    logger.info(
      `[users] updated email prefs for ${user.id} <${user.email}> (daily=${p.dailyEmail}, weekly=${p.weeklyEmail}, weeklyDay=${p.weeklyDay}, nudge=${p.nudgeEmail})`
    );
    return user;
  });
}

/** Sets a user's timezone (an IANA name, already validated). Returns the user or null. */
export function setTimezone(id, timezone) {
  return mutate(async () => {
    const user = findById(id);
    if (!user) return null;
    user.timezone = timezone;
    user.modified = nowISO();
    logger.info(`[users] set timezone for ${user.id} <${user.email}> -> ${timezone}`);
    return user;
  });
}

/**
 * Stores a user's default category filter ({ mode, categories }). The caller is
 * responsible for validating/normalizing the value. Returns the user, or null
 * if not found.
 */
export function setFilterDefaults(id, defaults) {
  return mutate(async () => {
    const user = findById(id);
    if (!user) return null;
    if (!user.prefs || typeof user.prefs !== 'object') user.prefs = {};
    user.prefs.filterDefaults = defaults;
    user.modified = nowISO();
    logger.info(
      `[users] updated filter defaults for ${user.id} <${user.email}> (mode=${defaults.mode}, ${defaults.categories.length} categories)`
    );
    return user;
  });
}

/** Sets a new password directly (used by the authenticated change-password flow). */
export function setPassword(id, newPassword) {
  return mutate(async () => {
    const user = findById(id);
    if (!user) return false;
    const { salt, hash } = await hashPassword(newPassword);
    user.passwordSalt = salt;
    user.passwordHash = hash;
    user.modified = nowISO();
    logger.info(`[users] password changed for ${user.id} <${user.email}>`);
    return true;
  });
}
