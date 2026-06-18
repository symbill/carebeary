import { api, setUnauthorizedHandler } from "./api.js";
import { log } from "./log.js";
import { renderMarkdown } from "./markdown.js";

const KIND_LABEL = { actions: "Actions", projects: "Projects" };

// Default category color (a theme-friendly green) used until a category is given
// an explicit color. The color is shared by every item of that category name.
const DEFAULT_CATEGORY_COLOR = "#4f9e6a";

const state = {
  user: null, // { id, email, verified } when signed in
  pendingEmail: null, // email awaiting confirmation (for the resend flow)
  data: { projects: [], actions: [], categoryColors: {} },
  listKind: "actions",
  // Active category filter per list (null = show all).
  categoryFilter: { actions: null, projects: null },
  createKind: "actions",
  createMode: "create", // "create" | "edit"
  editId: null,
  editKind: null, // the item's kind when editing began (to detect a type change)
  createOrigin: { view: "home" },
  detailKind: "actions",
  detailId: null,
  reviewQueue: null, // ordered list of project ids for the current review session
  reviewIndex: 0,
};

// Preset category colors offered in the picker (theme-friendly, 5 per row -> a
// 5x5 grid). Ordered roughly as a spectrum so the grid reads pleasantly.
const CATEGORY_PALETTE = [
  // reds -> orange -> gold
  "#d1493f", "#e8651e", "#e0992a", "#c9a227", "#b5651d",
  // greens
  "#8aa63c", "#5f9e4f", "#4f9e6a", "#3fa07a", "#2f9e8f",
  // teal -> blue -> indigo
  "#2b8aa0", "#3f88c5", "#4f6bd0", "#5b6b9e", "#6d5bd0",
  // purple -> magenta -> rose
  "#8a52c4", "#a84fb0", "#c2186a", "#d14d7e", "#cf6b5e",
  // browns + neutrals
  "#8a5a2b", "#6f6240", "#5f7a52", "#6b7280", "#4b5563",
];

// Color for a category name (its assigned color, or the default green).
function categoryColor(name) {
  if (!name) return DEFAULT_CATEGORY_COLOR;
  const colors = state.data.categoryColors || {};
  return colors[name] || DEFAULT_CATEGORY_COLOR;
}

// The first palette color not already taken by an existing category, so a new
// category defaults to a fresh, distinct color. Falls back to the default when
// every preset is already in use.
function firstUnusedCategoryColor() {
  const used = new Set();
  for (const cat of categoriesFromData()) used.add(categoryColor(cat).toLowerCase());
  for (const color of CATEGORY_PALETTE) {
    if (!used.has(color.toLowerCase())) return color;
  }
  return DEFAULT_CATEGORY_COLOR;
}

// A readable ink (dark or light) for text/outline on a given background color.
function contrastInk(hex) {
  const c = String(hex).replace("#", "");
  if (c.length !== 6) return "#2a1c0b";
  const ch = (i) => parseInt(c.slice(i, i + 2), 16) / 255;
  const lin = (v) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
  const lum = 0.2126 * lin(ch(0)) + 0.7152 * lin(ch(2)) + 0.0722 * lin(ch(4));
  return lum > 0.5 ? "#2a1c0b" : "#fff8ee";
}

// Paint a category chip: filled with its color, text + outline in a contrasting ink.
function styleCatChip(el, color) {
  const ink = contrastInk(color);
  el.style.background = color;
  el.style.color = ink;
  el.style.borderColor = ink;
}

// Screens reachable without signing in.
const PUBLIC_VIEWS = new Set(["landing", "login", "signup", "forgot"]);
// Informational screens anyone can view, signed in or out (no redirect either way).
const ALWAYS_VIEWS = new Set(["about"]);
const isAuthed = () => !!state.user;

const KIND_SINGULAR = { actions: "Action", projects: "Project" };

const $ = (sel) => document.querySelector(sel);

function findItem(kind, id) {
  return (state.data[kind] || []).find((it) => it.id === id) || null;
}

function formatDateTime(value) {
  if (!value) return "";
  try {
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return value;
    // Requested format: e.g. "2026-June-7, 11:02 AM" (year-FullMonth-day).
    const month = d.toLocaleString("en-US", { month: "long" });
    const time = d.toLocaleString("en-US", { hour: "numeric", minute: "2-digit" });
    return `${d.getFullYear()}-${month}-${d.getDate()}, ${time}`;
  } catch {
    return value;
  }
}

// ---------- routing (History API, clean paths) ----------
// The URL path is the source of truth for the current screen, so deep links and
// the browser Back/Forward buttons work as expected. Path forms:
//   /                      home
//   /actions               the actions list
//   /projects/<id>         a project's detail
//   /new                   the new-item form (alias of /actions/new)
//   /projects/<id>/edit    edit a project
function showView(name) {
  log.debug(`view -> ${name}`);
  state.view = name;
  closeItemMenu();
  for (const view of document.querySelectorAll(".view")) {
    view.hidden = view.id !== "view-" + name;
  }
  // Dismiss any on-screen keyboard carried over from the previous view and reset
  // the scroll position. Fixes the post-login "scrolled up a bit" state on mobile,
  // where the soft keyboard (open on the password field) left a scroll offset.
  const active = document.activeElement;
  if (active && active !== document.body && typeof active.blur === "function") active.blur();
  window.scrollTo(0, 0);
  setAuthState();
  updateChrome();
}

function goHome() {
  showView("home");
}

// Reflects auth state on <body> so the desktop sidebar shows only when signed in.
function setAuthState() {
  document.body.classList.toggle("is-authed", isAuthed());
}

// The nav "section" the current view belongs to (for sidebar highlighting).
function currentSection() {
  switch (state.view) {
    case "list":
      return state.listKind;
    case "detail":
      return state.detailKind;
    case "create":
      return state.createKind === "projects" ? "projects" : "new";
    case "edit":
      return state.detailKind;
    case "review":
      return "review";
    case "account":
    case "iphone":
      return "account";
    default:
      return state.view; // home, etc.
  }
}

// Keeps the desktop sidebar highlight and a <body data-view> hook in sync.
function updateChrome() {
  const section = currentSection();
  document.body.dataset.view = state.view || "";
  for (const link of document.querySelectorAll(".sidebar-link")) {
    link.classList.toggle("is-active", link.dataset.section === section);
  }
}

function pathFor(route) {
  if (!route) return "/";
  switch (route.view) {
    case "login":
      return "/login";
    case "signup":
      return "/signup";
    case "forgot":
      return "/forgot";
    case "about":
      return "/about";
    case "account":
      return "/account";
    case "iphone":
      return "/iphone";
    case "review":
      return "/review";
    case "list":
      return `/${route.kind}`;
    case "detail":
      return `/${route.kind}/${route.id}`;
    case "create":
      // New action gets the short /new; new project keeps /projects/new.
      return route.kind === "projects" ? "/projects/new" : "/new";
    case "edit":
      return `/${route.kind}/${route.id}/edit`;
    default:
      return "/"; // landing (logged out) or home (logged in)
  }
}

function parsePath(pathname) {
  const parts = String(pathname || "/")
    .split("/")
    .filter(Boolean);
  if (parts.length === 0) return { view: "home" };
  if (parts[0] === "login") return { view: "login" };
  if (parts[0] === "signup") return { view: "signup" };
  if (parts[0] === "forgot") return { view: "forgot" };
  if (parts[0] === "account") return { view: "account" };
  if (parts[0] === "iphone") return { view: "iphone" };
  if (parts[0] === "about") return { view: "about" };
  if (parts[0] === "review") return { view: "review" };
  if (parts[0] === "new") return { view: "create", kind: "actions" }; // clean alias for /actions/new
  const kind = parts[0];
  if (!KIND_LABEL[kind]) return { view: "home" };
  if (parts.length === 1) return { view: "list", kind };
  if (parts[1] === "new") return { view: "create", kind };
  const id = parts[1];
  if (parts[2] === "edit") return { view: "edit", kind, id };
  return { view: "detail", kind, id };
}

// A protected screen a signed-out user tried to reach (e.g. /account from an
// email). Captured at the redirect to sign-in, then resumed right after login.
let pendingRoute = null;

// Applies auth gating: signed-out users can only reach public screens; signed-in
// users are bounced off the public screens to their home.
function effectiveRoute(route) {
  if (ALWAYS_VIEWS.has(route.view)) return route; // info pages: viewable by anyone
  if (!isAuthed() && !PUBLIC_VIEWS.has(route.view)) {
    // The bare home is the public landing page; any other protected screen sends
    // you to sign in first, then resumes there (see handleLoginSubmit).
    if (route.view === "home") return { view: "landing", _redirect: true };
    pendingRoute = route;
    return { view: "login", _redirect: true };
  }
  if (isAuthed() && PUBLIC_VIEWS.has(route.view)) return { view: "home", _redirect: true };
  return route;
}

