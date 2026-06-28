// Carebeary email templates - themed to mirror the web client.
//
// Design goals:
//  - One embedded image only: the circular bear medallion (cid:bear), shown big
//    and centered like the web sign-in page (no header/footer ribbons, no lotus).
//  - Mirror the site's "Marigold Festival" look: warm parchment page, white card,
//    marigold-orange + saffron-gold + magenta accents, geometric (Poppins/Jost)
//    type with safe fallbacks.
//  - Light by default with a `prefers-color-scheme: dark` skin matching the
//    site's "Midnight Teal" dark mode.
//  - Robust + responsive: table layout, inlined CSS, fixed-layout item tables and
//    a max-width:600 card that goes fluid (and full-width CTAs) on small screens.

const THEME = {
  // Marigold Festival palette (light) - from the web theme.
  // Page (surround) matches the card so the email reads as one clean white sheet.
  page: '#ffffff',
  page2: '#f6e8c6',
  card: '#ffffff',
  ink: '#3a2410',
  muted: '#9c8463',
  maroon: '#e8651e', // marigold orange (primary)
  maroonDeep: '#c2410c', // headings / emphasis
  gold: '#f4b400', // saffron (accent)
  goldSoft: '#e0992a',
  lapis: '#c2186a', // magenta (secondary / tagline)
  line: '#e6cf9c',
  chipBg: '#faf3df',
  rowA: '#fffdf6',
  rowB: '#fbf4e3',
  // Geometric display + body stacks (web uses Poppins / Jost) with safe fallbacks.
  display: "'Poppins','Trebuchet MS','Segoe UI',Verdana,sans-serif",
  sans: "'Jost','Century Gothic','Avenir Next','Segoe UI',Helvetica,Arial,sans-serif",
};

// Midnight Teal dark palette - mirrors the site's dark mode.
const DARK = {
  page: '#0c1c1b',
  card: '#14302e',
  cardLine: '#2c4f4a',
  ink: '#eaf3ef',
  muted: '#8eb4ad',
  maroon: '#ff7d3a',
  maroonDeep: '#ffa05a',
  goldSoft: '#d6a043',
  lapis: '#ff5ea0',
  rowA: '#14302e',
  rowB: '#102826',
  chipBg: 'rgba(255,125,58,0.17)',
};

// Default category color (matches the web client) used when a category has no
// recorded color, so the bar/bubble always render with something sensible.
const DEFAULT_CATEGORY_COLOR = '#4f9e6a';

// The hex color for a category name, from the user's central category map.
function categoryColor(name, categories) {
  if (!name) return null;
  const info = categories && categories[name];
  return (info && info.color) || DEFAULT_CATEGORY_COLOR;
}

// A readable ink (dark or light) for text/outline on a given background color.
// Ported from the web client so the category bubbles read identically.
function contrastInk(hex) {
  const c = String(hex).replace('#', '');
  if (c.length !== 6) return '#2a1c0b';
  const ch = (i) => parseInt(c.slice(i, i + 2), 16) / 255;
  const lin = (v) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
  const lum = 0.2126 * lin(ch(0)) + 0.7152 * lin(ch(2)) + 0.0722 * lin(ch(4));
  return lum > 0.5 ? '#2a1c0b' : '#fff8ee';
}

// ----- date helpers (timezone-aware, no external deps) -----

function zonedParts(date, tz) {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const parts = {};
  for (const p of dtf.formatToParts(date)) parts[p.type] = p.value;
  let hour = Number(parts.hour);
  if (hour === 24) hour = 0;
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour,
    minute: Number(parts.minute),
    second: Number(parts.second),
  };
}

