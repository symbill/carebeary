import cron from 'node-cron';
import { sendSummaryToUser, sendNudgeToUser } from './mailer.js';
import { logger } from '../logger.js';

// Each user's summary is sent at a random offset within this window after the
// scheduled hour, so we don't fire every email at once (kinder to a personal
// Gmail SMTP and its rate limits).
const SPREAD_MS = 60 * 60 * 1000; // up to 1 hour

// Nudges are time-of-day reminders, so they get a much smaller stagger window.
const NUDGE_SPREAD_MS = 5 * 60 * 1000; // up to 5 minutes

// The local hour (in the user's timezone) at which each nudge level fires:
//   level 1 -> noon; level 2 -> +9am; level 3 -> +4pm.
// Given the local hour, the minimum item nudge-level that is due, or 0 if none.
function nudgeLevelForHour(hour) {
  if (hour === 12) return 1;
  if (hour === 9) return 2;
  if (hour === 16) return 3;
  return 0;
}

// The wall-clock hour (0-23) at `date` in IANA timezone `tz`, or null if unknown.
function hourInTimezone(date, tz) {
  try {
    const s = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: '2-digit', hour12: false }).format(date);
    let h = parseInt(s, 10);
    if (h === 24) h = 0; // some ICU builds render midnight as "24"
    return Number.isFinite(h) ? h : null;
  } catch {
    return null;
  }
}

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

  const nudgeTask = startNudgeScheduler({ config, store, users, tz });
  return { summaryTask: task, nudgeTask };
}

/**
 * Hourly job that sends per-item "extra nudge" reminders. It fires at the top of
 * every hour; for each verified user (with nudges enabled) whose local time is a
 * nudge hour, it sends one `Nudge: <title>` email per item flagged at or above
 * that hour's level (noon=1, 9am=2, 4pm=3), staggered over a few minutes.
 */
function startNudgeScheduler({ config, store, users, tz }) {
  const expression = '0 * * * *'; // top of every hour

  if (!cron.validate(expression)) {
    logger.error(`[scheduler] invalid nudge cron expression "${expression}"; nudges disabled.`);
    return null;
  }

  const task = cron.schedule(
    expression,
    () => {
      const now = new Date();
      let scheduled = 0;
      for (const user of users.listVerified()) {
        if (!users.nudgeEmailEnabled(user)) continue;
        const userTz = user.timezone || tz;
        const hour = hourInTimezone(now, userTz);
        const level = hour == null ? 0 : nudgeLevelForHour(hour);
        if (!level) continue;

        let data;
        try {
          data = store.getActive(user.id);
        } catch (err) {
          logger.error(`[scheduler] could not load items for ${user.email} (nudge):`, err);
          continue;
        }
        const due = [
          ...data.actions.map((item) => ({ item, kind: 'actions' })),
          ...data.projects.map((item) => ({ item, kind: 'projects' })),
        ].filter(({ item }) => (item.nudges || 0) >= level);
        if (!due.length) continue;

        for (const { item, kind } of due) {
          const delay = Math.floor(Math.random() * NUDGE_SPREAD_MS);
          setTimeout(async () => {
            try {
              await sendNudgeToUser({ config, user, item, kind, categories: data.categories });
            } catch (err) {
              logger.error(`[scheduler] failed to send nudge to ${user.email} for "${item.title}":`, err);
            }
          }, delay);
          scheduled += 1;
        }
      }
      if (scheduled) logger.info(`[scheduler] hourly nudge tick: staggering ${scheduled} nudge email(s) over up to 5 min`);
    },
    { timezone: tz }
  );

  logger.info('[scheduler] scheduled hourly nudge check (per-item reminders at 9am / noon / 4pm in each user\'s timezone).');
  return task;
}