// The last path we rendered, used to ignore duplicate popstate events.
let renderedPath = null;

function renderRoute(rawRoute) {
  const route = effectiveRoute(rawRoute);
  if (route._redirect) {
    const depth = history.state && typeof history.state.depth === "number" ? history.state.depth : 0;
    history.replaceState({ depth }, "", pathFor(route));
  }
  switch (route.view) {
    case "landing":
      // The signed-out home is the same consolidated page as the info/about page.
      openAbout();
      break;
    case "login":
      showLogin();
      break;
    case "signup":
      showSignup();
      break;
    case "forgot":
      showForgot();
      break;
    case "about":
      openAbout();
      break;
    case "account":
      openAccount();
      break;
    case "iphone":
      openIphone();
      break;
    case "review":
      openReview();
      break;
    case "list":
      openList(route.kind);
      break;
    case "detail":
      openDetail(route.kind, route.id);
      break;
    case "create":
      openCreate(route.kind, route.origin || { view: "home" });
      break;
    case "edit":
      openEdit(route.kind, route.id, route.origin);
      break;
    default:
      goHome();
  }
  renderedPath = location.pathname;
}

function renderCurrent() {
  renderRoute(parsePath(location.pathname));
}

// Navigate to a screen and record it in browser history (so Back/Forward work).
// Pass { replace: true } to swap the current entry instead of adding one.
function navigate(route, { replace = false } = {}) {
  const url = pathFor(route);
  const depth = history.state && typeof history.state.depth === "number" ? history.state.depth : 0;
  if (replace) {
    history.replaceState({ depth }, "", url);
  } else {
    history.pushState({ depth: depth + 1 }, "", url);
  }
  renderRoute(route);
}

// In-app Back affordance: pop history when there is app history to step back
// through, otherwise fall back to a parent screen (e.g. after a deep link).
function goBack(fallback) {
  const depth = history.state && typeof history.state.depth === "number" ? history.state.depth : 0;
  if (depth > 0) history.back();
  else navigate(fallback || { view: "home" }, { replace: true });
}

function handleLocationChange() {
  if (location.pathname === renderedPath) return; // already showing this screen
  renderCurrent();
}

// ---------- overlays / feedback ----------
function showLoading() {
  $("#loading-overlay").hidden = false;
}
function hideLoading() {
  $("#loading-overlay").hidden = true;
}

let toastTimer = null;
function showToast(message) {
  const el = $("#toast");
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.hidden = true;
  }, 3200);
}

let confirmResolver = null;
function showConfirm(message) {
  $("#confirm-text").textContent = message;
  $("#confirm-overlay").hidden = false;
  return new Promise((resolve) => {
    confirmResolver = resolve;
  });
}
function resolveConfirm(value) {
  $("#confirm-overlay").hidden = true;
  if (confirmResolver) {
    confirmResolver(value);
    confirmResolver = null;
  }
}

// ---------- theme (auto / light / dark) ----------
// The preference is stored per-device in localStorage. We set `data-theme` on
// <html> to the raw choice and let CSS resolve "auto" via prefers-color-scheme
// (see theme.css). This keeps theming correct on the first paint with no flash
// and no dependence on matchMedia timing, which is unreliable at <head> time on
// some browsers (notably iOS Safari) - the original cause of "auto" loading light.
const THEME_KEY = "carebeary-theme";

function getThemePref() {
  try {
    return localStorage.getItem(THEME_KEY) || "auto";
  } catch {
    return "auto";
  }
}

// Whether the given preference currently renders dark (for the browser-chrome
// color only; the page theme itself is resolved by CSS).
function isDarkAppearance(pref) {
  if (pref === "dark") return true;
  if (pref === "light") return false;
  return !!(window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
}

// Apply the preference: set the attribute CSS keys off, then sync the browser
// chrome color. CSS does the light/dark resolution for "auto".
function applyTheme(pref) {
  document.documentElement.setAttribute("data-theme", pref);
  const meta = document.getElementById("meta-theme-color");
  if (meta) meta.setAttribute("content", isDarkAppearance(pref) ? "#0c1c1b" : "#fff8e8");
}

function setThemePref(pref) {
  try {
    localStorage.setItem(THEME_KEY, pref);
  } catch {
    /* ignore: the theme just won't persist across sessions */
  }
  log.info(`theme: set to ${pref}`);
  applyTheme(pref);
}

// ---------- data ----------
async function refreshData() {
  state.data = await api.getGtd();
  log.info(`data refreshed: ${state.data.projects.length} projects, ${state.data.actions.length} actions`);
}

function categoriesFromData() {
  const set = new Set();
  for (const kind of ["projects", "actions"]) {
    for (const item of state.data[kind]) {
      if (item.category) set.add(item.category);
    }
  }
  return [...set].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
}

// ---------- list view ----------
let sortables = [];

function destroySortables() {
  for (const s of sortables) s.destroy();
  sortables = [];
}

function makeSortable(listEl) {
  return window.Sortable.create(listEl, {
    handle: ".nib",
    animation: 150,
    ghostClass: "sortable-ghost",
    chosenClass: "sortable-chosen",
    onEnd: handleReorder,
  });
}

function buildItem(item) {
  const li = document.createElement("li");
  li.className = "item";
  li.dataset.id = item.id;
  li.innerHTML =
    '<span class="nib" aria-label="Drag to reorder"><svg aria-hidden="true"><use href="#icon-nib"/></svg></span>' +
    '<div class="item-main" role="button" tabindex="0" aria-label="View details">' +
    '<div class="item-body"><div class="item-title"></div><div class="item-tags"></div></div>' +
    "</div>" +
    '<button class="item-del" type="button" aria-label="Delete"><svg aria-hidden="true"><use href="#icon-trash"/></svg></button>';
  li.querySelector(".item-title").textContent = item.title;

  const tags = li.querySelector(".item-tags");
  if (item.category) {
    const color = categoryColor(item.category);
    // Thick color bar on the left (drawn as an inset shadow; see .item CSS).
    li.style.setProperty("--cat-bar", color);
    const cat = document.createElement("span");
    cat.className = "item-cat";
    cat.textContent = item.category;
    styleCatChip(cat, color);
    tags.appendChild(cat);
  }
  if (item.description) {
    const note = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    note.setAttribute("class", "item-note");
    note.setAttribute("aria-label", "Has a description");
    note.innerHTML = '<use href="#icon-note"/>';
    tags.appendChild(note);
  }
  return li;
}

function renderList() {
  const kind = state.listKind;
  $("#list-title").textContent = KIND_LABEL[kind];
  const listEl = $("#list-items");
  const somedayWrap = $("#list-someday");
  const somedayEl = $("#list-someday-items");
  listEl.innerHTML = "";
  somedayEl.innerHTML = "";

  // Optional category filter: show only items in the chosen category.
  const filter = state.categoryFilter[kind] || null;
  let items = state.data[kind] || [];
  if (filter) items = items.filter((it) => it.category === filter);

  // Projects can be parked as "someday / maybe" and are shown in their own
  // section below the active ones. Actions don't use the someday flag.
  const isProjects = kind === "projects";
  const primary = isProjects ? items.filter((it) => !it.someday) : items;
  const someday = isProjects ? items.filter((it) => it.someday) : [];

  for (const item of primary) listEl.appendChild(buildItem(item));
  for (const item of someday) somedayEl.appendChild(buildItem(item));

  somedayWrap.hidden = someday.length === 0;
  const emptyEl = $("#list-empty");
  emptyEl.hidden = items.length > 0;
  if (filter) {
    emptyEl.textContent = `No ${KIND_LABEL[kind].toLowerCase()} in “${filter}”.`;
  } else {
    emptyEl.innerHTML = "Nothing here yet. Tap <strong>+</strong> to add your first item.";
  }

  // Drag-reorder only makes sense over the full list, so disable it while filtered.
  const dragOff = !!filter;
  listEl.classList.toggle("no-drag", dragOff);
  somedayEl.classList.toggle("no-drag", dragOff);

  destroySortables();
  if (window.Sortable && !dragOff) {
    sortables.push(makeSortable(listEl));
    if (someday.length) sortables.push(makeSortable(somedayEl));
  }

  $("#list-filter").classList.toggle("is-active", !!filter);
}

function categoriesForKind(kind) {
  const set = new Set();
  for (const it of state.data[kind] || []) if (it.category) set.add(it.category);
  return [...set].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
}

// The inline category filter menu under the funnel button.
function buildFilterMenu() {
  const menu = $("#list-filter-menu");
  const kind = state.listKind;
  const active = state.categoryFilter[kind] || "";
  menu.innerHTML = "";

  const addOpt = (label, value, color) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "filter-opt" + (value === active ? " is-active" : "");
    btn.dataset.cat = value;
    btn.setAttribute("role", "menuitem");
    if (color) {
      const dot = document.createElement("span");
      dot.className = "filter-dot";
      dot.style.background = color;
      btn.appendChild(dot);
    }
    const txt = document.createElement("span");
    txt.textContent = label;
    btn.appendChild(txt);
    menu.appendChild(btn);
  };

  addOpt("All", "");
  for (const cat of categoriesForKind(kind)) addOpt(cat, cat, categoryColor(cat));
}

