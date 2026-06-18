// Tiny in-memory rate limiter (per client IP, fixed window). Sufficient for a
// single-instance server; it throttles credential stuffing / brute force and
// abuse of the email-sending auth endpoints. No external dependencies.

import { logger } from './logger.js';

/**
 * @param {{windowMs:number, max:number, name?:string, message?:string}} opts
 * @returns Express middleware that 429s once a client exceeds `max` hits per window.
 */
export function rateLimit({ windowMs, max, name = 'endpoint', message }) {
  const hits = new Map(); // ip -> { count, resetAt }

  // Periodic sweep of stale entries so the map can't grow unbounded. Unref'd so
  // it never keeps the process alive on its own.
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [ip, e] of hits) if (e.resetAt <= now) hits.delete(ip);
  }, Math.max(windowMs, 60_000));
  if (typeof sweep.unref === 'function') sweep.unref();

  return function rateLimiter(req, res, next) {
    const now = Date.now();
    const ip = req.ip || (req.socket && req.socket.remoteAddress) || 'unknown';
    let entry = hits.get(ip);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(ip, entry);
    }
    entry.count += 1;
    if (entry.count > max) {
      const retryAfter = Math.ceil((entry.resetAt - now) / 1000);
      res.set('Retry-After', String(retryAfter));
      logger.warn(`[ratelimit] ${name}: ${ip} exceeded ${max}/${Math.round(windowMs / 1000)}s`);
      return res.status(429).json({ error: message || 'Too many attempts. Please wait a little and try again.' });
    }
    next();
  };
}