function zonedTimeToUtc(y, mo, d, h, mi, s, tz) {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  const p = zonedParts(new Date(guess), tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return new Date(guess - (asUtc - guess));
}

function startOfDayUtc(date, tz) {
  const p = zonedParts(date, tz);
  return zonedTimeToUtc(p.year, p.month, p.day, 0, 0, 0, tz);
}

function formatShort(value, tz) {
  if (!value) return '';
  return new Intl.DateTimeFormat('en-US', { timeZone: tz, month: 'short', day: 'numeric' }).format(new Date(value));
}

function formatLong(value, tz) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date(value));
}

// Zero-padded MM-DD in the user's timezone (e.g. "06-12"), for the daily subject.
function formatNumericMd(value, tz) {
  return new Intl.DateTimeFormat('en-US', { timeZone: tz, month: '2-digit', day: '2-digit' })
    .format(new Date(value))
    .replace('/', '-');
}

// Friendly "Created" label: recent items get an italic relative phrase (Today /
// Yesterday / "N days ago"); anything a week or older gets the plain short date.
function createdLabel(value, tz, now) {
  const created = startOfDayUtc(new Date(value), tz).getTime();
  const today = startOfDayUtc(now, tz).getTime();
  const days = Math.round((today - created) / 86400000);
  if (days <= 0) return { text: 'Today', relative: true };
  if (days === 1) return { text: 'Yesterday', relative: true };
  if (days <= 6) return { text: `${days} days ago`, relative: true };
  return { text: formatShort(value, tz), relative: false };
}

// ----- html helpers -----

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function normalizeBase(publicUrl) {
  return String(publicUrl || '').replace(/\/+$/, '');
}

// <head>: web fonts (progressive; safe fallbacks), color-scheme, dark-mode skin,
// and a small responsive sheet (fluid card + full-width CTA on phones).
function headHtml() {
  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<meta name="color-scheme" content="light dark">` +
    `<meta name="supported-color-schemes" content="light dark">` +
    `<style>` +
    `@import url('https://fonts.googleapis.com/css2?family=Jost:wght@400;500;600;700&family=Poppins:wght@500;600;700;800&display=swap');` +
    `:root{color-scheme:light dark;}` +
    `body{margin:0;padding:0;width:100%!important;}` +
    `img{border:0;line-height:100%;outline:none;text-decoration:none;-ms-interpolation-mode:bicubic;}` +
    `table{border-collapse:collapse;}` +
    `a{color:${THEME.maroon};}` +
    `@media (prefers-color-scheme: dark){` +
    `.cb-page{background:${DARK.page}!important;}` +
    `.cb-card{background:${DARK.card}!important;border-color:${DARK.cardLine}!important;}` +
    `.cb-border{border-color:${DARK.cardLine}!important;}` +
    `.cb-ink{color:${DARK.ink}!important;}` +
    `.cb-muted{color:${DARK.muted}!important;}` +
    `.cb-head{color:${DARK.maroonDeep}!important;}` +
    `.cb-row{background:${DARK.rowA}!important;}` +
    `.cb-row-alt{background:${DARK.rowB}!important;}` +
    `.cb-chip{background:${DARK.chipBg}!important;border-color:${DARK.goldSoft}!important;color:${DARK.maroonDeep}!important;}` +
    `.cb-btn,.cb-btn-a{background:${DARK.maroon}!important;border-color:${DARK.maroonDeep}!important;}` +
    `.cb-link{color:${DARK.maroonDeep}!important;}` +
    `}` +
    `@media (max-width:620px){` +
    // Full-bleed card on phones: drop the outer gutter, side borders and rounded
    // corners so the email spans edge-to-edge (inner content padding stays).
    `.cb-gutter{padding-left:0!important;padding-right:0!important;}` +
    `.cb-shell{width:100%!important;max-width:100%!important;border-radius:0!important;border-left-width:0!important;border-right-width:0!important;}` +
    `.cb-hero{padding:0 20px 6px!important;}` +
    `.cb-cta{width:100%!important;}` +
    `.cb-cta-a{display:block!important;}` +
    // Item tables go truly edge-to-edge on phones (more room for the 3 columns).
    `.cb-sec-table{padding-left:0!important;padding-right:0!important;}` +
    `.cb-itable{border-radius:0!important;border-left-width:0!important;border-right-width:0!important;}` +
    `}` +
    `</style></head>`
  );
}

// The prominent, centered bear medallion (mirrors the web sign-in mark). No
// wordmark/tagline - just the bear. When `linkUrl` is given it links into the
// app; an optional `subtitle` adds a small uppercase label (used by auth emails).
function heroHeader(subtitle, linkUrl) {
  const img =
    `<img src="cid:bear" width="112" height="112" alt="Carebeary" ` +
    `style="display:block;margin:0 auto;width:112px;height:112px;border:0;" />`;
  const bear = linkUrl
    ? `<a href="${esc(linkUrl)}" target="_blank" style="text-decoration:none;border:0;display:inline-block;">${img}</a>`
    : img;
  return (
    `<tr><td class="cb-card cb-hero" align="center" style="padding:0 24px 8px;background:${THEME.card};">` +
    bear +
    (subtitle
      ? `<div class="cb-muted" style="font-family:${THEME.sans};font-size:12.5px;letter-spacing:.12em;` +
        `text-transform:uppercase;color:${THEME.muted};margin-top:16px;">${subtitle}</div>`
      : '') +
    `</td></tr>`
  );
}