function openFilterMenu() {
  buildFilterMenu();
  $("#list-filter-menu").hidden = false;
  $("#list-filter").setAttribute("aria-expanded", "true");
}
function closeFilterMenu() {
  $("#list-filter-menu").hidden = true;
  $("#list-filter").setAttribute("aria-expanded", "false");
}
function toggleFilterMenu() {
  if ($("#list-filter-menu").hidden) openFilterMenu();
  else closeFilterMenu();
}

async function handleReorder() {
  const kind = state.listKind;
  // Send the full order: active items first, then someday ones, so the server's
  // single ordered array stays consistent with the two on-screen sections.
  const ids = [
    ...$("#list-items").querySelectorAll("li[data-id]"),
    ...$("#list-someday-items").querySelectorAll("li[data-id]"),
  ].map((li) => li.dataset.id);
  log.info(`reordering ${kind}: ${ids.length} items`);
  // Reorder local state to match the DOM so re-renders stay consistent.
  const byId = new Map(state.data[kind].map((it) => [it.id, it]));
  state.data[kind] = ids.map((id) => byId.get(id)).filter(Boolean);
  try {
    await api.reorder(kind, ids);
  } catch (err) {
    if (err.message !== "unauthorized") {
      log.error("reorder failed; reverting", err);
      showToast("Could not save new order.");
      await refreshData();
      renderList();
    }
  }
}

function openList(kind) {
  state.listKind = kind;
  closeFilterMenu();
  renderList();
  showView("list");
}

// ---------- list item context menu (right-click) ----------
// A small floating menu (Open / Delete) shown when right-clicking a row in the
// actions/projects list. Open mirrors clicking the row; Delete mirrors the trash.
let itemMenuTarget = null;

function openItemMenu(x, y, kind, id) {
  itemMenuTarget = { kind, id };
  const menu = $("#item-menu");
  // Show first so it has dimensions, then clamp the position inside the viewport.
  menu.hidden = false;
  const rect = menu.getBoundingClientRect();
  const left = Math.max(8, Math.min(x, window.innerWidth - rect.width - 8));
  const top = Math.max(8, Math.min(y, window.innerHeight - rect.height - 8));
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
}

function closeItemMenu() {
  const menu = $("#item-menu");
  if (!menu || menu.hidden) return;
  menu.hidden = true;
  itemMenuTarget = null;
}

// ---------- detail view ----------
function openDetail(kind, id) {
  const item = findItem(kind, id);
  if (!item) {
    log.warn(`openDetail: ${kind} ${id} not found; returning to list`);
    return navigate({ view: "list", kind }, { replace: true });
  }
  state.detailKind = kind;
  state.detailId = id;
  renderDetail(item);
  showView("detail");
}

function renderDetail(item) {
  $("#detail-kind").textContent = KIND_SINGULAR[state.detailKind];
  $("#detail-title").textContent = item.title;

  const cat = $("#detail-cat");
  if (item.category) {
    cat.textContent = item.category;
    styleCatChip(cat, categoryColor(item.category));
    cat.hidden = false;
  } else {
    cat.hidden = true;
  }

  // Only show the Notes block when there's something to read.
  const desc = $("#detail-description");
  if (item.description) {
    // Notes are authored as Markdown; render to safe HTML for viewing.
    desc.innerHTML = renderMarkdown(item.description);
    desc.classList.remove("is-empty");
    $("#detail-note-block").hidden = false;
  } else {
    desc.innerHTML = "";
    $("#detail-note-block").hidden = true;
  }

  const dates = $("#detail-dates");
  dates.innerHTML = "";
  const addDate = (label, value) => {
    const dt = document.createElement("dt");
    dt.textContent = label;
    const dd = document.createElement("dd");
    dd.textContent = formatDateTime(value);
    dates.append(dt, dd);
  };
  addDate("Created", item.created);
  if (item.modified && item.modified !== item.created) addDate("Modified", item.modified);
}

async function handleDelete(kind, id, after) {
  const item = findItem(kind, id);
  const label = item ? `"${item.title}"` : "this item";
  const ok = await showConfirm(`Delete ${label}?`);
  if (!ok) {
    log.debug(`delete cancelled for ${kind} ${id}`);
    return;
  }
  log.info(`deleting ${kind} ${id}`);
  showLoading();
  try {
    await api.deleteItem(kind, id);
    state.data[kind] = state.data[kind].filter((it) => it.id !== id);
    log.info(`deleted ${kind} ${id}`);
    hideLoading();
    navigate(after || { view: "list", kind }, { replace: true });
  } catch (err) {
    hideLoading();
    if (err.message !== "unauthorized") {
      log.error(`delete failed for ${kind} ${id}`, err);
      showToast(err.message);
    }
  }
}

// ---------- review view ----------
// Walk through every project one at a time, marking each "looks good" (reviewed),
// or editing / deleting / deferring it. The queue of ids is captured per session
// so the list doesn't reshuffle under you while you work through it.
function orderedProjectIds() {
  const projects = state.data.projects || [];
  const primary = projects.filter((p) => !p.someday);
  const someday = projects.filter((p) => p.someday);
  return [...primary, ...someday].map((p) => p.id);
}

function currentReviewId() {
  const q = state.reviewQueue || [];
  return state.reviewIndex < q.length ? q[state.reviewIndex] : null;
}

// Entry point from the sidebar: always start a fresh pass.
function startReview() {
  state.reviewQueue = null;
  navigate({ view: "review" });
}

function restartReview() {
  state.reviewQueue = orderedProjectIds();
  state.reviewIndex = 0;
  renderReview();
}

function openReview() {
  // A fresh session when arriving anew; otherwise resume (e.g. returning from an edit).
  if (!Array.isArray(state.reviewQueue)) {
    state.reviewQueue = orderedProjectIds();
    state.reviewIndex = 0;
  }
  renderReview();
  renderReviewActions();
  showView("review");
}

function renderReview() {
  const q = state.reviewQueue || [];
  // Skip ids deleted or re-typed out of projects since the pass began.
  while (state.reviewIndex < q.length && !findItem("projects", q[state.reviewIndex])) {
    state.reviewIndex += 1;
  }
  const total = q.length;
  const item = state.reviewIndex < total ? findItem("projects", q[state.reviewIndex]) : null;

  const card = $("#review-card");
  const progress = $("#review-progress");

  if (!item) {
    card.hidden = true;
    progress.hidden = true;
    renderReviewDone(total);
    return;
  }

  $("#review-done").hidden = true;
  card.hidden = false;
  progress.hidden = false;

  $("#review-progress-text").textContent = `Project ${state.reviewIndex + 1} of ${total}`;
  const pct = total ? Math.round((state.reviewIndex / total) * 100) : 0;
  $("#review-progress-fill").style.width = `${pct}%`;

  $("#review-project-title").textContent = item.title;
  const cat = $("#review-cat");
  if (item.category) {
    cat.textContent = item.category;
    styleCatChip(cat, categoryColor(item.category));
    cat.hidden = false;
  } else {
    cat.hidden = true;
  }

  const desc = $("#review-description");
  if (item.description) {
    desc.innerHTML = renderMarkdown(item.description);
    desc.classList.remove("is-empty");
    $("#review-note-block").hidden = false;
  } else {
    desc.innerHTML = "";
    $("#review-note-block").hidden = true;
  }

  const meta = $("#review-meta");
  meta.innerHTML = "";
  const addMeta = (label, value) => {
    const dt = document.createElement("dt");
    dt.textContent = label;
    const dd = document.createElement("dd");
    dd.textContent = value;
    meta.append(dt, dd);
  };
  addMeta("Created", formatDateTime(item.created));
  if (item.modified && item.modified !== item.created) addMeta("Modified", formatDateTime(item.modified));
  addMeta("Last reviewed", item.reviewed ? formatDateTime(item.reviewed) : "Not yet");

  $("#review-someday").checked = !!item.someday;
  $("#review-prev").disabled = state.reviewIndex === 0;
}

