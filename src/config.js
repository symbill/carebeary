import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { logger } from './logger.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** Absolute path to the project root (the folder that contains package.json). */
export const ROOT_DIR = path.resolve(__dirname, '..');

const DEFAULTS = {
  port: 8443,
  // Public base URL used to build links in emails (e.g. https://carebeary.com).
  // Falls back to https://localhost:<port> when empty.
  publicUrl: '',
  tls: { certPath: '', keyPath: '' },
  dataDir: 'data',
  corsOrigin: '',
  logFile: '',
  logLevel: 'debug',
  email: {
    enabled: false,
    from: 'Carebeary <carebeary@example.com>',
    sendHour: 7,
    timezone: 'UTC',
    smtp: { name: '', host: '', port: 587, secure: false, user: '', pass: '', tls: {} },
  },
};

function deepMerge(base, override) {
  if (Array.isArray(base) || typeof base !== 'object' || base === null) {
    return override === undefined ? base : override;
  }
  const out = { ...base };
  for (const key of Object.keys(base)) {
    if (override && Object.prototype.hasOwnProperty.call(override, key)) {
      out[key] = deepMerge(base[key], override[key]);
    }
  }
  // carry over any keys present only in the override
  if (override) {
    for (const key of Object.keys(override)) {
      if (!(key in out)) out[key] = override[key];
    }
  }
  return out;
}

function resolveFromRoot(p) {
  if (!p) return '';
  return path.isAbsolute(p) ? p : path.join(ROOT_DIR, p);
}

/**
 * Loads, validates and normalizes conf.json. The path can be overridden with the
 * CAREBEARY_CONF environment variable; otherwise conf.json next to package.json is used.
 */
export function loadConfig() {
  const confPath = process.env.CAREBEARY_CONF
    ? path.resolve(process.env.CAREBEARY_CONF)
    : path.join(ROOT_DIR, 'conf.json');

  if (!fs.existsSync(confPath)) {
    throw new Error(
      `Missing configuration file at ${confPath}.\n` +
        'Copy conf.example.json to conf.json and edit it.'
    );
  }

  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(confPath, 'utf8'));
  } catch (err) {
    throw new Error(`Could not parse ${confPath}: ${err.message}`);
  }

  const config = deepMerge(DEFAULTS, raw);

  // --- Validation ---
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) {
    throw new Error(`conf.json: "port" must be an integer between 1 and 65535 (got ${config.port}).`);
  }

  const sendHour = config.email.sendHour;
  if (!Number.isInteger(sendHour) || sendHour < 0 || sendHour > 23) {
    throw new Error(`conf.json: "email.sendHour" must be an integer between 0 and 23 (got ${sendHour}).`);
  }

  if (config.email.enabled && !config.email.smtp.host) {
    throw new Error('conf.json: "email.smtp.host" is required when email is enabled.');
  }
  if (!config.email.enabled) {
    logger.warn('[config] email is disabled; new signups will be auto-verified (no confirmation email).');
  }

  // --- Normalize paths ---
  config.dataDir = resolveFromRoot(config.dataDir || 'data');
  config.backupsDir = path.join(config.dataDir, 'backups');
  // Multi-user storage.
  config.usersDir = path.join(config.dataDir, 'users');
  config.usersPath = path.join(config.dataDir, 'users.json');
  config.sessionsPath = path.join(config.dataDir, 'sessions.json');
  config.certsDir = path.join(ROOT_DIR, 'certs');
  config.tls.certPath = resolveFromRoot(config.tls.certPath);
  config.tls.keyPath = resolveFromRoot(config.tls.keyPath);
  config.logFile = config.logFile ? resolveFromRoot(config.logFile) : path.join(ROOT_DIR, 'logs', 'carebeary.log');
  config.confPath = confPath;

  // Public base URL for email links; default to the local HTTPS address.
  config.publicUrl = String(config.publicUrl || '').replace(/\/+$/, '') || `https://localhost:${config.port}`;

  return config;
}
