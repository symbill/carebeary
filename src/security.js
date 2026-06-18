// Security response headers (CSP, HSTS, framing, sniffing, referrer).
//
// A per-request nonce is generated for the few server-rendered pages that need an
// inline <script> (the password-reset page); everything else loads scripts from
// 'self'. Inline styles are allowed because the SPA sets element.style.* directly
// (e.g. category colors) - styles are a minimal XSS risk compared to scripts.

import crypto from 'node:crypto';

export function securityHeaders(req, res, next) {
  const nonce = crypto.randomBytes(16).toString('base64');
  res.locals.cspNonce = nonce;

  res.set(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "base-uri 'self'",
      "object-src 'none'",
      "frame-ancestors 'none'",
      "form-action 'self'",
      "img-src 'self' data:",
      `script-src 'self' 'nonce-${nonce}'`,
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com",
      "connect-src 'self'",
      "manifest-src 'self'",
    ].join('; ')
  );
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('X-Frame-Options', 'DENY');
  res.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  res.set('Cross-Origin-Opener-Policy', 'same-origin');
  next();
}