// Category "bubble" filled with the category's own color (contrasting ink for
// text + outline), mirroring the web list chip. No `cb-chip` class here on
// purpose: the category color is the same in light and dark, so we don't want
// the dark-mode chip override to repaint it.
function categoryBadge(category, color) {
  if (!category) return ''; // no category -> leave the cell empty
  const bg = color || DEFAULT_CATEGORY_COLOR;
  const ink = contrastInk(bg);
  return (
    `<span style="display:inline-block;padding:3px 11px;border:1px solid ${ink};` +
    `border-radius:11px;background:${bg};color:${ink};font-size:13px;` +
    `font-family:${THEME.sans};white-space:nowrap;">${esc(category)}</span>`
  );
}

function thStyle() {
  return (
    `padding:10px 14px;background:${THEME.maroon};color:#fff3df;font-family:${THEME.sans};` +
    `font-size:12px;letter-spacing:.06em;text-transform:uppercase;font-weight:700;`
  );
}

function tdStyle() {
  return `padding:13px 14px;font-family:${THEME.sans};font-size:16px;vertical-align:top;border-top:1px solid ${THEME.line};`;
}

function itemsTable(items, tz, now, categories) {
  if (!items.length) {
    return `<p class="cb-muted" style="margin:6px 0 0;color:${THEME.muted};font-style:italic;font-size:15px;font-family:${THEME.sans};">Nothing here.</p>`;
  }
  // A narrow first column is the per-category color bar (mirrors the web list's
  // left bar). Its header cell is just the maroon header strip.
  const head =
    `<tr>` +
    `<th style="background:${THEME.maroon};padding:0;font-size:0;line-height:0;">&nbsp;</th>` +
    `<th align="left" style="${thStyle()}">Item</th>` +
    `<th align="left" style="${thStyle()}">Category</th>` +
    `<th align="right" style="${thStyle()}">Created</th>` +
    `</tr>`;

  const cellWrap = 'word-break:break-word;overflow-wrap:anywhere;';
  const rows = items
    .map((it, i) => {
      const rowClass = i % 2 ? 'cb-row' : 'cb-row-alt';
      const zebra = i % 2 ? THEME.rowA : THEME.rowB;
      const c = createdLabel(it.created, tz, now);
      const created = c.relative ? `<span style="font-style:italic;">${esc(c.text)}</span>` : esc(c.text);
      const catColor = categoryColor(it.category, categories);
      // The bar uses the category's color (transparent when uncategorized). It's
      // set inline on the cell so the dark-mode row/border overrides leave it be.
      const bar = catColor || 'transparent';
      return (
        `<tr class="${rowClass}" style="background:${zebra};">` +
        `<td class="cb-border" style="padding:0;background:${bar};font-size:0;line-height:0;border-top:1px solid ${THEME.line};">&nbsp;</td>` +
        `<td class="cb-ink cb-border" style="${tdStyle()}${cellWrap}color:${THEME.ink};font-weight:600;">${esc(it.title)}</td>` +
        `<td class="cb-border" style="${tdStyle()}${cellWrap}">${categoryBadge(it.category, catColor)}</td>` +
        `<td class="cb-muted cb-border" style="${tdStyle()}text-align:right;color:${THEME.muted};white-space:nowrap;font-size:13px;">${created}</td>` +
        `</tr>`
      );
    })
    .join('');

  // Fixed layout with explicit column widths so the columns always fit narrow
  // (mobile) widths instead of overflowing off-screen.
  return (
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" ` +
    `class="cb-border cb-itable" style="width:100%;table-layout:fixed;border-collapse:separate;border-spacing:0;` +
    `border:1px solid ${THEME.line};border-radius:10px;overflow:hidden;">` +
    `<colgroup><col style="width:13px;"><col style="width:44%;"><col style="width:24%;"><col style="width:30%;"></colgroup>` +
    `<thead>${head}</thead><tbody>${rows}</tbody></table>`
  );
}

