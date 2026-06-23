import express from 'express';
import { sendSummaryToUser, sendVerificationEmail, sendPasswordResetEmail } from '../email/mailer.js';
import { setSessionCookie, clearSessionCookie } from '../cookies.js';
import { rateLimit } from '../ratelimit.js';
import { logger } from '../logger.js';

const MIN = 60 * 1000;
// Per-IP throttles on the unauthenticated auth endpoints (brute force / abuse).
const loginLimiter = rateLimit({ name: 'login', windowMs: 15 * MIN, max: 10 });
const signupLimiter = rateLimit({ name: 'signup', windowMs: 60 * MIN, max: 5 });
const forgotLimiter = rateLimit({ name: 'forgot', windowMs: 60 * MIN, max: 5 });
const resendLimiter = rateLimit({ name: 'resend', windowMs: 60 * MIN, max: 5 });
const resetLimiter = rateLimit({ name: 'reset', windowMs: 15 * MIN, max: 10 });

const TITLE_MAX = 1000;
const CATEGORY_MAX = 100;
const DESCRIPTION_MAX = 20000;
const PASSWORD_MIN = 8;
const PASSWORD_MAX = 200;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const asyncH = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function parseCategory(body) {
  if (body?.category == null || String(body.category).trim() === '') return { value: null };
  const category = String(body.category).trim();
  if (category.length > CATEGORY_MAX) return { error: `category must be <= ${CATEGORY_MAX} characters` };
  return { value: category };
}

// A required, non-empty category name (used by the category-management routes).
function parseCategoryName(value) {
  if (typeof value !== 'string' || value.trim() === '') return { error: 'a category name is required' };
  const name = value.trim();
  if (name.length > CATEGORY_MAX) return { error: `category must be <= ${CATEGORY_MAX} characters` };
  return { value: name };
}

const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;

function parseDescription(body) {
  if (body?.description == null || String(body.description).trim() === '') return { value: null };
  const description = String(body.description).trim();
  if (description.length > DESCRIPTION_MAX) return { error: `description must be <= ${DESCRIPTION_MAX} characters` };
  return { value: description };
}

function parseItemBody(body) {
  const title = typeof body?.title === 'string' ? body.title.trim() : '';
  if (!title) return { error: 'title is required' };
  if (title.length > TITLE_MAX) return { error: `title must be <= ${TITLE_MAX} characters` };
  const cat = parseCategory(body);
  if (cat.error) return { error: cat.error };
  const desc = parseDescription(body);
  if (desc.error) return { error: desc.error };
  const value = { title, category: cat.value, description: desc.value };
  // "Someday / maybe" flag is optional; only applied when the client sends it.
  if (body && Object.prototype.hasOwnProperty.call(body, 'someday')) value.someday = !!body.someday;
  // Optional color for this item's category (shared by name); ignored if malformed.
  if (body && typeof body.categoryColor === 'string' && /^#[0-9a-f]{6}$/i.test(body.categoryColor)) {
    value.categoryColor = body.categoryColor;
  }
  return { value };
}

const IMPORT_MAX_ITEMS = 5000;

// Maps a user/LLM-provided type/kind onto our internal kind ('projects'|'actions').
function normalizeKind(value) {
  if (typeof value !== 'string') return null;
  const v = value.trim().toLowerCase();
  if (v === 'project' || v === 'projects') return 'projects';
  if (v === 'action' || v === 'actions') return 'actions';
  return null;
}

// Validates an import payload: either a bare array of items or { items: [...] }.
// Returns { items } (normalized for store.importItems) or { error } on the first
// problem, with a 1-based item index so the user can find it.
function parseImportBody(body) {
  let list = null;
  if (Array.isArray(body)) list = body;
  else if (body && Array.isArray(body.items)) list = body.items;
  if (!list) return { error: 'expected a JSON array of items, or an object like { "items": [ ... ] }' };
  if (list.length === 0) return { error: 'the file contained no items to import' };
  if (list.length > IMPORT_MAX_ITEMS) return { error: `too many items to import at once (max ${IMPORT_MAX_ITEMS})` };

  const items = [];
  for (let i = 0; i < list.length; i++) {
    const raw = list[i];
    const where = `item ${i + 1}`;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: `${where}: must be an object` };
    const kind = normalizeKind(raw.type ?? raw.kind);
    if (!kind) return { error: `${where}: "type" must be "project" or "action"` };
    const title = typeof raw.title === 'string' ? raw.title.trim() : '';
    if (!title) return { error: `${where}: "title" is required` };
    if (title.length > TITLE_MAX) return { error: `${where}: title must be <= ${TITLE_MAX} characters` };

    const item = { kind, title };
    if (raw.category != null && String(raw.category).trim() !== '') {
      const category = String(raw.category).trim();
      if (category.length > CATEGORY_MAX) return { error: `${where}: category must be <= ${CATEGORY_MAX} characters` };
      item.category = category;
    }
    if (raw.description != null && String(raw.description).trim() !== '') {
      const description = String(raw.description).trim();
      if (description.length > DESCRIPTION_MAX) return { error: `${where}: description must be <= ${DESCRIPTION_MAX} characters` };
      item.description = description;
    }
    if (kind === 'projects' && typeof raw.someday === 'boolean') item.someday = raw.someday;
    items.push(item);
  }
  return { items };
}