function renderReviewDone(total) {
  $("#review-done").hidden = false;
  const restart = $("#review-restart");
  if (total === 0) {
    $("#review-done-title").textContent = "Nothing to review";
    $("#review-done-text").textContent =
      "You have no projects yet. Capture an outcome you've committed to and it'll show up here.";
    restart.hidden = true;
  } else {
    $("#review-done-title").textContent = "Review complete";
    $("#review-done-text").textContent = `You've been through all ${total} project${total === 1 ? "" : "s"} — mind like water.`;
    restart.hidden = false;
  }
}

function reviewAdvance() {
  state.reviewIndex += 1;
  renderReview();
}

function reviewPrev() {
  if (state.reviewIndex > 0) {
    state.reviewIndex -= 1;
    renderReview();
  }
}

async function reviewMarkOk() {
  const id = currentReviewId();
  if (!id) return;
  const item = findItem("projects", id);
  log.info(`review: marking project ${id} reviewed`);
  try {
    await api.markReviewed("projects", id, true);
    if (item) item.reviewed = new Date().toISOString();
  } catch (err) {
    if (err.message !== "unauthorized") {
      log.error(`review: mark-ok failed for ${id}`, err);
      showToast("Could not save the review.");
    }
  }
  reviewAdvance();
}

async function reviewDelete() {
  const id = currentReviewId();
  if (!id) return;
  const item = findItem("projects", id);
  const ok = await showConfirm(`Delete "${item ? item.title : "this project"}"?`);
  if (!ok) return;
  log.info(`review: deleting project ${id}`);
  showLoading();
  try {
    await api.deleteItem("projects", id);
    state.data.projects = state.data.projects.filter((it) => it.id !== id);
    state.reviewQueue = (state.reviewQueue || []).filter((qid) => qid !== id);
    hideLoading();
    // The index now points at the next item (the deleted id left the queue).
    renderReview();
  } catch (err) {
    hideLoading();
    if (err.message !== "unauthorized") {
      log.error(`review: delete failed for ${id}`, err);
      showToast(err.message);
    }
  }
}

async function reviewToggleSomeday(checked) {
  const id = currentReviewId();
  const item = findItem("projects", id);
  if (!item) return;
  log.info(`review: setting someday=${checked} on project ${id}`);
  try {
    await api.updateItem("projects", id, {
      title: item.title,
      category: item.category,
      description: item.description,
      someday: checked,
    });
    item.someday = checked;
    item.modified = new Date().toISOString();
  } catch (err) {
    $("#review-someday").checked = !!item.someday; // revert on failure
    if (err.message !== "unauthorized") {
      log.error(`review: someday toggle failed for ${id}`, err);
      showToast("Could not update the project.");
    }
  }
}

function reviewEdit() {
  const id = currentReviewId();
  if (!id) return;
  navigate({ view: "edit", kind: "projects", id, origin: { view: "review" } });
}

// ---- inline Next Actions pane (desktop split) ----
// The right side of the desktop Review shows the user's next actions, editable in
// place: rename (the title input), add (the form), delete (the trash), reorder
// (drag the nib). Mutations update local state optimistically and persist via the
// API. The pane is hidden on mobile (CSS), where Review stays a single card.
let reviewActionsSortable = null;

function buildReviewActionRow(item) {
  const li = document.createElement("li");
  li.className = "item ra-item";
  li.dataset.id = item.id;
  li.innerHTML =
    '<span class="nib" aria-label="Drag to reorder"><svg aria-hidden="true"><use href="#icon-nib"/></svg></span>' +
    '<input class="ra-title" type="text" aria-label="Action title" />' +
    '<button class="item-del" type="button" aria-label="Delete"><svg aria-hidden="true"><use href="#icon-trash"/></svg></button>';
  const input = li.querySelector(".ra-title");
  input.value = item.title;
  input.dataset.prev = item.title;
  return li;
}

function renderReviewActions() {
  const listEl = $("#review-actions-list");
  if (!listEl) return;
  const actions = state.data.actions || [];
  listEl.innerHTML = "";
  for (const item of actions) listEl.appendChild(buildReviewActionRow(item));
  $("#review-actions-count").textContent = actions.length ? `${actions.length} item${actions.length === 1 ? "" : "s"}` : "";
  $("#review-actions-empty").hidden = actions.length > 0;

  if (reviewActionsSortable) {
    reviewActionsSortable.destroy();
    reviewActionsSortable = null;
  }
  if (window.Sortable && actions.length) {
    reviewActionsSortable = window.Sortable.create(listEl, {
      handle: ".nib",
      animation: 150,
      ghostClass: "sortable-ghost",
      chosenClass: "sortable-chosen",
      onEnd: handleReviewActionsReorder,
    });
  }
}

async function reviewAddAction(event) {
  event.preventDefault();
  const input = $("#review-add-input");
  const title = input.value.replace(/[\r\n]+/g, " ").trim();
  if (!title) return;
  log.info(`review: adding action "${title}"`);
  input.disabled = true;
  try {
    const created = await api.addItem("actions", { title, category: null, description: null });
    if (created && created.id) state.data.actions.push(created);
    else await refreshData();
    input.value = "";
    renderReviewActions();
  } catch (err) {
    if (err.message !== "unauthorized") {
      log.error("review: add action failed", err);
      showToast(err.message || "Could not add that action.");
    }
  } finally {
    input.disabled = false;
    input.focus();
  }
}

async function reviewRenameAction(id, input) {
  const item = findItem("actions", id);
  if (!item) return;
  const title = input.value.replace(/[\r\n]+/g, " ").trim();
  if (!title || title === item.title) {
    // Empty isn't allowed; an unchanged title needs no save. Either way, resync.
    input.value = item.title;
    input.dataset.prev = item.title;
    return;
  }
  input.value = title;
  input.dataset.prev = title;
  log.info(`review: renaming action ${id}`);
  try {
    await api.updateItem("actions", id, { title, category: item.category, description: item.description });
    item.title = title;
    item.modified = new Date().toISOString();
  } catch (err) {
    if (err.message !== "unauthorized") {
      log.error(`review: rename failed for ${id}`, err);
      showToast("Could not save that change.");
      input.value = item.title; // revert
      input.dataset.prev = item.title;
    }
  }
}

async function reviewDeleteAction(id) {
  const item = findItem("actions", id);
  const ok = await showConfirm(`Delete "${item ? item.title : "this action"}"?`);
  if (!ok) return;
  log.info(`review: deleting action ${id}`);
  const prev = state.data.actions;
  state.data.actions = prev.filter((it) => it.id !== id); // optimistic
  renderReviewActions();
  try {
    await api.deleteItem("actions", id);
  } catch (err) {
    if (err.message !== "unauthorized") {
      log.error(`review: delete action failed for ${id}`, err);
      showToast(err.message || "Could not delete that action.");
      state.data.actions = prev; // revert
      renderReviewActions();
    }
  }
}

async function handleReviewActionsReorder() {
  const ids = [...$("#review-actions-list").querySelectorAll("li[data-id]")].map((li) => li.dataset.id);
  log.info(`review: reordering ${ids.length} actions`);
  const byId = new Map(state.data.actions.map((it) => [it.id, it]));
  state.data.actions = ids.map((id) => byId.get(id)).filter(Boolean);
  try {
    await api.reorder("actions", ids);
  } catch (err) {
    if (err.message !== "unauthorized") {
      log.error("review: action reorder failed; reverting", err);
      showToast("Could not save new order.");
      await refreshData();
      renderReviewActions();
    }
  }
}

// ---------- create view ----------
function setCreateKind(kind) {
  state.createKind = kind;
  for (const seg of document.querySelectorAll(".segment")) {
    seg.classList.toggle("is-active", seg.dataset.type === kind);
  }
  // "Someday / maybe" only applies to projects.
  $("#create-someday-row").hidden = kind !== "projects";
  // Type-specific prompt for the (single-line) Name field.
  $("#create-title").placeholder = kind === "projects" ? "Desired outcome?" : "Physical action?";
}

function getCategoryValue() {
  return $("#create-category").dataset.value || "";
}

