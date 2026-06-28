// Signed, stateless tokens for the "manage this nudge" links embedded in nudge
// emails. A token encodes { userId, kind, id } and is HMAC-signed with a server
// secret, so the link works without the recipient being signed in (like the
// verify/reset links) while being unforgeable. Tokens do not expire: an old
// nudge email should always be able to turn the nudging off.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { logger } from './logger.js';

let secret = null;

/** Loads (or creates) the persisted HMAC secret used to sign nudge links. */
export function initNudgeTokens(config) {
  const file = path.join(config.dataDir, 'nudge-secret.key');
  try {
    const buf = fs.readFileSync(file);
    if (buf && buf.length >= 32) {
      secret = buf;
      logger.info('[nudge] loaded nudge-link signing secret');
      return;
    }
  } catch {
    /* fall through to create one */
  }
  secret = crypto.randomBytes(32);
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.writeFileSync(file, secret, { mode: 0o600 });
  logger.info(`[nudge] generated a new nudge-link signing secret at ${file}`);
}

const b64url = (buf) => Buffer.from(buf).toString('base64url');

function hmac(payload) {
  if (!secret) throw new Error('nudge tokens not initialized');
  return b64url(crypto.createHmac('sha256', secret).update(payload).digest());
}

/** Builds a signed token string for managing one item's nudges. */
export function signNudgeToken({ userId, kind, id }) {
  const payload = b64url(JSON.stringify({ u: userId, k: kind, i: id }));
  return `${payload}.${hmac(payload)}`;
}

/**
 * Verifies a token and returns { userId, kind, id }, or null if it is malformed
 * or the signature does not match.
 */
export function verifyNudgeToken(token) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const dot = token.indexOf('.');
  const payload = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (!payload || !sig) return null;

  const expected = hmac(payload);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  try {
    const obj = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!obj || typeof obj.u !== 'string') return null;
    if (obj.k !== 'projects' && obj.k !== 'actions') return null;
    if (typeof obj.i !== 'string') return null;
    return { userId: obj.u, kind: obj.k, id: obj.i };
  } catch {
    return null;
  }
}
