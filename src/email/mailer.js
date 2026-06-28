import nodemailer from 'nodemailer';
import { buildSummary, buildVerificationEmail, buildPasswordResetEmail, buildNudgeEmail } from './templates.js';
import { getEmailAttachments } from './assets.js';
import { signNudgeToken } from '../nudgetoken.js';
import { logger } from '../logger.js';

let transporter = null;

function getTransport(config) {
  if (transporter) return transporter;
  const s = config.email.smtp;
  const options = {
    host: s.host,
    port: s.port,
    secure: !!s.secure, // true for 465, false for 587/STARTTLS
    auth: s.user ? { user: s.user, pass: s.pass } : undefined,
    connectionTimeout: 15000,
    greetingTimeout: 10000,
    socketTimeout: 20000,
  };
  if (s.name) options.name = s.name;
  if (s.tls && typeof s.tls === 'object' && Object.keys(s.tls).length > 0) {
    options.tls = s.tls;
  }
  logger.info(`[email] creating SMTP transport for ${s.host}:${s.port} (secure=${!!s.secure}, user=${s.user || '(none)'})`);
  transporter = nodemailer.createTransport(options);
  return transporter;
}

function assertSmtp(config) {
  if (!config.email || !config.email.smtp || !config.email.smtp.host) {
    throw new Error('SMTP is not configured (set email.smtp.host in conf.json).');
  }
}

/** Sends the signup confirmation email containing a verification link. */
export async function sendVerificationEmail({ config, user, token }) {
  assertSmtp(config);
  const url = `${config.publicUrl}/verify?token=${encodeURIComponent(token)}`;
  const { subject, html, text } = buildVerificationEmail({
    email: user.email,
    url,
    timezone: user.timezone || config.email.timezone,
  });
  try {
    const info = await getTransport(config).sendMail({
      from: config.email.from,
      to: user.email,
      subject,
      html,
      text,
      attachments: getEmailAttachments(),
    });
    logger.info(`[email] sent verification email to ${user.email} (messageId ${info.messageId})`);
    return info;
  } catch (err) {
    logger.error(`[email] failed to send verification email to ${user.email}:`, err);
    throw err;
  }
}

/** Sends the password-reset email containing a reset link. */
export async function sendPasswordResetEmail({ config, user, token }) {
  assertSmtp(config);
  const url = `${config.publicUrl}/reset?token=${encodeURIComponent(token)}`;
  const { subject, html, text } = buildPasswordResetEmail({
    email: user.email,
    url,
    timezone: user.timezone || config.email.timezone,
  });
  try {
    const info = await getTransport(config).sendMail({
      from: config.email.from,
      to: user.email,
      subject,
      html,
      text,
      attachments: getEmailAttachments(),
    });
    logger.info(`[email] sent password-reset email to ${user.email} (messageId ${info.messageId})`);
    return info;
  } catch (err) {
    logger.error(`[email] failed to send password-reset email to ${user.email}:`, err);
    throw err;
  }
}

/**
 * Builds and sends a daily or weekly summary of a single user's own items.
 * @param {{config:object, store:object, user:object, type:'daily'|'weekly'}} params
 */
export async function sendSummaryToUser({ config, store, user, type }) {
  assertSmtp(config);
  const { projects, actions, categories } = store.getActive(user.id);
  const timezone = user.timezone || config.email.timezone;
  logger.info(`[email] building ${type} summary for ${user.email} (${projects.length}p/${actions.length}a)`);
  const { subject, html, text } = buildSummary({
    projects,
    actions,
    categories,
    type,
    timezone,
    now: new Date(),
    publicUrl: config.publicUrl,
  });

  try {
    const info = await getTransport(config).sendMail({
      from: config.email.from,
      to: user.email,
      subject,
      html,
      text,
      attachments: getEmailAttachments(),
    });
    logger.info(`[email] sent ${type} summary to ${user.email} (messageId ${info.messageId})`);
    return info;
  } catch (err) {
    logger.error(`[email] failed to send ${type} summary to ${user.email}:`, err);
    throw err;
  }
}

/**
 * Sends a single "extra nudge" reminder email for one item (subject
 * `Nudge: <title>`). `kind` is 'projects' | 'actions'; `categories` is the
 * user's central category map (for the item's color bubble).
 * @param {{config:object, user:object, item:object, kind:string, categories?:object}} params
 */
export async function sendNudgeToUser({ config, user, item, kind, categories = {} }) {
  assertSmtp(config);
  const timezone = user.timezone || config.email.timezone;
  // A signed, login-free link to stop nudging (or delete) this item from email.
  const base = String(config.publicUrl || '').replace(/\/+$/, '');
  const manageUrl = `${base}/nudge/${signNudgeToken({ userId: user.id, kind, id: item.id })}`;
  const { subject, html, text } = buildNudgeEmail({
    item,
    kind,
    categories,
    timezone,
    publicUrl: config.publicUrl,
    manageUrl,
  });

  try {
    const info = await getTransport(config).sendMail({
      from: config.email.from,
      to: user.email,
      subject,
      html,
      text,
      attachments: getEmailAttachments(),
    });
    logger.info(`[email] sent nudge to ${user.email} for "${item.title}" (messageId ${info.messageId})`);
    return info;
  } catch (err) {
    logger.error(`[email] failed to send nudge to ${user.email} for "${item.title}":`, err);
    throw err;
  }
}