// Set the custom category dropdown's selection: trigger label/dot, the new-category
// input, and the color swatch all follow from the chosen value.
function setCategorySelection(value) {
  const btn = $("#create-category");
  btn.dataset.value = value;
  btn.classList.toggle("is-empty", value === "");
  const label = $("#cat-select-label");
  const dot = $("#cat-select-dot");
  if (value === "") {
    label.textContent = "None";
    dot.hidden = true;
  } else if (value === "__new__") {
    // A pending new category created via the dialog: its name lives in the hidden
    // #create-new-category holder and its color is on the swatch.
    label.textContent = $("#create-new-category").value.trim() || "New category";
    dot.style.background = getCatColor();
    dot.hidden = false;
  } else {
    label.textContent = value;
    dot.style.background = categoryColor(value);
    dot.hidden = false;
  }
  syncCategoryColor();
}

// Options: None, each existing category (with its color dot), then "+ Add new".
function buildCategoryMenu() {
  const menu = $("#cat-select-menu");
  const active = getCategoryValue();
  menu.innerHTML = "";
  const addOpt = (lbl, value, color) => {
    const opt = document.createElement("button");
    opt.type = "button";
    opt.className = "filter-opt" + (value === active ? " is-active" : "");
    opt.dataset.value = value;
    opt.setAttribute("role", "menuitem");
    if (color) {
      const d = document.createElement("span");
      d.className = "filter-dot";
      d.style.background = color;
      opt.appendChild(d);
    }
    const t = document.createElement("span");
    t.textContent = lbl;
    opt.appendChild(t);
    menu.appendChild(opt);
  };
  addOpt("None", "");
  for (const cat of categoriesFromData()) addOpt(cat, cat, categoryColor(cat));
  addOpt("+ Add new category…", "__new__");
}

function openCategoryMenu() {
  buildCategoryMenu();
  $("#cat-select-menu").hidden = false;
  $("#create-category").setAttribute("aria-expanded", "true");
}
function closeCategoryMenu() {
  $("#cat-select-menu").hidden = true;
  $("#create-category").setAttribute("aria-expanded", "false");
}
function toggleCategoryMenu() {
  if ($("#cat-select-menu").hidden) openCategoryMenu();
  else closeCategoryMenu();
}

function populateCategories() {
  closeCategoryMenu();
  $("#create-new-category").value = "";
  setCategorySelection("");
}

function resetCreateForm() {
  $("#create-title").value = "";
  $("#create-description").value = "";
  $("#create-someday").checked = false;
  $("#create-error").hidden = true;
  populateCategories();
}


// The chosen color is kept on the swatch button (its background + data-color).
function setCatColor(color) {
  const btn = $("#create-cat-color");
  btn.dataset.color = color;
  btn.style.background = color;
}
function getCatColor() {
  return $("#create-cat-color").dataset.color || DEFAULT_CATEGORY_COLOR;
}

function buildCatColorMenu() {
  const menu = $("#cat-color-menu");
  const active = getCatColor().toLowerCase();
  menu.innerHTML = "";
  for (const color of CATEGORY_PALETTE) {
    const sw = document.createElement("button");
    sw.type = "button";
    sw.className = "cat-swatch" + (color.toLowerCase() === active ? " is-active" : "");
    sw.style.background = color;
    sw.dataset.color = color;
    sw.setAttribute("aria-label", color);
    menu.appendChild(sw);
  }
}
function openCatColorMenu() {
  buildCatColorMenu();
  $("#cat-color-menu").hidden = false;
  $("#create-cat-color").setAttribute("aria-expanded", "true");
}
function closeCatColorMenu() {
  $("#cat-color-menu").hidden = true;
  $("#create-cat-color").setAttribute("aria-expanded", "false");
}
function toggleCatColorMenu() {
  if ($("#cat-color-menu").hidden) openCatColorMenu();
  else closeCatColorMenu();
}

// Show the swatch for the selected category (default green for a new one); hidden
// when no category is chosen.
function syncCategoryColor() {
  closeCatColorMenu();
  const v = getCategoryValue();
  if (v === "") {
    $("#cat-color-wrap").hidden = true;
    return;
  }
  $("#cat-color-wrap").hidden = false;
  // Existing category: reflect its shared color. A pending new category keeps the
  // color picked in the dialog (already set on the swatch), so don't overwrite it.
  if (v !== "__new__") setCatColor(categoryColor(v));
}

// ---- New-category dialog (name + color picker) ----
// Opened from the "+ Add new category…" option. On confirm it stashes the typed
// name in the hidden #create-new-category holder and the chosen color on the
// swatch, then selects the pending category (value "__new__") so the existing
// submit path picks both up.
let catNewColor = null;

function buildCatNewColors() {
  const grid = $("#catnew-colors");
  grid.innerHTML = "";
  const active = (catNewColor || "").toLowerCase();
  for (const color of CATEGORY_PALETTE) {
    const sw = document.createElement("button");
    sw.type = "button";
    sw.className = "cat-swatch" + (color.toLowerCase() === active ? " is-active" : "");
    sw.style.background = color;
    sw.dataset.color = color;
    sw.setAttribute("aria-label", color);
    grid.appendChild(sw);
  }
}

function openCatNewDialog() {
  $("#catnew-name").value = "";
  $("#catnew-error").hidden = true;
  // Default to a color not already used by another category, when possible.
  catNewColor = firstUnusedCategoryColor();
  buildCatNewColors();
  $("#catnew-overlay").hidden = false;
  setTimeout(() => $("#catnew-name").focus(), 40);
}

function closeCatNewDialog() {
  $("#catnew-overlay").hidden = true;
}

function confirmCatNew() {
  const name = $("#catnew-name").value.replace(/[\r\n]+/g, " ").trim();
  if (!name) {
    const err = $("#catnew-error");
    err.textContent = "Please enter a category name.";
    err.hidden = false;
    $("#catnew-name").focus();
    return;
  }
  // If the name already exists, just reuse that category (keeping its color).
  const existing = categoriesFromData().find(
    (c) => c.localeCompare(name, undefined, { sensitivity: "base" }) === 0
  );
  closeCatNewDialog();
  if (existing) {
    setCategorySelection(existing);
  } else {
    setCatColor(catNewColor || DEFAULT_CATEGORY_COLOR);
    $("#create-new-category").value = name;
    setCategorySelection("__new__");
  }
}

// Focus the title field. Done synchronously (within the triggering user gesture)
// so mobile browsers open the keyboard, with a next-frame fallback.
function focusCreateTitle() {
  const el = $("#create-title");
  if (!el) return;
  const focus = () => {
    try {
      el.focus({ preventScroll: true });
    } catch {
      el.focus();
    }
  };
  focus();
  requestAnimationFrame(() => {
    if (document.activeElement !== el) focus();
  });
}

function openCreate(kind, origin) {
  log.debug(`openCreate kind=${kind} origin=${JSON.stringify(origin)}`);
  state.createMode = "create";
  state.editId = null;
  state.createOrigin = origin;
  $("#create-segmented").hidden = false;
  setCreateKind(kind);
  resetCreateForm();
  syncCategoryColor();
  $("#create-submit").textContent = "Add";
  showView("create");
  focusCreateTitle();
}

function openEdit(kind, id, origin) {
  const item = findItem(kind, id);
  if (!item) {
    log.warn(`openEdit: ${kind} ${id} not found`);
    return navigate({ view: "list", kind }, { replace: true });
  }
  log.debug(`openEdit kind=${kind} id=${id}`);
  state.createMode = "edit";
  state.editId = id;
  state.editKind = kind;
  state.createOrigin = origin || { view: "detail", kind, id };
  // Allow re-classifying an item between Action and Project while editing.
  $("#create-segmented").hidden = false;
  resetCreateForm();
  setCreateKind(kind);
  $("#create-title").value = item.title;
  $("#create-description").value = item.description || "";
  $("#create-someday").checked = !!item.someday;
  setCategorySelection(item.category || "");
  $("#create-submit").textContent = "Save changes";
  showView("create");
  focusCreateTitle();
}

function resolveCategory() {
  const v = getCategoryValue();
  if (v === "__new__") return $("#create-new-category").value.trim() || null;
  return v || null;
}

