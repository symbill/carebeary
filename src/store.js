// Per-user GTD data store.
//
// Each user's items live in data/users/<userId>/gtd.json, with timestamped
// backups in data/users/<userId>/backups/. Items are projects or next actions:
//   { id, title, description, category, created, modified, deleted }
// Soft-deleted items keep a `deleted` timestamp and are filtered out of reads.
//
// Categories are stored centrally per user as a dictionary keyed by name:
//   categories: { "<name>": { color: "#rrggbb" } }
// The color lives on the category (not the item), so it is shared by every item
// that uses that name. A category persists even when no item references it (e.g.
// after deleting the last item that used it); it is only removed explicitly.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { logger } from './logger.js';
import { atomicWriteJson, backupFile, loadJsonWithRecovery, quarantineFile } from './jsonstore.js';

// v2 introduced the central `categories` dictionary, migrating from the older
// flat `categoryColors` map (handled transparently in normalize()).
const SCHEMA_VERSION = 2;
const KEEP_BACKUPS = 100;

const isValidGtdDoc = (doc) => doc && typeof doc === 'object' && !Array.isArray(doc);

const HEX_RE = /^#[0-9a-fA-F]{6}$/;
const isHexColor = (v) => typeof v === 'string' && HEX_RE.test(v);

// Per-item "extra email nudging": 0 = off, otherwise 1-3 reminder emails per day
// (the scheduler maps the level to noon / +9am / +4pm; see email/scheduler.js).
const clampNudges = (v) => {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= 3 ? n : 0;
};

// Theme-friendly preset colors, used to assign a fresh, distinct color to a
// category that has none yet (kept in sync with the client's palette).
const CATEGORY_PALETTE = [
  '#d1493f', '#e8651e', '#e0992a', '#c9a227', '#b5651d',
  '#8aa63c', '#5f9e4f', '#4f9e6a', '#3fa07a', '#2f9e8f',
  '#2b8aa0', '#3f88c5', '#4f6bd0', '#5b6b9e', '#6d5bd0',
  '#8a52c4', '#a84fb0', '#c2186a', '#d14d7e', '#cf6b5e',
  '#8a5a2b', '#6f6240', '#5f7a52', '#6b7280', '#4b5563',
];
const DEFAULT_CATEGORY_COLOR = '#4f9e6a';

// The first palette color not already used by an existing category, so a new
// category gets a distinct color. Falls back to the default when all are taken.
function pickCategoryColor(categories) {
  const used = new Set(Object.values(categories).map((c) => (c && c.color ? c.color.toLowerCase() : '')));
  for (const color of CATEGORY_PALETTE) {
    if (!used.has(color)) return color;
  }
  return DEFAULT_CATEGORY_COLOR;
}

let state = {
  config: null,
  // userId -> { data, writeChain, dir, gtdPath, backupsDir }
  users: new Map(),
};

function nowISO() {
  return new Date().toISOString();
}

function emptyData() {
  // `categories` maps a category name -> { color }, shared across all items that
  // use that name (the color is per category, never stored on the item).
  return { version: SCHEMA_VERSION, projects: [], actions: [], categories: {} };
}

// Returns a shallow-cloned copy of the categories dict (nested objects copied),
// safe to hand to callers without exposing the internal store object.
function copyCategories(categories) {
  const out = {};
  for (const [name, info] of Object.entries(categories || {})) out[name] = { ...info };
  return out;
}

// Ensures a category exists in the central dict. When `color` is a valid hex it
// is applied (creating or updating); otherwise a missing category is seeded with
// a fresh palette color and an existing one is left untouched.
function ensureCategory(entry, name, color) {
  if (typeof name !== 'string' || !name) return;
  const cats = entry.data.categories;
  if (!cats[name]) {
    cats[name] = { color: isHexColor(color) ? color.toLowerCase() : pickCategoryColor(cats) };
  } else if (isHexColor(color)) {
    cats[name].color = color.toLowerCase();
  }
}