// A labelled subsection (e.g. "Next Actions") with its item count + table. The
// title keeps its side padding; the table sits in its own cell so it can go
// edge-to-edge on phones (see the .cb-sec-table rule).
function sectionCard(title, count, innerHtml) {
  return (
    `<tr><td style="padding:16px 22px 8px;">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>` +
    `<td class="cb-head" style="font-family:${THEME.display};font-size:20px;color:${THEME.maroonDeep};font-weight:700;">${esc(title)}</td>` +
    `<td align="right" class="cb-muted" style="font-family:${THEME.sans};font-size:14px;color:${THEME.muted};">${count} item${count === 1 ? '' : 's'}</td>` +
    `</tr></table></td></tr>` +
    `<tr><td class="cb-sec-table" style="padding:0 22px;">${innerHtml}</td></tr>`
  );
}

// A large, bulletproof-ish CTA button (flat marigold; full-width on phones).
function ctaButton(label, url) {
  return (
    `<table role="presentation" cellpadding="0" cellspacing="0" class="cb-cta" style="margin:0 auto;">` +
    `<tr><td align="center" bgcolor="${THEME.maroon}" class="cb-btn" style="border-radius:12px;mso-padding-alt:16px 34px;">` +
    `<a href="${esc(url)}" target="_blank" class="cb-cta-a cb-btn-a" ` +
    `style="display:inline-block;padding:16px 34px;font-family:${THEME.display};font-size:17px;font-weight:700;` +
    `color:#fff6e6;text-decoration:none;border-radius:12px;background:${THEME.maroon};border:1px solid ${THEME.maroonDeep};">` +
    `${esc(label)}</a></td></tr></table>`
  );
}

function ctaRow(label, url) {
  return `<tr><td align="center" style="padding:20px 22px 4px;">${ctaButton(label, url)}</td></tr>`;
}

function footerRow(tz, note, prefsUrl) {
  const prefs = prefsUrl
    ? `<div style="margin-top:9px;"><a href="${esc(prefsUrl)}" class="cb-link" ` +
      `style="color:${THEME.maroon};text-decoration:underline;">Email preferences</a></div>`
    : '';
  return (
    `<tr><td class="cb-card cb-muted" style="padding:22px 22px 26px;text-align:center;font-family:${THEME.sans};` +
    `color:${THEME.muted};font-size:13px;line-height:1.6;background:${THEME.card};border-top:1px solid ${THEME.line};">` +
    `${note || 'A place to bear your cares'} &middot; ${esc(formatShort(new Date(), tz))}` +
    prefs +
    `</td></tr>`
  );
}

