import https from 'node:https';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';
import { loadConfig, ROOT_DIR } from './config.js';
import { getTlsOptions } from './tls.js';
import * as store from './store.js';
import * as users from './users.js';
import * as sessions from './sessions.js';
import { verificationResultPage, passwordResetPage } from './pages.js';
import { makeAuth } from './auth.js';
import { createApiRouter } from './routes/api.js';
import { initNudgeTokens } from './nudgetoken.js';
import { startScheduler } from './email/scheduler.js';
import { securityHeaders } from './security.js';
import { logger, initLogger } from './logger.js';

async function main() {
  const config = loadConfig();
  initLogger({ logFile: config.logFile, level: config.logLevel });
  logger.info('[startup] Carebeary starting up');
  logger.info(`[startup] config loaded from ${config.confPath}`);
  logger.debug(
    '[startup] effective config:',
    // Redact secrets before logging the config summary.
    JSON.stringify({
      port: config.port,
      publicUrl: config.publicUrl,
      dataDir: config.dataDir,
      corsOrigin: config.corsOrigin || '(none)',
      tls: { certPath: config.tls.certPath || '(self-signed)', keyPath: config.tls.keyPath || '(self-signed)' },
      email: {
        enabled: config.email.enabled,
        from: config.email.from,
        sendHour: config.email.sendHour,
        timezone: config.email.timezone,
        smtp: { host: config.email.smtp.host, port: config.email.smtp.port, user: config.email.smtp.user, pass: '***' },
      },
    })
  );

  await users.init(config);
  await sessions.init(config);
  await store.init(config);
  initNudgeTokens(config);
  const tlsOptions = await getTlsOptions(config);

  const app = express();
  app.disable('x-powered-by');
  // Security headers (CSP w/ per-request nonce, HSTS, nosniff, framing) on every
  // response, including static assets and the SPA shell.
  app.use(securityHeaders);
  // 2mb leaves generous headroom for bulk imports (POST /api/import) while still
  // bounding request size; ordinary GTD writes are tiny.
  app.use(express.json({ limit: '2mb' }));

  // Request logging: method, path, status and duration (never logs credentials).
  app.use((req, res, next) => {
    const id = crypto.randomUUID().slice(0, 8);
    req.reqId = id;
    const start = Date.now();
    logger.debug(`[req ${id}] --> ${req.method} ${req.originalUrl}`);
    res.on('finish', () => {
      const ms = Date.now() - start;
      const level = res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info';
      logger[level](`[req ${id}] <-- ${req.method} ${req.originalUrl} ${res.statusCode} (${ms}ms)`);
    });
    next();
  });

  // Optional CORS, useful once a native iOS shell talks to this server directly.
  if (config.corsOrigin) {
    logger.info(`[startup] CORS enabled for origin ${config.corsOrigin}`);
    app.use((req, res, next) => {
      res.set('Access-Control-Allow-Origin', config.corsOrigin);
      res.set('Vary', 'Origin');
      res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Carebeary-Password');
      res.set('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
      if (req.method === 'OPTIONS') return res.sendStatus(204);
      next();
    });
  }

  const publicDir = path.join(ROOT_DIR, 'public');
  app.use(express.static(publicDir, { extensions: ['html'] }));

  const auth = makeAuth({ users, sessions });
  app.use('/api', createApiRouter({ config, store, users, sessions, auth }));

  // Email-confirmation landing page (linked from verification emails).
  app.get('/verify', asyncVerify);
  async function asyncVerify(req, res, next) {
    try {
      const { user, error } = await users.verifyByToken(req.query.token);
      const ok = !!user && !error;
      logger.info(`[verify] token verification ${ok ? 'succeeded' : 'failed'}${error ? ` (${error})` : ''}`);
      res.status(ok ? 200 : 400).type('html').send(verificationResultPage({ ok, message: error }));
    } catch (err) {
      next(err);
    }
  }

  // Password-reset form page (linked from reset emails). The form posts the token
  // (read from the query string by the page) to POST /api/auth/reset.
  app.get('/reset', (req, res) => {
    res.type('html').send(passwordResetPage({ nonce: res.locals.cspNonce }));
  });

  // SPA fallback: serve index.html for any non-API GET that did not match a file.
  app.use((req, res, next) => {
    if (req.method !== 'GET' || req.path.startsWith('/api')) return next();
    res.sendFile(path.join(publicDir, 'index.html'));
  });

  // Centralized error handler (also catches JSON body parse errors).
  app.use((err, req, res, _next) => {
    const status = err.status || err.statusCode || 500;
    logger.error(`[req ${req.reqId || '-'}] error on ${req.method} ${req.originalUrl}:`, err);
    res.status(status).json({ error: status >= 500 ? 'server error' : err.message });
  });

  const server = https.createServer(tlsOptions, app);
  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      logger.error(`[startup] port ${config.port} is already in use. Stop the other process or change "port" in conf.json.`);
    } else {
      logger.error('[startup] server error:', err);
    }
    process.exit(1);
  });
  server.listen(config.port, () => {
    logger.info(`[startup] listening on https://localhost:${config.port}`);
    logger.info(`[startup] public URL: ${config.publicUrl}`);
    logger.info(`[startup] data dir: ${config.dataDir}`);
    logger.info(`[startup] ready`);
  });

  startScheduler({ config, store, users });
}

// Catch-all safety nets so nothing fails silently.
process.on('uncaughtException', (err) => {
  logger.error('[process] uncaughtException:', err);
});
process.on('unhandledRejection', (reason) => {
  logger.error('[process] unhandledRejection:', reason instanceof Error ? reason : String(reason));
});

main().catch((err) => {
  logger.error('[startup] failed to start:', err);
  process.exit(1);
});