async function handleCreateSubmit(event) {
  event.preventDefault();
  // The Name is single-line: collapse any newlines (e.g. pasted) into spaces.
  const title = $("#create-title").value.replace(/[\r\n]+/g, " ").trim();
  if (!title) {
    const err = $("#create-error");
    err.textContent = "Please enter something first.";
    err.hidden = false;
    $("#create-title").focus();
    return;
  }
  const kind = state.createKind;
  const category = resolveCategory();
  // A color only applies when there's a category; shared across that category name.
  const catColor = category ? getCatColor() : null;
  const description = $("#create-description").value.trim() || null;
  // Someday / maybe is a project-only flag; an item typed as an action is never someday.
  const someday = kind === "projects" && $("#create-someday").checked;
  const isEdit = state.createMode === "edit";
  const movedKind = isEdit && kind !== state.editKind;
  log.info(
    `${isEdit ? "editing" : "creating"} ${kind}: title="${title}" category=${category ?? "(none)"}` +
      (movedKind ? ` (re-typed from ${state.editKind})` : "")
  );

  showLoading();
  try {
    if (isEdit) {
      // Submit against the kind the item currently lives in; toKind moves it.
      await api.updateItem(state.editKind, state.editId, {
        title,
        category,
        description,
        someday,
        toKind: movedKind ? kind : undefined,
        categoryColor: catColor,
      });
    } else {
      await api.addItem(kind, { title, category, description, someday, categoryColor: catColor });
    }
    await refreshData();
    hideLoading();
    if (isEdit) {
      if (movedKind) {
        log.info(`edited ${state.editId}; moved ${state.editKind} -> ${kind}`);
        navigate({ view: "detail", kind, id: state.editId }, { replace: true });
      } else {
        log.info(`edited ${kind} ${state.editId}; returning to ${state.createOrigin.view}`);
        goBack(state.createOrigin);
      }
    } else {
      const dest = state.createOrigin.view === "list" ? { view: "list", kind } : { view: "home" };
      log.info(`created ${kind}; going to ${dest.view}`);
      navigate(dest, { replace: true });
    }
  } catch (err) {
    hideLoading();
    if (err.message !== "unauthorized") {
      log.error(`${isEdit ? "edit" : "create"} failed for ${kind}`, err);
      const el = $("#create-error");
      el.textContent = err.message;
      el.hidden = false;
    }
  }
}

// Keep the submit button above the on-screen keyboard on mobile.
function attachKeyboardAwareFooter() {
  const footer = $("#create-footer");
  const vv = window.visualViewport;
  if (!footer || !vv) return;
  const update = () => {
    const overlap = window.innerHeight - (vv.height + vv.offsetTop);
    footer.style.transform = `translateY(${-Math.max(0, overlap)}px)`;
  };
  vv.addEventListener("resize", update);
  vv.addEventListener("scroll", update);
  update();
}

// ---------- auth ----------
function showLogin(message) {
  showView("login");
  const err = $("#login-error");
  if (message) {
    err.textContent = message;
    err.hidden = false;
  } else {
    err.hidden = true;
  }
  $("#login-resend").hidden = true;
  setTimeout(() => $("#login-email").focus(), 60);
}

function showSignup() {
  showView("signup");
  $("#signup-error").hidden = true;
  $("#signup-form-block").hidden = false;
  $("#signup-done-block").hidden = true;
  setTimeout(() => $("#signup-email").focus(), 60);
}

function showForgot() {
  showView("forgot");
  $("#forgot-error").hidden = true;
  $("#forgot-form-block").hidden = false;
  $("#forgot-done-block").hidden = true;
  setTimeout(() => $("#forgot-email").focus(), 60);
}

// GTD/Carebeary explainer. Reachable signed in or out; the "create account" CTA
// only makes sense when signed out.
function openAbout() {
  // Signed in, this is the info page (no auth buttons); signed out it's the home/landing page.
  $("#about-auth").hidden = isAuthed();
  showView("about");
}

function openAccount() {
  $("#account-email").textContent = state.user ? state.user.email : "";
  $("#pref-theme").value = getThemePref();
  syncPrefCheckboxes();
  $("#pref-status").hidden = true;
  $("#pref-error").hidden = true;
  showView("account");
}

// Change-password now lives in a dialog (opened from the Settings button) rather
// than inline on the page.
function openChangePassword() {
  $("#cp-current").value = "";
  $("#cp-new").value = "";
  $("#cp-new2").value = "";
  $("#cp-error").hidden = true;
  $("#cp-overlay").hidden = false;
  setTimeout(() => $("#cp-current").focus(), 40);
}
function closeChangePassword() {
  $("#cp-overlay").hidden = true;
}

function openIphone() {
  // Clean shareable links (for a Home Screen icon / Lock Screen shortcut).
  $("#homelink-url").value = `${location.origin}/`;
  $("#quicklink-url").value = `${location.origin}/new`;
  showView("iphone");
}

async function copyLinkField(input, btn) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(input.value);
    } else {
      input.focus();
      input.select();
      document.execCommand("copy");
    }
    const prev = btn.textContent;
    btn.textContent = "Copied";
    setTimeout(() => {
      btn.textContent = prev;
    }, 1500);
  } catch {
    input.focus();
    input.select();
    showToast("Select the link and copy it.");
  }
}

// Email-summary opt-ins default to on when the server hasn't recorded a choice.
function syncPrefCheckboxes() {
  const prefs = (state.user && state.user.prefs) || {};
  $("#pref-daily").checked = prefs.dailyEmail !== false;
  const weeklyOn = prefs.weeklyEmail !== false;
  $("#pref-weekly").checked = weeklyOn;
  const daySelect = $("#pref-weekly-day");
  daySelect.value = prefs.weeklyDay || "Sun";
  daySelect.disabled = !weeklyOn; // greyed out when weekly is off
}

let prefStatusTimer = null;
async function savePreferences() {
  const dailyEmail = $("#pref-daily").checked;
  const weeklyEmail = $("#pref-weekly").checked;
  const weeklyDay = $("#pref-weekly-day").value;
  $("#pref-weekly-day").disabled = !weeklyEmail; // immediate enable/disable feedback
  $("#pref-error").hidden = true;
  log.info(`account: saving email prefs (daily=${dailyEmail}, weekly=${weeklyEmail}, weeklyDay=${weeklyDay})`);
  try {
    const res = await api.updatePreferences({ dailyEmail, weeklyEmail, weeklyDay });
    if (res && res.user) state.user = res.user;
    const status = $("#pref-status");
    status.hidden = false;
    clearTimeout(prefStatusTimer);
    prefStatusTimer = setTimeout(() => {
      status.hidden = true;
    }, 2000);
  } catch (err) {
    if (err.message !== "unauthorized") {
      log.warn(`account: saving prefs failed: ${err.message}`);
      syncPrefCheckboxes(); // revert to the last known-good state
      const el = $("#pref-error");
      el.textContent = "Could not save that change. Please try again.";
      el.hidden = false;
    }
  }
}

async function handleForgotSubmit(event) {
  event.preventDefault();
  const email = $("#forgot-email").value.trim();
  if (!email) return;
  log.info(`forgot: requesting reset link for <${email}>`);
  $("#forgot-error").hidden = true;
  showLoading();
  try {
    await api.forgot(email);
    hideLoading();
    $("#forgot-done-email").textContent = email;
    $("#forgot-form-block").hidden = true;
    $("#forgot-done-block").hidden = false;
  } catch (err) {
    hideLoading();
    log.warn(`forgot failed: ${err.message}`);
    const el = $("#forgot-error");
    el.textContent = err.message;
    el.hidden = false;
  }
}

async function handleChangePassword(event) {
  event.preventDefault();
  const current = $("#cp-current").value;
  const next = $("#cp-new").value;
  const next2 = $("#cp-new2").value;
  const errEl = $("#cp-error");
  errEl.hidden = true;
  const showErr = (msg) => {
    errEl.textContent = msg;
    errEl.hidden = false;
  };
  if (!current) return showErr("Enter your current password.");
  if (next.length < 8) return showErr("New password must be at least 8 characters.");
  if (next !== next2) return showErr("Those new passwords don't match.");

  log.info("change-password: submitting");
  showLoading();
  try {
    await api.changePassword(current, next); // server re-issues the session cookie
    hideLoading();
    closeChangePassword();
    showToast("Password updated.");
    log.info("change-password: success");
  } catch (err) {
    hideLoading();
    log.warn(`change-password failed: ${err.message}`);
    if (err.message !== "unauthorized") showErr(err.message);
  }
}

