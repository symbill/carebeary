// Lightweight client-side logger. Wraps console.* with a consistent prefix and
// a short timestamp so the browser console is easy to scan while debugging.
//
// Set `window.CAREBEARY_DEBUG = false` before app.js loads to silence debug/info
// (warnings and errors are always shown).

const PREFIX = "[carebeary]";

function time() {
  return new Date().toISOString().slice(11, 23); // HH:MM:SS.mmm
}

function enabled() {
  return window.CAREBEARY_DEBUG !== false;
}

export const log = {
  debug(...args) {
    if (enabled()) console.debug(PREFIX, time(), ...args);
  },
  info(...args) {
    if (enabled()) console.log(PREFIX, time(), ...args);
  },
  warn(...args) {
    console.warn(PREFIX, time(), ...args);
  },
  error(...args) {
    console.error(PREFIX, time(), ...args);
  },
};

export default log;
