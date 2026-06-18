// Push external links out to the system browser when launched from the
// iOS home screen.
//
// When Carebeary runs in standalone mode (added to the home screen from
// Safari), iOS keeps in-scope navigation inside the chrome-less app frame.
// External links already leave that frame, but iOS decides between the full
// Safari app and an in-app Safari sheet depending on its version. The
// non-standard `_system` target nudges older iOS toward the real Safari app;
// where it's ignored we fall back to `_blank` (the in-app sheet, which still
// offers an "Open in Safari" action). No-op on every non-standalone browser.
(function () {
  if (window.navigator.standalone !== true) return;

  document.addEventListener("click", function (e) {
    const a = e.target.closest && e.target.closest("a[href]");
    if (!a) return;

    let url;
    try {
      url = new URL(a.href, location.href);
    } catch (_) {
      return;
    }

    // Only intervene for off-origin links; let the app handle its own routes.
    if (url.origin === location.origin) return;
    if (url.protocol !== "http:" && url.protocol !== "https:") return;

    e.preventDefault();
    window.open(a.href, "_system") || window.open(a.href, "_blank");
  });
})();