async function handleLoginSubmit(event) {
  event.preventDefault();
  const email = $("#login-email").value.trim();
  const password = $("#login-password").value;
  if (!email || !password) return;
  log.info(`login: attempting sign-in for <${email}>`);
  $("#login-resend").hidden = true;
  showLoading();
  try {
    const { user } = await api.login(email, password); // session set as an httpOnly cookie
    log.info("login: success");
    state.user = user;
    $("#login-password").value = "";
    await refreshData();
    hideLoading();
    // Resume a screen they were headed to before sign-in (e.g. /account), else home.
    const dest = pendingRoute || { view: "home" };
    pendingRoute = null;
    navigate(dest, { replace: true });
  } catch (err) {
    hideLoading();
    log.warn(`login failed: ${err.message}`);
    const el = $("#login-error");
    el.textContent = err.message;
    el.hidden = false;
    if (err.code === "unverified") {
      state.pendingEmail = (err.data && err.data.email) || email;
      $("#login-resend").hidden = false;
    }
  }
}

async function handleSignupSubmit(event) {
  event.preventDefault();
  const email = $("#signup-email").value.trim();
  const p1 = $("#signup-password").value;
  const p2 = $("#signup-password2").value;
  const showErr = (msg) => {
    const el = $("#signup-error");
    el.textContent = msg;
    el.hidden = false;
  };
  if (!email) return showErr("Please enter your email address.");
  if (p1.length < 8) return showErr("Password must be at least 8 characters.");
  if (p1 !== p2) return showErr("Those passwords don't match.");

  log.info(`signup: creating account for <${email}>`);
  $("#signup-error").hidden = true;
  showLoading();
  try {
    const res = await api.signup(email, p1);
    hideLoading();
    if (res.verified) {
      // Email confirmation disabled on the server: signed in via cookie immediately.
      log.info("signup: auto-verified; signing in");
      state.user = res.user;
      await refreshData();
      navigate({ view: "home" }, { replace: true });
    } else {
      log.info("signup: confirmation email sent");
      $("#signup-done-email").textContent = res.email || email;
      $("#signup-form-block").hidden = true;
      $("#signup-done-block").hidden = false;
    }
  } catch (err) {
    hideLoading();
    log.warn(`signup failed: ${err.message}`);
    showErr(err.message);
  }
}

async function handleResend() {
  const email = state.pendingEmail || $("#login-email").value.trim();
  if (!email) return;
  log.info(`resend: requesting a new confirmation email for <${email}>`);
  showLoading();
  try {
    await api.resend(email);
  } catch (err) {
    log.warn(`resend failed: ${err.message}`);
  }
  hideLoading();
  showToast("If that account still needs confirming, we've sent a new link.");
}

async function handleLogout() {
  log.info("logout: ending session");
  showLoading();
  try {
    await api.logout(); // clears the session cookie server-side
  } catch (err) {
    log.warn(`logout request failed (clearing locally anyway): ${err.message}`);
  }
  state.user = null;
  state.data = { projects: [], actions: [], categoryColors: {} };
  state.categoryFilter = { actions: null, projects: null };
  hideLoading();
  navigate({ view: "landing" }, { replace: true });
}