// Outer page + card wrapper shared by all emails (4px gold top accent like the
// web dialogs; rounded card on a warm parchment page).
function wrap(innerRows) {
  return (
    headHtml() +
    `<body class="cb-page" style="margin:0;padding:0;background:${THEME.page};">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" class="cb-page" style="background:${THEME.page};padding:0 0 24px;">` +
    `<tr><td align="center" class="cb-gutter" style="padding:0 12px;">` +
    `<table role="presentation" width="600" cellpadding="0" cellspacing="0" bgcolor="${THEME.card}" ` +
    `class="cb-shell cb-card cb-border" style="width:100%;max-width:600px;background:${THEME.card};border:1px solid ${THEME.line};` +
    `border-top:4px solid ${THEME.gold};border-radius:16px;overflow:hidden;box-shadow:0 4px 18px rgba(94,20,20,.10);">` +
    innerRows +
    `</table></td></tr></table></body></html>`
  );
}

// A vertical spacer row (used to separate the last content block from the footer).
function spacerRow(h) {
  return `<tr><td style="height:${h}px;line-height:${h}px;font-size:0;">&nbsp;</td></tr>`;
}

// Shared shell: bear hero + body rows + footer (with a gap above the footer rule).
function emailShell({ subtitle, bodyRows, tz, footerNote, heroLink, prefsUrl }) {
  return wrap(heroHeader(subtitle, heroLink) + bodyRows + spacerRow(28) + footerRow(tz, footerNote, prefsUrl));
}

// ----- public API -----

/** Builds the email-confirmation message sent at signup. */
export function buildVerificationEmail({ email, url, timezone = 'UTC' }) {
  const tz = timezone || 'UTC';
  const body =
    `<tr><td class="cb-head" style="padding:24px 22px 6px;font-family:${THEME.display};font-size:22px;` +
    `color:${THEME.maroonDeep};font-weight:700;">Welcome</td></tr>` +
    `<tr><td class="cb-ink" style="padding:4px 22px 0;font-family:${THEME.sans};font-size:16px;line-height:1.6;color:${THEME.ink};">` +
    `A place to bear your cares. Please confirm <strong>${esc(email)}</strong> to activate your account ` +
    `and begin Getting Things Done.</td></tr>` +
    `<tr><td style="padding:22px 22px 6px;" align="center">${ctaButton('Confirm my email', url)}</td></tr>` +
    `<tr><td class="cb-muted" style="padding:10px 22px 4px;font-family:${THEME.sans};font-size:13px;color:${THEME.muted};line-height:1.6;">` +
    `Or paste this link into your browser:<br>` +
    `<a href="${esc(url)}" class="cb-link" style="color:${THEME.maroon};word-break:break-all;">${esc(url)}</a></td></tr>` +
    `<tr><td class="cb-muted" style="padding:10px 22px 6px;font-family:${THEME.sans};font-size:13px;color:${THEME.muted};">` +
    `This link expires in 24 hours. If you didn't create a Carebeary account, you can ignore this email.</td></tr>`;

  return {
    subject: 'Confirm your Carebeary email',
    html: emailShell({ subtitle: 'Confirm your email', bodyRows: body, tz }),
    text:
      `Welcome to Carebeary - a place to bear your cares.\n\n` +
      `Confirm ${email} by opening this link (expires in 24 hours):\n${url}\n\n` +
      `If you didn't create an account, you can ignore this email.\n`,
  };
}

