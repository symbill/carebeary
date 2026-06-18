// Session cookie helpers.
//
// The session token is delivered to browsers as an httpOnly, Secure, SameSite=Lax
// cookie so page JavaScript can never read it (an XSS can't steal the session) and
// it isn't sent on cross-site requests (CSRF protection for state-changing calls).
// Non-browser clients (e.g. a future native shell) may still use a Bearer header.

import { getSessionTtlMs } from './sessions.js';

export const SESSION_COOKIE = 'cb_session';

function baseOptions() {
  return { httpOnly: true, secure: true, sameSite: 'lax', path: '/' };
}

/** Sets (or refreshes) the session cookie with a fresh 400-day max-age. */
export function setSessionCookie(res, token) {
  res.cookie(SESSION_COOKIE, token, { ...baseOptions(), maxAge: getSessionTtlMs() });
}

/** Clears the session cookie (logout). */
export function clearSessionCookie(res) {
  res.clearCookie(SESSION_COOKIE, baseOptions());
}

/** Reads the session token from the request's Cookie header, or null. */
export function readSessionCookie(req) {
  const header = req.headers && req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    if (part.slice(0, idx).trim() === SESSION_COOKIE) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return part.slice(idx + 1).trim();
      }
    }
  }
  return null;
}