// A category name not already taken, disambiguating a collision as "name (2)",
// "name (3)", and so on. Used so a rename never silently merges into another.
function uniqueCategoryName(categories, base) {
  if (!Object.prototype.hasOwnProperty.call(categories, base)) return base;
  let n = 2;
  while (Object.prototype.hasOwnProperty.call(categories, `${base} (${n})`)) n += 1;
  return `${base} (${n})`;
}

function isActive(item) {
  return !item.deleted;
}

/** Initializes the store. Per-user data is loaded lazily on first access. */
export async function init(config) {
  state.config = config;
  fs.mkdirSync(config.usersDir, { recursive: true });
  logger.info(`[store] initialized; per-user data under ${config.usersDir}`);
}

function pathsFor(userId) {
  const dir = path.join(state.config.usersDir, userId);
  return { dir, gtdPath: path.join(dir, 'gtd.json'), backupsDir: path.join(dir, 'backups') };
}

function normalize(parsed) {
  const data = emptyData();
  // Always normalize to the current schema in memory; legacy docs are upgraded
  // transparently here and written out on the user's next mutation.
  data.version = SCHEMA_VERSION;
  for (const kind of ['projects', 'actions']) {
    const list = Array.isArray(parsed[kind]) ? parsed[kind] : [];
    data[kind] = list.map((it) => ({
      id: typeof it.id === 'string' ? it.id : crypto.randomUUID(),
      title: typeof it.title === 'string' ? it.title : '',
      description: it.description ? String(it.description) : null,
      category: it.category ? String(it.category) : null,
      // "Someday / maybe" parks a project out of the active list; reviewed is the
      // timestamp of the last GTD review pass (set from the Review screen).
      someday: !!it.someday,
      // Extra email nudging level for this item (0 = off, 1-3 reminders/day).
      nudges: clampNudges(it.nudges),
      reviewed: it.reviewed || null,
      created: it.created || nowISO(),
      modified: it.modified || it.created || nowISO(),
      deleted: it.deleted || null,
    }));
  }
  // Central categories. Prefer the v2 `categories` dict; otherwise migrate the
  // legacy flat `categoryColors` map ({ name -> hex }) into it.
  const cats = data.categories;
  const src = parsed.categories;
  if (src && typeof src === 'object' && !Array.isArray(src)) {
    for (const [name, info] of Object.entries(src)) {
      if (!name || typeof name !== 'string') continue;
      const color = info && isHexColor(info.color) ? String(info.color).toLowerCase() : null;
      cats[name] = { color: color || pickCategoryColor(cats) };
    }
  } else {
    const legacy = parsed.categoryColors;
    if (legacy && typeof legacy === 'object' && !Array.isArray(legacy)) {
      for (const [name, color] of Object.entries(legacy)) {
        if (name && isHexColor(color)) cats[name] = { color: String(color).toLowerCase() };
      }
    }
  }
  // Seed any category referenced by an item but missing from the dict (e.g.
  // legacy data where a category never had a color recorded).
  for (const kind of ['projects', 'actions']) {
    for (const it of data[kind]) {
      if (it.category && !cats[it.category]) cats[it.category] = { color: pickCategoryColor(cats) };
    }
  }
  return data;
}

/** Loads (or creates) a user's data into memory and returns its entry. */
function ensureUser(userId) {
  if (!userId) throw new Error('store: userId is required');
  let entry = state.users.get(userId);
  if (entry) return entry;

  const { dir, gtdPath, backupsDir } = pathsFor(userId);
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(backupsDir, { recursive: true });

  const res = loadJsonWithRecovery(gtdPath, backupsDir, isValidGtdDoc);
  let data;
  let needsInitialPersist = false;

  switch (res.status) {
    case 'ok':
      data = normalize(res.data);
      logger.info(`[store] loaded ${gtdPath} (${data.projects.length} projects, ${data.actions.length} actions)`);
      break;
    case 'recovered':
      // Corrupt live file: quarantine it and rebuild from the newest good backup.
      logger.warn(`[store] recovering ${path.basename(dir)} gtd.json from backup ${res.source}`);
      quarantineFile(gtdPath);
      data = normalize(res.data);
      needsInitialPersist = true;
      break;
    case 'fresh':
      data = emptyData();
      logger.info(`[store] no data file for user ${userId}; creating ${gtdPath}`);
      needsInitialPersist = true;
      break;
    case 'corrupt':
    default:
      // Don't silently empty a user's items; surface the error (corrupt file kept).
      throw new Error(
        `gtd.json for user ${userId} is corrupt and no valid backup was found in ${backupsDir}. ` +
          `Restore a backup or fix the file.`
      );
  }

  entry = { data, writeChain: Promise.resolve(), dir, gtdPath, backupsDir };
  state.users.set(userId, entry);
  if (needsInitialPersist) {
    // Put the initial write on the chain so a quick first mutation persists after
    // it (not racing/clobbered by it).
    entry.writeChain = persist(entry).catch((err) =>
      logger.error(`[store] initial persist failed for ${userId}:`, err)
    );
  }
  return entry;
}

