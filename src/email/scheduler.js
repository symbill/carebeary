import cron from 'node-cron';
import { sendSummaryToUser } from './mailer.js';
import { logger } from '../logger.js';

// Each user's summary is sent at a random offset within this window after the
// scheduled hour, so we don't fire every email at once (kinder to a personal
// Gmail SMTP and its rate limits).
const SPREAD_MS = 60 * 60 * 1000; // up to 1 hour

/**
 * Schedules one job per day at email.sendHour (in email.timezone) - configured to
 * midnight. When it fires, each due user's summary is sent at a random delay of
 * up to an hour, spreading the load instead of sending them all in one burst.
 * Each verified user gets the weekly review on their chosen day, the daily
 * summary on other days, or nothing - per their preferences.
 */
export function startScheduler({ config, store, users }) {
  if (!config.email || !config.email.enabled) {
    logger.info('[scheduler] email is disabled (email.enabled = false); no summaries will be scheduled.');
    return null;
  }

  const tz = config.email.timezone || 'UTC';
  const expression = `0 ${config.email.sendHour} * * *`;

  if (!cron.validate(expression)) {
    logger.error(`[scheduler] invalid cron expression "${expression}"; email scheduling disabled.`);
    return null;
  }

  const task = cron.schedule(
    expression,
    () => {
      const due = [];
      for (const user of users.listVerified()) {
        const type = users.scheduledSummaryType(user, tz);
        if (type) due.push({ user, type });
      }
      logger.info(`[scheduler] cron fired; staggering ${due.length} summary email(s) over up to 60 min`);
      for (const { user, type } of due) {
        const delay = Math.floor(Math.random() * SPREAD_MS);
        setTimeout(async () => {
          try {
            await sendSummaryToUser({ config, store, user, type });
          } catch (err) {
            logger.error(`[scheduler] failed to send ${type} summary to ${user.email}:`, err);
          }
        }, delay);
      }
    },
    { timezone: tz }
  );

  logger.info(
    `[scheduler] scheduled per-user summary email daily at ${String(config.email.sendHour).padStart(2, '0')}:00 ${tz} ` +
      `(staggered up to 60 min; weekly variant on each user's chosen day).`
  );
  return task;
}
