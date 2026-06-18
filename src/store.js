// Per-user GTD data store.
//
// Each user's items live in data/users/<userId>/gtd.json, with timestamped
// backups in data/users/<userId>/backups/. Items are projects or next actions:
//   { id, title, description, category, created, modified, deleted }
// Soft-deleted items keep a `deleted` timestamp and are filtered out of reads.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { logger } from './logger.js';
import { atomicWriteJson, backupFile, loadJsonWithRecovery, quarantineFile } from './jsonstore.js';

const SCHEMA_VERSION = 1;
const KEEP_BACKUPS = 100;

const isValidGtdDoc = (doc) => doc && typeof doc === 'object' && !Array.isArray(doc);

const HEX_RE = /^#[0-9a-fA-F]{6}$/;
const isHexColor = (v) => typeof v === 'string' && HEX_RE.test(v);

let state = {
  config: null,
  // userId -> { data, writeChain, dir, gtdPath, backupsDir }
  users: new Map(),
};

function nowISO() {
  return new Date().toISOString();
}

function emptyData() {
  // categoryColors maps a category name -> hex color, shared across all items
  // that use that category name (not stored per item).
  return { version: SCHEMA_VERSION, projects: [], actions: [], categoryColors: {} };
}

function setCategoryColorIn(entry, name, color) {
  if (typeof name === 'string' && name && isHexColor(color)) {
    entry.data.categoryColors[name] = color.toLowerCase();
  }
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
  data.version = Number(parsed.version) || SCHEMA_VERSION;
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
      reviewed: it.reviewed || null,
      created: it.created || nowISO(),
      modified: it.modified || it.created || nowISO(),
      deleted: it.deleted || null,
    }));
  }
  const colors = parsed.categoryColors;
  if (colors && typeof colors === 'object' && !Array.isArray(colors)) {
    for (const [name, color] of Object.entries(colors)) {
      if (name && isHexColor(color)) data.categoryColors[name] = String(color).toLowerCase();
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

/** Returns active (non-deleted) projects and actions for a user. */
export function getActive(userId) {
  const entry = ensureUser(userId);
  return {
    version: entry.data.version,
    projects: entry.data.projects.filter(isActive),
    actions: entry.data.actions.filter(isActive),
    categoryColors: { ...entry.data.categoryColors },
  };
}

export function addItem(userId, kind, { title, category, description, someday, categoryColor }) {
  return mutate(userId, async (entry) => {
    const list = listFor(entry, kind);
    const ts = nowISO();
    const item = {
      id: crypto.randomUUID(),
      title,
      description: description || null,
      category: category || null,
      someday: !!someday,
      reviewed: null,
      created: ts,
      modified: ts,
      deleted: null,
    };
    list.unshift(item); // new items go to the top
    if (item.category && categoryColor) setCategoryColorIn(entry, item.category, categoryColor);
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
    // A chosen color applies to the item's category name (shared across items).
    if (item.category && patch.categoryColor) setCategoryColorIn(entry, item.category, patch.categoryColor);
    item.modified = nowISO();
    logger.info(`[store] ${userId} updated ${(toKind || kind).slice(0, -1)} ${id}`);
    return item;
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