async function persist(entry) {
  await backupFile(entry.gtdPath, entry.backupsDir, { keep: KEEP_BACKUPS });
  await atomicWriteJson(entry.gtdPath, entry.data);
  logger.debug(`[store] persisted ${path.basename(entry.dir)} (${entry.data.projects.length}p/${entry.data.actions.length}a)`);
}

/** Runs a mutation for a user exclusively, persisting afterward. */
function mutate(userId, fn) {
  const entry = ensureUser(userId);
  const run = entry.writeChain.then(async () => {
    const result = await fn(entry);
    await persist(entry);
    return result;
  });
  entry.writeChain = run.then(() => {}, () => {});
  return run;
}

function listFor(entry, kind) {
  if (kind === 'projects') return entry.data.projects;
  if (kind === 'actions') return entry.data.actions;
  throw new Error(`invalid kind: ${kind}`);
}

/** Returns a copy of one active (non-deleted) item, or null if not found. */
export function getItem(userId, kind, id) {
  const entry = ensureUser(userId);
  const list = kind === 'projects' ? entry.data.projects : kind === 'actions' ? entry.data.actions : null;
  if (!list) return null;
  const item = list.find((it) => it.id === id && isActive(it));
  return item ? { ...item } : null;
}

/** Returns active (non-deleted) projects and actions for a user. */
export function getActive(userId) {
  const entry = ensureUser(userId);
  return {
    version: entry.data.version,
    projects: entry.data.projects.filter(isActive),
    actions: entry.data.actions.filter(isActive),
    categories: copyCategories(entry.data.categories),
  };
}

export function addItem(userId, kind, { title, category, description, someday, categoryColor, nudges }) {
  return mutate(userId, async (entry) => {
    const list = listFor(entry, kind);
    const ts = nowISO();
    const item = {
      id: crypto.randomUUID(),
      title,
      description: description || null,
      category: category || null,
      someday: !!someday,
      nudges: clampNudges(nudges),
      reviewed: null,
      created: ts,
      modified: ts,
      deleted: null,
    };
    list.unshift(item); // new items go to the top
    // Make sure the item's category exists centrally (applying any chosen color).
    if (item.category) ensureCategory(entry, item.category, categoryColor);
    logger.info(`[store] ${userId} added ${kind.slice(0, -1)} ${item.id} title="${item.title}"`);
    return item;
  });
}

export function updateItem(userId, kind, id, patch) {
  return mutate(userId, async (entry) => {
    const list = listFor(entry, kind);
    const idx = list.findIndex((it) => it.id === id && isActive(it));
    if (idx === -1) {
      logger.warn(`[store] ${userId} update: ${kind} id ${id} not found`);
      return null;
    }
    const item = list[idx];
    // Optional re-classification: move the item to the other kind (to the top of
    // that list), keeping its id and original created timestamp.
    const toKind = patch.toKind;
    if (toKind && toKind !== kind) {
      list.splice(idx, 1);
      listFor(entry, toKind).unshift(item);
      logger.info(`[store] ${userId} moved ${id} ${kind} -> ${toKind}`);
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'title')) item.title = patch.title;
    if (Object.prototype.hasOwnProperty.call(patch, 'category')) item.category = patch.category || null;
    if (Object.prototype.hasOwnProperty.call(patch, 'description')) item.description = patch.description || null;
    if (Object.prototype.hasOwnProperty.call(patch, 'someday')) item.someday = !!patch.someday;
    // Only touch the nudge level when the patch carries it, so partial updates
    // (e.g. a quick rename from the Review pane) leave the existing level alone.
    if (Object.prototype.hasOwnProperty.call(patch, 'nudges')) item.nudges = clampNudges(patch.nudges);
    // Ensure the (possibly new) category exists; a chosen color applies to that
    // category name, shared across every item that uses it.
    if (item.category) ensureCategory(entry, item.category, patch.categoryColor);
    item.modified = nowISO();
    logger.info(`[store] ${userId} updated ${(toKind || kind).slice(0, -1)} ${id}`);
    return item;
  });
}