function parseCredentials(body) {
  const email = typeof body?.email === 'string' ? body.email.trim() : '';
  const password = typeof body?.password === 'string' ? body.password : '';
  if (!EMAIL_RE.test(email)) return { error: 'a valid email address is required' };
  if (email.length > 254) return { error: 'email address is too long' };
  if (password.length < PASSWORD_MIN) return { error: `password must be at least ${PASSWORD_MIN} characters` };
  if (password.length > PASSWORD_MAX) return { error: 'password is too long' };
  return { value: { email, password } };
}

export function createApiRouter({ config, store, users, sessions, auth }) {
  const router = express.Router();

  router.get('/health', (req, res) => res.json({ ok: true, name: 'carebeary' }));

  // ----- Authentication (unauthenticated endpoints) -----

  router.post(
    '/auth/signup',
    signupLimiter,
    asyncH(async (req, res) => {
      const parsed = parseCredentials(req.body);
      if (parsed.error) return res.status(400).json({ error: parsed.error });
      const { email, password } = parsed.value;

      // With email disabled (dev), users are auto-verified and logged in at once.
      const autoVerify = !config.email.enabled;
      const { user, error } = await users.createUser({ email, password, verified: autoVerify });
      if (error) {
        logger.warn(`[api] signup rejected for <${email}>: ${error}`);
        return res.status(409).json({ error });
      }

      if (autoVerify) {
        const token = await sessions.createSession(user.id);
        setSessionCookie(res, token);
        logger.info(`[api] signup auto-verified <${email}> (email disabled)`);
        return res.status(201).json({ verified: true, token, user: users.publicUser(user) });
      }

      try {
        await sendVerificationEmail({ config, user, token: user.verifyToken });
      } catch (err) {
        logger.error(`[api] signup: failed to send verification email to <${email}>:`, err);
      }
      res.status(201).json({ verified: false, email: user.email });
    })
  );

  router.post(
    '/auth/login',
    loginLimiter,
    asyncH(async (req, res) => {
      const email = typeof req.body?.email === 'string' ? req.body.email.trim() : '';
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      const user = users.findByEmail(email);
      if (!user || !(await users.checkPassword(password, user.passwordSalt, user.passwordHash))) {
        logger.warn(`[api] login failed for <${email}>`);
        return res.status(401).json({ error: 'incorrect email or password' });
      }
      if (!user.verified) {
        logger.warn(`[api] login blocked for unverified <${email}>`);
        return res.status(403).json({ error: 'please confirm your email first', code: 'unverified', email: user.email });
      }
      const token = await sessions.createSession(user.id);
      setSessionCookie(res, token);
      logger.info(`[api] login success for <${email}>`);
      res.json({ token, user: users.publicUser(user) });
    })
  );

  router.post(
    '/auth/resend',
    resendLimiter,
    asyncH(async (req, res) => {
      const email = typeof req.body?.email === 'string' ? req.body.email.trim() : '';
      const user = users.findByEmail(email);
      // Always respond ok to avoid revealing which emails are registered.
      if (user && !user.verified && config.email.enabled) {
        const token = await users.refreshVerifyToken(user.id);
        if (token) {
          try {
            await sendVerificationEmail({ config, user, token });
          } catch (err) {
            logger.error(`[api] resend: failed to send verification email to <${email}>:`, err);
          }
        }
      }
      res.json({ ok: true });
    })
  );

  router.post(
    '/auth/forgot',
    forgotLimiter,
    asyncH(async (req, res) => {
      const email = typeof req.body?.email === 'string' ? req.body.email.trim() : '';
      const user = users.findByEmail(email);
      // Always respond ok so the endpoint can't be used to probe for accounts.
      if (user && config.email.enabled) {
        const token = await users.setResetToken(user.id);
        if (token) {
          try {
            await sendPasswordResetEmail({ config, user, token });
          } catch (err) {
            logger.error(`[api] forgot: failed to send reset email to <${email}>:`, err);
          }
        }
      } else if (user && !config.email.enabled) {
        logger.warn('[api] forgot: email disabled; cannot send reset link');
      }
      res.json({ ok: true });
    })
  );

  router.post(
    '/auth/reset',
    resetLimiter,
    asyncH(async (req, res) => {
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      if (password.length < PASSWORD_MIN) {
        return res.status(400).json({ error: `password must be at least ${PASSWORD_MIN} characters` });
      }
      if (password.length > PASSWORD_MAX) return res.status(400).json({ error: 'password is too long' });
      const { user, error } = await users.resetPasswordByToken(req.body?.token, password);
      if (error) {
        logger.warn(`[api] reset rejected: ${error}`);
        return res.status(400).json({ error });
      }
      // Invalidate any existing sessions; the user must sign in with the new password.
      await sessions.destroyAllForUser(user.id);
      logger.info(`[api] password reset completed for <${user.email}>`);
      res.json({ ok: true });
    })
  );

  // ----- Everything below requires a valid session -----
  router.use(auth);

  router.post(
    '/auth/change-password',
    asyncH(async (req, res) => {
      const current = typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';
      const next = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';
      if (next.length < PASSWORD_MIN) {
        return res.status(400).json({ error: `new password must be at least ${PASSWORD_MIN} characters` });
      }
      if (next.length > PASSWORD_MAX) return res.status(400).json({ error: 'new password is too long' });
      if (!(await users.checkPassword(current, req.user.passwordSalt, req.user.passwordHash))) {
        logger.warn(`[api] change-password: wrong current password for <${req.user.email}>`);
        return res.status(403).json({ error: 'current password is incorrect' });
      }
      await users.setPassword(req.user.id, next);
      // Sign out other devices, then re-issue a token (+ cookie) for this session.
      await sessions.destroyAllForUser(req.user.id);
      const token = await sessions.createSession(req.user.id);
      setSessionCookie(res, token);
      logger.info(`[api] password changed for <${req.user.email}>`);
      res.json({ ok: true, token });
    })
  );

  router.get('/auth/me', (req, res) => res.json({ user: users.publicUser(req.user) }));

  router.put(
    '/auth/preferences',
    asyncH(async (req, res) => {
      const patch = {};
      if (typeof req.body?.dailyEmail === 'boolean') patch.dailyEmail = req.body.dailyEmail;
      if (typeof req.body?.weeklyEmail === 'boolean') patch.weeklyEmail = req.body.weeklyEmail;
      if (typeof req.body?.weeklyDay === 'string') patch.weeklyDay = req.body.weeklyDay;
      if (Object.keys(patch).length === 0) {
        return res.status(400).json({ error: 'dailyEmail, weeklyEmail, or weeklyDay is required' });
      }
      const user = await users.setEmailPrefs(req.userId, patch);
      if (!user) return res.status(404).json({ error: 'not found' });
      res.json({ ok: true, user: users.publicUser(user) });
    })
  );

  router.post(
    '/auth/logout',
    asyncH(async (req, res) => {
      await sessions.destroySession(req.sessionToken);
      clearSessionCookie(res);
      res.json({ ok: true });
    })
  );

  router.get('/gtd', (req, res) => {
    const data = store.getActive(req.userId);
    logger.debug(`[api] GET /gtd (${req.user.email}) -> ${data.projects.length}p/${data.actions.length}a`);
    res.json(data);
  });

  for (const kind of ['projects', 'actions']) {
    router.post(
      `/${kind}`,
      asyncH(async (req, res) => {
        const parsed = parseItemBody(req.body);
        if (parsed.error) {
          logger.warn(`[api] POST /${kind} rejected: ${parsed.error}`);
          return res.status(400).json({ error: parsed.error });
        }
        const item = await store.addItem(req.userId, kind, parsed.value);
        res.status(201).json(item);
      })
    );

    router.delete(
      `/${kind}/:id`,
      asyncH(async (req, res) => {
        const ok = await store.softDelete(req.userId, kind, req.params.id);
        if (!ok) return res.status(404).json({ error: 'not found' });
        res.json({ ok: true });
      })
    );

    // Mark an item reviewed (or clear it with { reviewed: false }) from the
    // Review screen. Distinct from a content edit, so it never touches `modified`.
    router.post(
      `/${kind}/:id/review`,
      asyncH(async (req, res) => {
        const reviewed = req.body?.reviewed !== false;
        const item = await store.setReviewed(req.userId, kind, req.params.id, reviewed);
        if (!item) return res.status(404).json({ error: 'not found' });
        res.json(item);
      })
    );

    // Reorder must be registered before `/:id` so "order" is not read as an id.
    router.put(
      `/${kind}/order`,
      asyncH(async (req, res) => {
        const ids = req.body?.ids;
        if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string')) {
          logger.warn(`[api] PUT /${kind}/order rejected: ids must be an array of strings`);
          return res.status(400).json({ error: 'ids must be an array of strings' });
        }
        await store.reorder(req.userId, kind, ids);
        res.json({ ok: true });
      })
    );

    router.put(
      `/${kind}/:id`,
      asyncH(async (req, res) => {
        const parsed = parseItemBody(req.body);
        if (parsed.error) {
          logger.warn(`[api] PUT /${kind}/${req.params.id} rejected: ${parsed.error}`);
          return res.status(400).json({ error: parsed.error });
        }
        const patch = parsed.value;
        // Optional type change (Action <-> Project): moves the item between lists.
        if (req.body?.toKind !== undefined) {
          const toKind = req.body.toKind;
          if (toKind !== 'projects' && toKind !== 'actions') {
            return res.status(400).json({ error: 'toKind must be "projects" or "actions"' });
          }
          patch.toKind = toKind;
        }
        const item = await store.updateItem(req.userId, kind, req.params.id, patch);
        if (!item) return res.status(404).json({ error: 'not found' });
        res.json(item);
      })
    );
  }

  // ----- Categories (the user's central category dictionary) -----
  // The name lives in the body (not the URL) so arbitrary names - including ones
  // with slashes or other path-unsafe characters - work without encoding issues.

  // Create a new (item-less) category.
  router.post(
    '/categories',
    asyncH(async (req, res) => {
      const cur = parseCategoryName(req.body?.name);
      if (cur.error) return res.status(400).json({ error: cur.error });
      let color;
      if (req.body?.color !== undefined) {
        if (!HEX_COLOR_RE.test(String(req.body.color))) {
          return res.status(400).json({ error: 'color must be a hex value like #4f9e6a' });
        }
        color = req.body.color;
      }
      const result = await store.createCategory(req.userId, cur.value, color);
      if (!result.ok) {
        if (result.reason === 'exists') {
          return res.status(409).json({ error: 'a category with that name already exists' });
        }
        return res.status(400).json({ error: 'could not create category' });
      }
      res.status(201).json({ ok: true, categories: store.getActive(req.userId).categories });
    })
  );

  // Rename and/or recolor a category. Renaming updates every item that uses it
  // (disambiguating, never merging, if the target name already exists).
  router.put(
    '/categories',
    asyncH(async (req, res) => {
      const cur = parseCategoryName(req.body?.name);
      if (cur.error) return res.status(400).json({ error: cur.error });
      let name = cur.value;

      const hasNewName = req.body?.newName !== undefined;
      const hasColor = req.body?.color !== undefined;
      if (!hasNewName && !hasColor) {
        return res.status(400).json({ error: 'newName or color is required' });
      }

      let renamed = null;
      if (hasNewName) {
        const next = parseCategoryName(req.body.newName);
        if (next.error) return res.status(400).json({ error: next.error });
        renamed = await store.renameCategory(req.userId, name, next.value);
        if (!renamed.ok) return res.status(404).json({ error: 'category not found' });
        name = renamed.name; // follow the final (disambiguated) name for any recolor
      }

      if (hasColor) {
        if (!HEX_COLOR_RE.test(String(req.body.color))) {
          return res.status(400).json({ error: 'color must be a hex value like #4f9e6a' });
        }
        const result = await store.recolorCategory(req.userId, name, req.body.color);
        if (!result.ok) return res.status(404).json({ error: 'category not found' });
      }

      res.json({
        ok: true,
        name,
        disambiguated: renamed ? renamed.disambiguated : false,
        categories: store.getActive(req.userId).categories,
      });
    })
  );

  // Delete a category; the tag is removed from any items that used it (the items
  // themselves are kept).
  router.delete(
    '/categories',
    asyncH(async (req, res) => {
      const cur = parseCategoryName(req.body?.name);
      if (cur.error) return res.status(400).json({ error: cur.error });
      const result = await store.deleteCategory(req.userId, cur.value);
      if (!result.ok) return res.status(404).json({ error: 'category not found' });
      res.json({ ok: true, affected: result.affected });
    })
  );

  // ----- Import -----
  // Bulk-add projects/actions from a converted export (see the import schema).
  // Items are appended to whatever the user already has.
  router.post(
    '/import',
    asyncH(async (req, res) => {
      const parsed = parseImportBody(req.body);
      if (parsed.error) {
        logger.warn(`[api] POST /import rejected: ${parsed.error}`);
        return res.status(400).json({ error: parsed.error });
      }
      const result = await store.importItems(req.userId, parsed.items);
      logger.info(`[api] ${req.user.email} imported ${result.added} items (${result.projects}p/${result.actions}a)`);
      res.status(201).json({ ok: true, ...result });
    })
  );

  // On-demand email send for testing templates/SMTP (sends to the current user).
  router.post(
    '/email/test',
    asyncH(async (req, res) => {
      const type = req.query.type === 'weekly' ? 'weekly' : 'daily';
      logger.info(`[api] manual email test requested by ${req.user.email} (type=${type})`);
      await sendSummaryToUser({ config, store, user: req.user, type });
      res.json({ ok: true, type, to: req.user.email });
    })
  );

  return router;
}