// ---------- wiring ----------
function wireEvents() {
  // Internal links (<a href="/...">) navigate within the SPA instead of doing a
  // full page reload; the URL still updates via the History API.
  document.addEventListener("click", (e) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.defaultPrevented) return;
    const a = e.target.closest("a");
    if (!a) return;
    const href = a.getAttribute("href");
    if (!href || !href.startsWith("/") || href.startsWith("//")) return; // external/protocol-relative
    if (a.target && a.target !== "_self") return;
    e.preventDefault();
    navigate(parsePath(href));
  });

  // Home + list navigation via data attributes.
  for (const el of document.querySelectorAll("[data-nav]")) {
    el.addEventListener("click", () => {
      const nav = el.dataset.nav;
      const kind = el.dataset.kind;
      if (nav === "home") navigate({ view: "home" });
      else if (nav === "list") navigate({ view: "list", kind });
      else if (nav === "create") navigate({ view: "create", kind: kind || "actions", origin: { view: "home" } });
    });
  }

  // The logo button on sub-screens jumps straight back to Home.
  for (const el of document.querySelectorAll("[data-home]")) {
    el.addEventListener("click", () => navigate({ view: "home" }));
  }

  // Auth navigation buttons (landing/login/signup switches).
  for (const el of document.querySelectorAll("[data-go]")) {
    el.addEventListener("click", () => navigate({ view: el.dataset.go }));
  }

  $("#list-create").addEventListener("click", () => {
    navigate({ view: "create", kind: state.listKind, origin: { view: "list", kind: state.listKind } });
  });

  // Category filter: funnel button toggles an inline menu of categories (+ All).
  $("#list-filter").addEventListener("click", () => toggleFilterMenu());
  $("#list-filter-menu").addEventListener("click", (e) => {
    const opt = e.target.closest(".filter-opt");
    if (!opt) return;
    state.categoryFilter[state.listKind] = opt.dataset.cat || null;
    closeFilterMenu();
    renderList();
  });
  // Close the filter menu on any click outside it.
  document.addEventListener("click", (e) => {
    if ($("#list-filter-menu").hidden) return;
    if (e.target.closest(".filter-wrap")) return;
    closeFilterMenu();
  });

  // Both the active list and the someday section share these row interactions.
  const onListClick = (e) => {
    const del = e.target.closest(".item-del");
    if (del) {
      const li = del.closest("li[data-id]");
      if (li) handleDelete(state.listKind, li.dataset.id, { view: "list", kind: state.listKind });
      return;
    }
    const main = e.target.closest(".item-main");
    if (main) {
      const li = main.closest("li[data-id]");
      if (li) navigate({ view: "detail", kind: state.listKind, id: li.dataset.id });
    }
  };
  // Keyboard activation for the tappable row body.
  const onListKeydown = (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const main = e.target.closest(".item-main");
    if (main) {
      e.preventDefault();
      const li = main.closest("li[data-id]");
      if (li) navigate({ view: "detail", kind: state.listKind, id: li.dataset.id });
    }
  };
  // Right-click a row to open a context menu (Open / Delete).
  const onListContext = (e) => {
    const li = e.target.closest("li[data-id]");
    if (!li) return;
    e.preventDefault();
    openItemMenu(e.clientX, e.clientY, state.listKind, li.dataset.id);
  };
  for (const listEl of [$("#list-items"), $("#list-someday-items")]) {
    listEl.addEventListener("click", onListClick);
    listEl.addEventListener("keydown", onListKeydown);
    listEl.addEventListener("contextmenu", onListContext);
  }

  // Context-menu actions + dismissal (outside click, another right-click, Esc, scroll).
  $("#item-menu").addEventListener("click", (e) => {
    const opt = e.target.closest(".context-menu-item");
    if (!opt || !itemMenuTarget) return;
    const { kind, id } = itemMenuTarget;
    const act = opt.dataset.act;
    closeItemMenu();
    if (act === "open") navigate({ view: "detail", kind, id });
    else if (act === "delete") handleDelete(kind, id, { view: "list", kind });
  });
  document.addEventListener("click", (e) => {
    if (!e.target.closest("#item-menu")) closeItemMenu();
  });
  document.addEventListener("contextmenu", (e) => {
    // A right-click on a row reopens/repositions via the row handler above; a
    // right-click anywhere else dismisses the menu.
    if (e.target.closest("#item-menu")) return;
    if (e.target.closest("#list-items") || e.target.closest("#list-someday-items")) return;
    closeItemMenu();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeItemMenu();
  });
  window.addEventListener("scroll", closeItemMenu, true);
  window.addEventListener("resize", closeItemMenu);

  // Detail view actions.
  $("#detail-back").addEventListener("click", () => goBack({ view: "list", kind: state.detailKind }));
  const goEdit = () => navigate({ view: "edit", kind: state.detailKind, id: state.detailId });
  $("#detail-edit").addEventListener("click", goEdit);
  $("#detail-edit-btn").addEventListener("click", goEdit);
  $("#detail-delete-btn").addEventListener("click", () => {
    handleDelete(state.detailKind, state.detailId, { view: "list", kind: state.detailKind });
  });

  for (const seg of document.querySelectorAll(".segment")) {
    seg.addEventListener("click", () => {
      setCreateKind(seg.dataset.type);
      // Keep the URL in sync when switching type on the New form (no new entry).
      if (state.createMode === "create") {
        history.replaceState(history.state, "", pathFor({ view: "create", kind: seg.dataset.type }));
        renderedPath = location.pathname;
      }
    });
  }

  // Custom category dropdown: the trigger opens the menu; options set the
  // selection, while "+ Add new category…" opens the new-category dialog.
  $("#create-category").addEventListener("click", () => toggleCategoryMenu());
  $("#cat-select-menu").addEventListener("click", (e) => {
    const opt = e.target.closest(".filter-opt");
    if (!opt) return;
    closeCategoryMenu();
    if (opt.dataset.value === "__new__") openCatNewDialog();
    else setCategorySelection(opt.dataset.value);
  });
  document.addEventListener("click", (e) => {
    if ($("#cat-select-menu").hidden) return;
    if (e.target.closest("#cat-select-wrap")) return;
    closeCategoryMenu();
  });

  // New-category dialog: name + color picker (defaults to an unused color).
  $("#catnew-add").addEventListener("click", confirmCatNew);
  $("#catnew-cancel").addEventListener("click", closeCatNewDialog);
  $("#catnew-overlay").addEventListener("click", (e) => {
    if (e.target.id === "catnew-overlay") closeCatNewDialog();
  });
  $("#catnew-name").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.isComposing) {
      e.preventDefault();
      confirmCatNew();
    }
  });
  $("#catnew-colors").addEventListener("click", (e) => {
    const sw = e.target.closest(".cat-swatch");
    if (!sw) return;
    catNewColor = sw.dataset.color;
    buildCatNewColors();
  });

  // Category color picker: swatch button opens a palette of preset colors.
  $("#create-cat-color").addEventListener("click", () => toggleCatColorMenu());
  $("#cat-color-menu").addEventListener("click", (e) => {
    const sw = e.target.closest(".cat-swatch");
    if (!sw) return;
    setCatColor(sw.dataset.color);
    // Keep the dropdown's color dot in sync for a pending new category.
    if (getCategoryValue() === "__new__") $("#cat-select-dot").style.background = sw.dataset.color;
    closeCatColorMenu();
  });
  document.addEventListener("click", (e) => {
    if ($("#cat-color-menu").hidden) return;
    if (e.target.closest("#cat-color-wrap")) return;
    closeCatColorMenu();
  });

  $("#create-back").addEventListener("click", () => goBack(state.createOrigin));
  $("#create-form").addEventListener("submit", handleCreateSubmit);
  // Name is single-line: Enter submits (same as tapping Add/Save) instead of
  // inserting a newline. (Description keeps normal multi-line behavior.)
  $("#create-title").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.isComposing) {
      e.preventDefault();
      $("#create-form").requestSubmit();
    }
  });

  // Auth forms + controls.
  $("#login-form").addEventListener("submit", handleLoginSubmit);
  $("#signup-form").addEventListener("submit", handleSignupSubmit);
  $("#forgot-form").addEventListener("submit", handleForgotSubmit);
  $("#login-resend-btn").addEventListener("click", handleResend);
  // The About header's Back (signed-in mobile) returns to the app home.
  $("#about-back-top").addEventListener("click", () => goBack({ view: "home" }));
  $("#sidebar-about").addEventListener("click", () => navigate({ view: "about" }));
  $("#home-info").addEventListener("click", () => navigate({ view: "about" }));

  // Settings screen.
  $("#home-account").addEventListener("click", () => navigate({ view: "account" }));
  $("#account-back").addEventListener("click", () => goBack({ view: "home" }));
  $("#pref-theme").addEventListener("change", (e) => setThemePref(e.target.value));
  $("#pref-daily").addEventListener("change", savePreferences);
  $("#pref-weekly").addEventListener("change", savePreferences);
  $("#pref-weekly-day").addEventListener("change", savePreferences);
  $("#account-logout").addEventListener("click", handleLogout);

  // Change-password dialog (opened from the Settings button).
  $("#account-change-password").addEventListener("click", openChangePassword);
  $("#cp-cancel").addEventListener("click", closeChangePassword);
  $("#cp-overlay").addEventListener("click", (e) => {
    if (e.target.id === "cp-overlay") closeChangePassword();
  });
  $("#change-password-form").addEventListener("submit", handleChangePassword);

  // When in "auto" and the OS scheme flips, the page restyles natively via CSS;
  // this keeps the browser-chrome color in step too.
  if (window.matchMedia) {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onScheme = () => {
      if (getThemePref() === "auto") applyTheme("auto");
    };
    if (mq.addEventListener) mq.addEventListener("change", onScheme);
    else if (mq.addListener) mq.addListener(onScheme);
  }

  // iPhone integration page (reached from Account).
  $("#account-iphone").addEventListener("click", () => navigate({ view: "iphone" }));
  $("#iphone-back").addEventListener("click", () => goBack({ view: "account" }));
  $("#homelink-copy").addEventListener("click", () => copyLinkField($("#homelink-url"), $("#homelink-copy")));
  $("#quicklink-copy").addEventListener("click", () => copyLinkField($("#quicklink-url"), $("#quicklink-copy")));

  // Review screen.
  $("#sidebar-review").addEventListener("click", startReview);
  $("#home-review").addEventListener("click", startReview);
  $("#review-back").addEventListener("click", () => goBack({ view: "home" }));
  $("#review-ok").addEventListener("click", reviewMarkOk);
  $("#review-skip").addEventListener("click", reviewAdvance);
  $("#review-prev").addEventListener("click", reviewPrev);
  $("#review-edit").addEventListener("click", reviewEdit);
  $("#review-delete").addEventListener("click", reviewDelete);
  $("#review-someday").addEventListener("change", (e) => reviewToggleSomeday(e.target.checked));
  $("#review-restart").addEventListener("click", restartReview);
  $("#review-done-projects").addEventListener("click", () => navigate({ view: "list", kind: "projects" }));

  // Review split: the inline-editable Next Actions pane (desktop).
  $("#review-add-form").addEventListener("submit", reviewAddAction);
  const reviewActionsList = $("#review-actions-list");
  reviewActionsList.addEventListener("click", (e) => {
    const del = e.target.closest(".item-del");
    if (!del) return;
    const li = del.closest("li[data-id]");
    if (li) reviewDeleteAction(li.dataset.id);
  });
  reviewActionsList.addEventListener("change", (e) => {
    const input = e.target.closest(".ra-title");
    if (!input) return;
    const li = input.closest("li[data-id]");
    if (li) reviewRenameAction(li.dataset.id, input);
  });
  reviewActionsList.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.isComposing) return;
    const input = e.target.closest(".ra-title");
    if (input) {
      e.preventDefault();
      input.blur(); // commit via the change handler
    }
  });

  // Desktop sidebar (data-nav links handled by the loop above).
  $("#sidebar-account").addEventListener("click", () => navigate({ view: "account" }));
  $("#sidebar-logout").addEventListener("click", handleLogout);

  $("#confirm-cancel").addEventListener("click", () => resolveConfirm(false));
  $("#confirm-ok").addEventListener("click", () => resolveConfirm(true));
  $("#confirm-overlay").addEventListener("click", (e) => {
    if (e.target.id === "confirm-overlay") resolveConfirm(false);
  });

  attachKeyboardAwareFooter();
}

setUnauthorizedHandler(() => {
  log.warn("unauthorized: clearing session and showing login");
  state.user = null;
  state.data = { projects: [], actions: [], categoryColors: {} };
  history.replaceState({ depth: 0 }, "", "/login");
  renderedPath = location.pathname;
  showLogin("Your session has expired. Please sign in again.");
});

async function boot() {
  log.info("Carebeary client booting");
  // Re-apply the saved theme now the document is fully parsed. The page theme is
  // already correct from the inline <head> script + CSS; this mainly resyncs the
  // browser-chrome color using matchMedia (reliable here, unlike at <head> time).
  applyTheme(getThemePref());
  // Flag installed (standalone / Add-to-Home-Screen) launches so the home screen
  // can use a static full-screen height (avoids the iOS standalone launch gap).
  if (navigator.standalone === true || (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches)) {
    document.documentElement.classList.add("standalone");
  }
  wireEvents();
  // React to browser Back/Forward.
  window.addEventListener("popstate", handleLocationChange);
  // Baseline history entry (depth 0) marks the app root for the Back affordance.
  // Translate any legacy "#/..." hash URLs (old bookmarks / Home Screen icons) to
  // the equivalent clean path so they keep working.
  let initialUrl = location.pathname + location.search;
  if (location.hash.startsWith("#/")) initialUrl = location.hash.slice(1) || "/";
  history.replaceState({ depth: 0 }, "", initialUrl);

  // Validate the session via the httpOnly cookie (sent automatically) and load
  // the user's data. /auth/me returns null when there's no valid session.
  showLoading();
  try {
    const user = await api.me();
    if (user) {
      state.user = user;
      await refreshData();
      log.info(`session valid for <${user.email}>`);
    }
  } catch (err) {
    log.error("boot: session check failed", err);
  } finally {
    hideLoading();
  }

  renderCurrent();
}

boot();
