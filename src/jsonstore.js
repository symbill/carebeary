// Robust JSON file persistence shared by the users, sessions, and per-user GTD
// stores. Goals:
//   - never leave a half-written / corrupt file in place (atomic temp + rename,
//     with fsync so the bytes are on disk before the rename),
//   - keep timestamped backups before overwriting,
//   - recover automatically from the newest valid backup if the live file is
//     missing or corrupt, and quarantine the bad file for later inspection.

import fs from 'node:fs';
import path from 'node:path';
import { logger } from './logger.js';

/**
 * Atomically writes `data` (serialized as pretty JSON) to `filePath`.
 * Writes to a unique temp file in the same directory, fsyncs it, then renames
 * over the destination. On any error the temp file is cleaned up and the
 * existing destination is left untouched.
 */
export async function atomicWriteJson(filePath, data) {
  const dir = path.dirname(filePath);
  const tmp = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`);
  const json = JSON.stringify(data, null, 2);
  let handle = null;
  try {
    await fs.promises.mkdir(dir, { recursive: true });
    handle = await fs.promises.open(tmp, 'w');
    await handle.writeFile(json, 'utf8');
    await handle.sync(); // flush to disk before the rename for crash durability
    await handle.close();
    handle = null;
    await fs.promises.rename(tmp, filePath); // atomic on the same filesystem
  } catch (err) {
    if (handle) {
      try {
        await handle.close();
      } catch {
        /* ignore */
      }
    }
    try {
      await fs.promises.unlink(tmp); // remove the partial temp file
    } catch {
      /* ignore */
    }
    throw err;
  }
}

function backupPrefix(filePath) {
  // e.g. /data/users.json -> "users"
  return path.basename(filePath, path.extname(filePath));
}

/**
 * Copies the current `filePath` into `backupsDir` as
 * `<base>-<ISO timestamp>.json` before it is overwritten. Best-effort: logs and
 * returns instead of throwing, so a backup hiccup never blocks a write.
 * When `keep` >= 1, prunes to the newest `keep` backups for that base name.
 */
export async function backupFile(filePath, backupsDir, { keep = 0 } = {}) {
  try {
    await fs.promises.access(filePath);
  } catch {
    return; // nothing on disk yet
  }
  try {
    await fs.promises.mkdir(backupsDir, { recursive: true });
    const base = backupPrefix(filePath);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    let dest = path.join(backupsDir, `${base}-${stamp}.json`);
    let n = 1;
    while (fs.existsSync(dest)) {
      dest = path.join(backupsDir, `${base}-${stamp}-${n++}.json`);
    }
    await fs.promises.copyFile(filePath, dest);
    if (keep >= 1) await pruneBackups(backupsDir, base, keep);
  } catch (err) {
    logger.error(`[jsonstore] backup of ${filePath} failed (continuing without it):`, err);
  }
}

async function pruneBackups(backupsDir, base, keep) {
  let entries;
  try {
    entries = await fs.promises.readdir(backupsDir);
  } catch {
    return;
  }
  // ISO timestamps sort lexically == chronologically, so oldest are first.
  const mine = entries.filter((f) => f.startsWith(`${base}-`) && f.endsWith('.json')).sort();
  const excess = mine.length - keep;
  for (let i = 0; i < excess; i++) {
    try {
      await fs.promises.unlink(path.join(backupsDir, mine[i]));
    } catch {
      /* ignore */
    }
  }
}

function tryParse(filePath, validate) {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return validate(parsed) ? { ok: true, data: parsed } : { ok: false };
  } catch {
    return { ok: false };
  }
}

/**
 * Loads JSON from `filePath`, recovering from the newest valid backup in
 * `backupsDir` if the live file is missing or corrupt. Does not mutate the
 * filesystem; the caller decides what to do with each status.
 *
 * @returns {{status:'ok'|'recovered'|'fresh'|'corrupt', data:any, source:string|null}}
 *   - 'ok'        the live file parsed and validated.
 *   - 'recovered' the live file was corrupt; `data` came from `source` (a backup).
 *   - 'fresh'     no live file exists (new install); `data` is null.
 *   - 'corrupt'   the live file is corrupt and no valid backup was found.
 */
export function loadJsonWithRecovery(filePath, backupsDir, validate = () => true) {
  if (!fs.existsSync(filePath)) return { status: 'fresh', data: null, source: null };

  const main = tryParse(filePath, validate);
  if (main.ok) return { status: 'ok', data: main.data, source: filePath };

  logger.error(`[jsonstore] ${filePath} is missing or corrupt; searching backups in ${backupsDir}`);
  const base = backupPrefix(filePath);
  let names = [];
  try {
    names = fs.readdirSync(backupsDir).filter((f) => f.startsWith(`${base}-`) && f.endsWith('.json'));
  } catch {
    /* no backups dir */
  }
  names.sort().reverse(); // newest first
  for (const name of names) {
    const full = path.join(backupsDir, name);
    const parsed = tryParse(full, validate);
    if (parsed.ok) return { status: 'recovered', data: parsed.data, source: full };
  }
  return { status: 'corrupt', data: null, source: filePath };
}

/** Renames a corrupt file aside (best-effort) so it isn't overwritten/lost. */
export function quarantineFile(filePath) {
  try {
    const dest = `${filePath}.corrupt-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    fs.renameSync(filePath, dest);
    logger.error(`[jsonstore] quarantined corrupt file -> ${dest}`);
    return dest;
  } catch (err) {
    logger.error(`[jsonstore] could not quarantine ${filePath}:`, err);
    return null;
  }
}