/**
 * Creates a new (item-less) category. Fails if the name already exists so the
 * caller can tell the user. Returns { ok } or { ok: false, reason }.
 */
export function createCategory(userId, name, color) {
  return mutate(userId, async (entry) => {
    if (typeof name !== 'string' || !name) return { ok: false, reason: 'invalid' };
    const cats = entry.data.categories;
    if (Object.prototype.hasOwnProperty.call(cats, name)) return { ok: false, reason: 'exists' };
    cats[name] = { color: isHexColor(color) ? color.toLowerCase() : pickCategoryColor(cats) };
    logger.info(`[store] ${userId} created category "${name}"`);
    return { ok: true };
  });
}

/**
 * Renames a category, updating every item that uses it. Never merges: if the
 * requested name is already taken it is disambiguated ("name (2)", ...), so the
 * renamed category stays distinct. Returns { ok, name, disambiguated, affected }
 * where `name` is the final (possibly disambiguated) name.
 */
export function renameCategory(userId, from, to) {
  return mutate(userId, async (entry) => {
    const cats = entry.data.categories;
    if (typeof from !== 'string' || !cats[from]) {
      logger.warn(`[store] ${userId} renameCategory: "${from}" not found`);
      return { ok: false, reason: 'not-found' };
    }
    const requested = String(to);
    if (requested === from) return { ok: true, name: from, disambiguated: false, affected: 0 };

    // Remove the source first so it never counts as a collision, then pick a free
    // name (appending " (2)" etc. when the requested name already exists).
    const info = cats[from];
    delete cats[from];
    const target = uniqueCategoryName(cats, requested);
    cats[target] = { ...info };

    const ts = nowISO();
    let affected = 0;
    for (const kind of ['projects', 'actions']) {
      for (const it of entry.data[kind]) {
        if (it.category === from) {
          it.category = target;
          it.modified = ts;
          affected += 1;
        }
      }
    }
    const disambiguated = target !== requested;
    logger.info(
      `[store] ${userId} renamed category "${from}" -> "${target}"` +
        `${disambiguated ? ` (requested "${requested}", already in use)` : ''} (${affected} items)`
    );
    return { ok: true, name: target, disambiguated, affected };
  });
}

/** Sets a category's color (shared by every item that uses it). */
export function recolorCategory(userId, name, color) {
  return mutate(userId, async (entry) => {
    const cats = entry.data.categories;
    if (typeof name !== 'string' || !cats[name]) return { ok: false, reason: 'not-found' };
    if (!isHexColor(color)) return { ok: false, reason: 'bad-color' };
    cats[name].color = color.toLowerCase();
    logger.info(`[store] ${userId} recolored category "${name}" -> ${color.toLowerCase()}`);
    return { ok: true };
  });
}

/**
 * Deletes a category and removes the tag from every item that used it (the items
 * themselves are kept). Returns { ok, affected } with the count of items changed.
 */
export function deleteCategory(userId, name) {
  return mutate(userId, async (entry) => {
    const cats = entry.data.categories;
    if (typeof name !== 'string' || !cats[name]) return { ok: false, reason: 'not-found' };
    delete cats[name];
    const ts = nowISO();
    let affected = 0;
    for (const kind of ['projects', 'actions']) {
      for (const it of entry.data[kind]) {
        if (it.category === name) {
          it.category = null;
          it.modified = ts;
          affected += 1;
        }
      }
    }
    logger.info(`[store] ${userId} deleted category "${name}" (untagged ${affected} items)`);
    return { ok: true, affected };
  });
}

