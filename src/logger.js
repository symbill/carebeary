import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_LOG_FILE = path.resolve(__dirname, '..', 'logs', 'carebeary.log');

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

let stream = null;
let currentFile = null;
let minLevel = LEVELS.debug;

function levelLabel(value) {
  return Object.keys(LEVELS).find((k) => LEVELS[k] === value) || 'debug';
}

function openStream(file) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    stream = fs.createWriteStream(file, { flags: 'a' });
    currentFile = file;
  } catch (err) {
    // Fall back to console-only logging if the file cannot be opened.
    console.error(`[carebeary] could not open log file ${file}: ${err.message}`);
    stream = null;
    currentFile = null;
  }
}

function ensureStream() {
  if (!stream) openStream(DEFAULT_LOG_FILE);
}

function fmt(arg) {
  if (typeof arg === 'string') return arg;
  if (arg instanceof Error) return arg.stack || `${arg.name}: ${arg.message}`;
  try {
    return JSON.stringify(arg);
  } catch {
    return String(arg);
  }
}

function write(lvl, value, args) {
  if (value < minLevel) return;
  ensureStream();
  const line = `${new Date().toISOString()} [${lvl.toUpperCase().padEnd(5)}] ${args.map(fmt).join(' ')}`;
  const out = lvl === 'error' ? console.error : lvl === 'warn' ? console.warn : console.log;
  out(line);
  if (stream) {
    try {
      stream.write(line + '\n');
    } catch {
      /* ignore write errors to avoid logging loops */
    }
  }
}

/**
 * (Re)configures the logger. Safe to call once at startup.
 * @param {{logFile?: string, level?: 'debug'|'info'|'warn'|'error'}} [opts]
 */
export function initLogger({ logFile, level } = {}) {
  if (level && LEVELS[level] != null) minLevel = LEVELS[level];
  const target = logFile || DEFAULT_LOG_FILE;
  if (target !== currentFile) {
    if (stream) {
      try {
        stream.end();
      } catch {
        /* ignore */
      }
      stream = null;
    }
    openStream(target);
  } else {
    ensureStream();
  }
  logger.info(`[logger] writing to ${currentFile} (level=${levelLabel(minLevel)})`);
  return logger;
}

export const logger = {
  debug: (...args) => write('debug', LEVELS.debug, args),
  info: (...args) => write('info', LEVELS.info, args),
  warn: (...args) => write('warn', LEVELS.warn, args),
  error: (...args) => write('error', LEVELS.error, args),
  get file() {
    return currentFile;
  },
};

export default logger;
