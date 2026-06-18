// Session authentication middleware.
//
// Clients send their session token as `Authorization: Bearer <token>`. The token
// is resolved to a user via the sessions + users stores; the resolved user is
// attached to the request as req.user / req.userId. Returns 401 when missing or
// invalid so the client can redirect to the login screen.

import { logger } from './logger.js';
import { readSessionCookie, setSessionCookie } from './cookies.js';

// Browsers authenticate with the httpOnly session cookie; non-browser clients may
// instead send `Authorization: Bearer <token>` (or X-Carebeary-Token).
function extractToken(req) {
  const cookieToken = readSessionCookie(req);
  if (cookieToken) return { token: cookieToken, fromCookie: true };
  const header = req.get('authorization') || '';
  const match = /^Bearer\s+(.+)$/i.exec(header);
  if (match) return { token: match[1], fromCookie: false };
  const alt = req.get('x-carebeary-token');
  if (alt) return { token: alt, fromCookie: false };
  return { token: null, fromCookie: false };
}

export function makeAuth({ users, sessions }) {
  return function auth(req, res, next) {
    const { token, fromCookie } = extractToken(req);
    const resolved = token ? sessions.resolveSession(token) : null;
    const user = resolved ? users.findById(resolved.userId) : null;

    if (!user) {
      const reason = token === null ? 'no token supplied' : 'invalid or expired token';
      logger.warn(`[auth] 401 on ${req.method} ${req.originalUrl} (${reason})`);
      res.set('WWW-Authenticate', 'Bearer realm="carebeary"');
      return res.status(401).json({ error: 'unauthorized' });
    }

    req.user = user;
    req.userId = user.id;
    req.sessionToken = token;
    // Slide the cookie's lifetime forward whenever the session was renewed, so an
    // active user stays signed in without ever seeing a re-login prompt.
    if (fromCookie && resolved.renewed) setSessionCookie(res, token);
    next();
  };
}