/** Builds the password-reset email. */
export function buildPasswordResetEmail({ email, url, timezone = 'UTC' }) {
  const tz = timezone || 'UTC';
  const body =
    `<tr><td class="cb-head" style="padding:24px 22px 6px;font-family:${THEME.display};font-size:22px;` +
    `color:${THEME.maroonDeep};font-weight:700;">Reset your password</td></tr>` +
    `<tr><td class="cb-ink" style="padding:4px 22px 0;font-family:${THEME.sans};font-size:16px;line-height:1.6;color:${THEME.ink};">` +
    `We received a request to reset the password for <strong>${esc(email)}</strong>. ` +
    `Choose a new one using the button below.</td></tr>` +
    `<tr><td style="padding:22px 22px 6px;" align="center">${ctaButton('Choose a new password', url)}</td></tr>` +
    `<tr><td class="cb-muted" style="padding:10px 22px 4px;font-family:${THEME.sans};font-size:13px;color:${THEME.muted};line-height:1.6;">` +
    `Or paste this link into your browser:<br>` +
    `<a href="${esc(url)}" class="cb-link" style="color:${THEME.maroon};word-break:break-all;">${esc(url)}</a></td></tr>` +
    `<tr><td class="cb-muted" style="padding:10px 22px 6px;font-family:${THEME.sans};font-size:13px;color:${THEME.muted};">` +
    `This link expires in 1 hour. If you didn't request a reset, you can safely ignore this email &mdash; ` +
    `your password won't change.</td></tr>`;

  return {
    subject: 'Reset your Carebeary password',
    html: emailShell({ subtitle: 'Password reset', bodyRows: body, tz }),
    text:
      `Reset your Carebeary password for ${email}.\n\n` +
      `Open this link to choose a new password (expires in 1 hour):\n${url}\n\n` +
      `If you didn't request this, you can ignore this email.\n`,
  };
}

/**
 * Builds the daily/weekly summary email: the user's Next Actions then Projects,
 * each in a compact table. The bear hero links into the app; weekly emails also
 * lead with a big "Start weekly review" button.
 */
export function buildSummary({
  projects,
  actions,
  categories = {},
  type = 'daily',
  timezone = 'UTC',
  now = new Date(),
  publicUrl = '',
}) {
  const tz = timezone || 'UTC';
  const dateLabel = formatLong(now, tz);
  const mdLabel = formatNumericMd(now, tz);
  const subject = type === 'weekly' ? 'Weekly GTD review' : `Daily GTD (${mdLabel})`;

  const base = normalizeBase(publicUrl);
  const reviewUrl = `${base}/review`;
  const appUrl = `${base}/`;
  const accountUrl = `${base}/account`;

  const html = renderHtml({ type, projects, actions, categories, tz, now, reviewUrl, appUrl, accountUrl });
  const text = renderText({ type, mdLabel, dateLabel, projects, actions, tz, now, reviewUrl, appUrl, accountUrl });
  return { subject, html, text };
}

function renderHtml({ type, projects, actions, categories, tz, now, reviewUrl, appUrl, accountUrl }) {
  // Weekly leads with the review CTA; daily relies on the linked bear hero.
  const lead = type === 'weekly' ? ctaRow('Start weekly review', reviewUrl) : '';

  const body =
    lead +
    sectionCard('Next Actions', actions.length, itemsTable(actions, tz, now, categories)) +
    sectionCard('Projects', projects.length, itemsTable(projects, tz, now, categories));

  return emailShell({ bodyRows: body, tz, footerNote: 'Sent by Carebeary', heroLink: appUrl, prefsUrl: accountUrl });
}

/**
 * Builds a single-item "nudge" reminder email. Subject is `Nudge: <title>`; the
 * body shows the item (with its category bubble + any notes) and a button into
 * the app. `kind` is 'projects' | 'actions' (for the deep link + label).
 */
