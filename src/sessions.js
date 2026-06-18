// Session token store (data/sessions.json).
//
// Maps an opaque bearer token -> { userId, created, expires }. Persisted so a
// server restart does not log everyone out. Tokens are random 256-bit values.

import crypto from 'node:crypto';
import { logger } from './logger.js';
import { atomicWriteJson, loadJsonWithRecovery, quarantineFile } from './jsonstore.js';

// Sessions are long-lived and "sliding": each time a user returns, the expiry is
// pushed forward, so they stay signed in indefinitely as long as they visit at
// least once every 400 days (the max a browser will retain a cookie anyway).
const SESSION_TTL_MS = 400 * 24 * 60 * 60 * 1000; // 400 days
const RENEW_AFTER_MS = 24 * 60 * 60 * 1000; // only slide (and re-persist) once a day

export function getSessionTtlMs() {
  return SESSION_TTL_MS;
}

const isValidSessionsDoc = (doc) => doc && typeof doc === 'object' && doc.sessions && typeof doc.sessions === 'object';

let state = {
  config: null,
  sessions: {}, // token -> { userId, created, expires }
  writeChain: Promise.resolve(),
};

function isExpired(session) {
  return !session || !session.expires || Date.parse(session.expires) < Date.now();
}

export async function init(config) {
  state.config = config;
  const res = loadJsonWithRecovery(config.sessionsPath, config.backupsDir, isValidSessionsDoc);

  if (res.status === 'ok' || res.status === 'recovered') {
    state.sessions = res.data.sessions;
    if (res.status === 'recovered') logger.warn(`[sessions] recovered sessions from backup ${res.source}`);
  } else if (res.status === 'corrupt') {
    // Sessions are ephemeral: quarantine the bad file and start fresh (everyone
    // simply needs to sign in again). This never risks user data.
    logger.error('[sessions] sessions file is corrupt; quarantining and starting fresh');
    quarantineFile(config.sessionsPath);
    state.sessions = {};
  } else {
    state.sessions = {};
  }

  const before = Object.keys(state.sessions).length;
  pruneExpired();
  logger.info(`[sessions] loaded ${before} session(s); ${Object.keys(state.sessions).length} active after pruning`);
  await persist();
}

function pruneExpired() {
  let removed = 0;
  for (const [token, session] of Object.entries(state.sessions)) {
    if (isExpired(session)) {
      delete state.sessions[token];
      removed++;
    }
  }
  return removed;
}

async function persist() {
  // No per-write backups for sessions: writes are frequent and ephemeral, and a
  // corrupt sessions file safely resets to empty on next start.
  await atomicWriteJson(state.config.sessionsPath, { sessions: state.sessions });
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

/** Creates a new session for a user and returns its token. */
export function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  return mutate(async () => {
    state.sessions[token] = {
      userId,
      created: new Date().toISOString(),
      expires: new Date(Date.now() + SESSION_TTL_MS).toISOString(),
    };
    logger.info(`[sessions] created session for user ${userId}`);
    return token;
  });
}

/** Returns the userId for a valid token, or null if missing/expired. */
export function userIdForToken(token) {
  const resolved = resolveSession(token);
  return resolved ? resolved.userId : null;
}

/**
 * Resolves a token to { userId, renewed }, or null if missing/expired. Slides the
 * expiry forward (and re-persists) when it hasn't been renewed in the last day,
 * keeping active users signed in. `renewed` lets callers refresh the cookie too.
 */
export function resolveSession(token) {
  if (!token) return null;
  const session = state.sessions[token];
  if (isExpired(session)) {
    if (session) {
      // Lazily drop the expired entry (fire-and-forget persist).
      delete state.sessions[token];
      mutate(async () => {});
    }
    return null;
  }
  let renewed = false;
  const lastRenewed = Date.parse(session.expires) - SESSION_TTL_MS;
  if (Number.isNaN(lastRenewed) || Date.now() - lastRenewed >= RENEW_AFTER_MS) {
    session.expires = new Date(Date.now() + SESSION_TTL_MS).toISOString();
    renewed = true;
    mutate(async () => {}); // persist the slid expiry (fire-and-forget)
  }
  return { userId: session.userId, renewed };
}

/** Destroys a single session (logout). */
export function destroySession(token) {
  if (!token || !state.sessions[token]) return Promise.resolve(false);
  return mutate(async () => {
    delete state.sessions[token];
    logger.info('[sessions] destroyed a session');
    return true;
  });
}

/** Destroys all sessions belonging to a user (e.g. after a password change/reset). */
export function destroyAllForUser(userId) {
  return mutate(async () => {
    let removed = 0;
    for (const [token, session] of Object.entries(state.sessions)) {
      if (session.userId === userId) {
        delete state.sessions[token];
        removed++;
      }
    }
    logger.info(`[sessions] destroyed ${removed} session(s) for user ${userId}`);
    return removed;
  });
}
