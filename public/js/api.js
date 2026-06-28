import { log } from "./log.js";

// Base URL is configurable so a future native shell can point at a remote server.
const API_BASE = (window.CAREBEARY_API_BASE || "") + "/api";

let unauthorizedHandler = () => {};
export function setUnauthorizedHandler(fn) {
  unauthorizedHandler = fn;
}

// The session lives in an httpOnly cookie sent automatically with same-origin
// requests, so there's no token for JS to attach (or for an XSS to steal).
function redactBody(body) {
  if (!body || typeof body !== "object") return body ?? "";
  const out = { ...body };
  for (const k of ["password", "currentPassword", "newPassword"]) {
    if (k in out) out[k] = "***";
  }
  return out;
}

async function request(method, path, body) {
  const headers = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";

  const started = performance.now();
  log.debug(`API --> ${method} ${path}`, redactBody(body));

  let res;
  try {
    res = await fetch(API_BASE + path, {
      method,
      headers,
      credentials: "same-origin",
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (err) {
    log.error(`API xxx ${method} ${path} network error:`, err);
    throw new Error("Cannot reach the server. Check your connection.");
  }

  const ms = Math.round(performance.now() - started);
  log.debug(`API <-- ${method} ${path} ${res.status} (${ms}ms)`);

  if (res.status === 401) {
    log.warn(`API ${method} ${path} returned 401 (unauthorized)`);
    unauthorizedHandler();
    throw new Error("unauthorized");
  }
  if (!res.ok) {
    let message = "Something went wrong (" + res.status + ").";
    let code = null;
    let extra = null;
    try {
      const data = await res.json();
      if (data && data.error) message = data.error;
      if (data && data.code) code = data.code;
      extra = data;
    } catch {
      /* keep default */
    }
    log.error(`API ${method} ${path} failed: ${message}`);
    const err = new Error(message);
    err.status = res.status;
    err.code = code;
    err.data = extra;
    throw err;
  }
  if (res.status === 204) return null;
  const contentType = res.headers.get("content-type") || "";
  return contentType.includes("application/json") ? res.json() : res.text();
}

export const api = {
  // ----- auth -----
  signup: (email, password) => request("POST", "/auth/signup", { email, password }),
  login: (email, password) => request("POST", "/auth/login", { email, password }),
  resend: (email) => request("POST", "/auth/resend", { email }),
  forgot: (email) => request("POST", "/auth/forgot", { email }),
  changePassword: (currentPassword, newPassword) =>
    request("POST", "/auth/change-password", { currentPassword, newPassword }),
  updatePreferences: ({ dailyEmail, weeklyEmail, weeklyDay, nudgeEmail }) =>
    request("PUT", "/auth/preferences", {
      ...(typeof dailyEmail === "boolean" ? { dailyEmail } : {}),
      ...(typeof weeklyEmail === "boolean" ? { weeklyEmail } : {}),
      ...(weeklyDay ? { weeklyDay } : {}),
      ...(typeof nudgeEmail === "boolean" ? { nudgeEmail } : {}),
    }),
  // The user's IANA timezone (e.g. "America/New_York"), used to time emails.
  updateTimezone: (timezone) => request("PUT", "/auth/timezone", { timezone }),
  // Sends one nudge email to the current user right now (preview/test from the form).
  sendTestNudge: ({ title, category, description, kind, id }) =>
    request("POST", "/email/test-nudge", {
      title,
      kind,
      ...(category ? { category } : {}),
      ...(description ? { description } : {}),
      ...(id ? { id } : {}),
    }),
  // The default category filter for the lists: { mode: "all"|"include"|"exclude", categories: [...] }.
  updateFilterDefaults: ({ mode, categories }) =>
    request("PUT", "/auth/filter-defaults", { mode, categories: categories || [] }),
  logout: () => request("POST", "/auth/logout"),
  // Validates the stored session token; returns the user or null.
  async me() {
    try {
      const res = await fetch(API_BASE + "/auth/me", { credentials: "same-origin" });
      if (!res.ok) return null;
      const data = await res.json();
      return data.user || null;
    } catch (err) {
      log.error("API GET /auth/me network error:", err);
      throw new Error("Cannot reach the server. Check your connection.");
    }
  },

  // ----- data -----
  getGtd: () => request("GET", "/gtd"),
  addItem: (kind, { title, category, description, someday, categoryColor, nudges }) =>
    request("POST", "/" + kind, {
      title,
      category,
      description,
      someday,
      ...(categoryColor ? { categoryColor } : {}),
      ...(nudges !== undefined ? { nudges } : {}),
    }),
  updateItem: (kind, id, { title, category, description, toKind, someday, categoryColor, nudges }) =>
    request("PUT", "/" + kind + "/" + encodeURIComponent(id), {
      title,
      category,
      description,
      ...(someday !== undefined ? { someday } : {}),
      ...(toKind ? { toKind } : {}),
      ...(categoryColor ? { categoryColor } : {}),
      ...(nudges !== undefined ? { nudges } : {}),
    }),
  deleteItem: (kind, id) => request("DELETE", "/" + kind + "/" + encodeURIComponent(id)),
  reorder: (kind, ids) => request("PUT", "/" + kind + "/order", { ids }),
  // ----- categories (central per-user dictionary) -----
  createCategory: (name, color) => request("POST", "/categories", { name, ...(color ? { color } : {}) }),
  // patch is { newName } to rename and/or { color } to recolor.
  updateCategory: (name, patch) => request("PUT", "/categories", { name, ...patch }),
  deleteCategory: (name) => request("DELETE", "/categories", { name }),
  // Bulk-import a batch of items (appended to existing data).
  importItems: (items) => request("POST", "/import", { items }),
  // ----- nudge management (token-authorized links from nudge emails; no login) -----
  getNudgeInfo: (token) => request("GET", "/nudge/" + encodeURIComponent(token)),
  stopNudge: (token) => request("POST", "/nudge/" + encodeURIComponent(token) + "/stop"),
  deleteNudgeItem: (token) => request("POST", "/nudge/" + encodeURIComponent(token) + "/delete"),
  // Mark an item reviewed (or clear it) during a Review pass.
  markReviewed: (kind, id, reviewed = true) =>
    request("POST", "/" + kind + "/" + encodeURIComponent(id) + "/review", { reviewed }),
};