export function buildNudgeEmail({ item, kind = 'actions', categories = {}, timezone = 'UTC', publicUrl = '', manageUrl = '' }) {
  const tz = timezone || 'UTC';
  const base = normalizeBase(publicUrl);
  const appUrl = `${base}/`;
  const emailPrefsUrl = `${base}/email`;
  const itemKind = kind === 'projects' ? 'projects' : 'actions';
  const itemUrl = item && item.id ? `${base}/${itemKind}/${item.id}` : appUrl;
  const kindLabel = itemKind === 'projects' ? 'project' : 'next action';
  const title = (item && item.title) || '(untitled)';
  const catColor = categoryColor(item && item.category, categories);
  const badgeRow = item && item.category
    ? `<tr><td style="padding:2px 22px 0;">${categoryBadge(item.category, catColor)}</td></tr>`
    : '';
  const notesRow = item && item.description
    ? `<tr><td class="cb-muted" style="padding:12px 22px 0;font-family:${THEME.sans};font-size:15px;line-height:1.6;` +
      `color:${THEME.muted};white-space:pre-wrap;word-break:break-word;">${esc(item.description)}</td></tr>`
    : '';
  // A quiet text link to manage this item's nudging straight from the inbox.
  const manageRow = manageUrl
    ? `<tr><td class="cb-muted" style="padding:18px 22px 0;font-family:${THEME.sans};font-size:13.5px;line-height:1.6;color:${THEME.muted};">` +
      `<a href="${esc(manageUrl)}" class="cb-link" style="color:${THEME.maroon};text-decoration:underline;">` +
      `Stop nudging for &ldquo;${esc(title)}&rdquo;</a></td></tr>`
    : '';

  const body =
    `<tr><td class="cb-head" style="padding:24px 22px 2px;font-family:${THEME.display};font-size:22px;` +
    `color:${THEME.maroonDeep};font-weight:700;">Just a nudge</td></tr>` +
    `<tr><td class="cb-muted" style="padding:0 22px 8px;font-family:${THEME.sans};font-size:14px;color:${THEME.muted};">` +
    `A gentle reminder about this ${kindLabel}:</td></tr>` +
    `<tr><td class="cb-ink" style="padding:6px 22px 0;font-family:${THEME.display};font-size:20px;font-weight:700;` +
    `color:${THEME.ink};word-break:break-word;">${esc(title)}</td></tr>` +
    badgeRow +
    notesRow +
    ctaRow('Open in Carebeary', itemUrl) +
    manageRow;

  const text =
    `Nudge: ${title}\n\n` +
    `A gentle reminder about this ${kindLabel}.` +
    (item && item.category ? `  [${item.category}]` : '') +
    (item && item.description ? `\n\n${item.description}` : '') +
    `\n\nOpen Carebeary:\n${itemUrl}\n` +
    (manageUrl ? `\nStop nudging for "${title}":\n${manageUrl}\n` : '') +
    `\nEmail preferences: ${emailPrefsUrl}\n`;

  return {
    subject: `Nudge: ${title}`,
    html: emailShell({ subtitle: 'Nudge', bodyRows: body, tz, footerNote: 'Sent by Carebeary', heroLink: appUrl, prefsUrl: emailPrefsUrl }),
    text,
  };
}

function renderText({ type, mdLabel, dateLabel, projects, actions, tz, now, reviewUrl, appUrl, accountUrl }) {
  const line = (it) => `    - ${it.title}${it.category ? `  [${it.category}]` : ''}  (${createdLabel(it.created, tz, now).text})`;
  const block = (items) => (items.length ? items.map(line).join('\n') : '    (none)');
  const title = type === 'weekly' ? 'Weekly GTD review' : `Daily GTD (${mdLabel})`;
  const cta =
    type === 'weekly'
      ? `Start your weekly review:\n${reviewUrl}\n\n`
      : `Open CarebearyGTD:\n${appUrl}\n\n`;
  return (
    `${title}\n${dateLabel}\n\n` +
    cta +
    `Next Actions (${actions.length}):\n${block(actions)}\n\n` +
    `Projects (${projects.length}):\n${block(projects)}\n` +
    (accountUrl ? `\nEmail preferences: ${accountUrl}\n` : '')
  );
}