export function softDelete(userId, kind, id) {
  return mutate(userId, async (entry) => {
    const list = listFor(entry, kind);
    const item = list.find((it) => it.id === id && isActive(it));
    if (!item) {
      logger.warn(`[store] ${userId} soft-delete: ${kind} id ${id} not found`);
      return false;
    }
    const ts = nowISO();
    item.deleted = ts;
    item.modified = ts;
    logger.info(`[store] ${userId} soft-deleted ${kind.slice(0, -1)} ${id}`);
    return true;
  });
}

/** Marks an item reviewed (or clears it). Reviewing is metadata, so `modified`
 *  is intentionally left unchanged. */
export function setReviewed(userId, kind, id, reviewed) {
  return mutate(userId, async (entry) => {
    const list = listFor(entry, kind);
    const item = list.find((it) => it.id === id && isActive(it));
    if (!item) {
      logger.warn(`[store] ${userId} review: ${kind} id ${id} not found`);
      return null;
    }
    item.reviewed = reviewed ? nowISO() : null;
    logger.info(`[store] ${userId} ${reviewed ? 'reviewed' : 'cleared review on'} ${kind.slice(0, -1)} ${id}`);
    return item;
  });
}

export function reorder(userId, kind, ids) {
  return mutate(userId, async (entry) => {
    const list = listFor(entry, kind);
    const active = list.filter(isActive);
    const deleted = list.filter((it) => !isActive(it));
    const byId = new Map(active.map((it) => [it.id, it]));

    const ordered = [];
    for (const id of ids) {
      const item = byId.get(id);
      if (item) {
        ordered.push(item);
        byId.delete(id);
      }
    }
    for (const item of active) {
      if (byId.has(item.id)) ordered.push(item);
    }
    list.length = 0;
    list.push(...ordered, ...deleted);
    logger.info(`[store] ${userId} reordered ${kind} (${ordered.length} active items)`);
    return true;
  });
}

/**
 * Appends a batch of imported items (each { kind, title, category, description,
 * someday }) to the user's existing data in a single write. New items are added
 * to the end of their list in the given order. Returns counts of what was added.
 */
export function importItems(userId, items) {
  return mutate(userId, async (entry) => {
    const ts = nowISO();
    const fresh = { projects: [], actions: [] };
    for (const it of items) {
      const kind = it.kind === 'projects' ? 'projects' : 'actions';
      const item = {
        id: crypto.randomUUID(),
        title: it.title,
        description: it.description || null,
        category: it.category || null,
        someday: kind === 'projects' ? !!it.someday : false,
        nudges: clampNudges(it.nudges),
        reviewed: null,
        created: ts,
        modified: ts,
        deleted: null,
      };
      if (item.category) ensureCategory(entry, item.category, it.categoryColor);
      fresh[kind].push(item);
    }
    // Append the imported items (preserving their order) after existing ones.
    entry.data.projects = [...entry.data.projects, ...fresh.projects];
    entry.data.actions = [...entry.data.actions, ...fresh.actions];
    logger.info(`[store] ${userId} imported ${fresh.projects.length} projects, ${fresh.actions.length} actions`);
    return { added: fresh.projects.length + fresh.actions.length, projects: fresh.projects.length, actions: fresh.actions.length };
  });
}

/**
 * Migration helper: writes pre-existing (legacy) data as a user's store.
 * Overwrites any in-memory copy and persists to disk.
 */
export function importData(userId, parsed) {
  const { dir, gtdPath, backupsDir } = pathsFor(userId);
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(backupsDir, { recursive: true });
  const entry = { data: normalize(parsed), writeChain: Promise.resolve(), dir, gtdPath, backupsDir };
  state.users.set(userId, entry);
  // Fresh import: write atomically (no prior file to back up yet).
  return atomicWriteJson(gtdPath, entry.data).then(() => entry.data);
}
