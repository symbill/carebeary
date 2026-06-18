// Carebeary background watermark.
//
// Draws a sparse field of large Bauhaus bears (the #21 logo rebuilt from
// geometric pieces) across the viewport, each *slightly decomposed* — its
// component pieces eased outward from the centre (the "radial drift" algorithm).
// Generated fresh at runtime (and on resize), so the arrangement is gently
// randomized on every visit. The warm palette reads subtly on both themes; the
// layer is fixed behind the app content and ignores pointer events.
(function () {
  const O = "#e8651e", LO = "#f4922e", M = "#c2186a", G = "#f4b400", T = "#1f8a8a", CR = "#f6e9c9", K = "#181818";

  // The bear as discrete pieces (centred at origin), each with its centroid.
  const PIECES = [
    { svg: `<circle cx="-58" cy="-92" r="28" fill="${O}"/>`, cx: -58, cy: -92 },
    { svg: `<circle cx="58" cy="-92" r="28" fill="${O}"/>`, cx: 58, cy: -92 },
    { svg: `<circle cx="-58" cy="-92" r="15" fill="${G}"/>`, cx: -58, cy: -92 },
    { svg: `<circle cx="58" cy="-92" r="15" fill="${G}"/>`, cx: 58, cy: -92 },
    { svg: `<path d="M0,-38 A78 78 0 0 0 0,118 Z" fill="${M}"/>`, cx: -32, cy: 40 },
    { svg: `<path d="M0,-38 A78 78 0 0 1 0,118 Z" fill="${O}"/>`, cx: 32, cy: 40 },
    { svg: `<circle cx="-66" cy="104" r="30" fill="${G}"/>`, cx: -66, cy: 104 },
    { svg: `<circle cx="66" cy="104" r="30" fill="${G}"/>`, cx: 66, cy: 104 },
    { svg: `<polygon points="-66,128 -40,128 -40,86" fill="${O}"/>`, cx: -49, cy: 114 },
    { svg: `<polygon points="66,128 40,128 40,86" fill="${M}"/>`, cx: 49, cy: 114 },
    { svg: `<rect x="-40" y="14" width="40" height="98" fill="${O}"/>`, cx: -20, cy: 63 },
    { svg: `<rect x="0" y="14" width="40" height="98" fill="${M}"/>`, cx: 20, cy: 63 },
    { svg: `<path d="M-40,54 A40 40 0 0 0 40,54 Z" fill="${G}"/>`, cx: 0, cy: 36 },
    { svg: `<polygon points="-40,56 40,56 0,112" fill="${T}"/>`, cx: 0, cy: 75 },
    { svg: `<circle cx="0" cy="-50" r="62" fill="${O}"/>`, cx: 0, cy: -50 },
    { svg: `<polygon points="0,-110 -30,-48 30,-48" fill="${LO}"/>`, cx: 0, cy: -69 },
    { svg: `<ellipse cx="0" cy="-28" rx="28" ry="23" fill="${CR}"/>`, cx: 0, cy: -28 },
    { svg: `<circle cx="0" cy="-32" r="8" fill="${K}"/>`, cx: 0, cy: -32 },
    { svg: `<polygon points="0,-10 -8,-26 8,-26" fill="${K}"/>`, cx: 0, cy: -20 },
    { svg: `<circle cx="-26" cy="-60" r="7" fill="${K}"/>`, cx: -26, cy: -60 },
    { svg: `<circle cx="26" cy="-60" r="7" fill="${K}"/>`, cx: 26, cy: -60 },
  ];

  const R = (a, b) => a + (b - a) * Math.random();
  const f = (n) => (+n).toFixed(1);

  // Radial-drift decomposition: each piece eased outward from the bear's centre.
  function decomposed() {
    const mag = R(4, 9);
    let out = "";
    for (const p of PIECES) {
      const d = Math.hypot(p.cx, p.cy) || 1;
      const a = mag * R(0.6, 1.0);
      out += `<g transform="translate(${f((p.cx / d) * a)} ${f((p.cy / d) * a)})">${p.svg}</g>`;
    }
    return out;
  }

  function build() {
    const layer = document.getElementById("wm-bg");
    if (!layer) return;
    const W = Math.max(320, window.innerWidth);
    const H = Math.max(320, window.innerHeight);
    // Large + sparse: few bears, sized generously.
    const n = Math.min(14, Math.max(3, Math.round((W * H) / 120000)));
    let out = "";
    for (let i = 0; i < n; i++) {
      const x = R(-30, W + 30);
      const y = R(-30, H + 30);
      const s = (0.62 + Math.random() * 0.6).toFixed(2);
      const rot = f(R(-22, 22));
      const op = (0.07 + Math.random() * 0.07).toFixed(3);
      out += `<g transform="translate(${f(x)} ${f(y)}) rotate(${rot}) scale(${s})" opacity="${op}">${decomposed()}</g>`;
    }
    layer.innerHTML =
      `<svg width="100%" height="100%" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg">${out}</svg>`;
  }

  function ensure() {
    let layer = document.getElementById("wm-bg");
    if (!layer) {
      layer = document.createElement("div");
      layer.id = "wm-bg";
      layer.setAttribute("aria-hidden", "true");
      document.body.prepend(layer);
    }
    build();
  }

  if (document.readyState !== "loading") ensure();
  else document.addEventListener("DOMContentLoaded", ensure);

  let t;
  window.addEventListener("resize", () => {
    clearTimeout(t);
    t = setTimeout(build, 250);
  });
})();
