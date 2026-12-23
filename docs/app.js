// GPX-Z site: live app previews drawn from a small made-up route model, and direct download links.
"use strict";

const REPO = "TariqMK/GPX-Z";
const ASSET = { windows: /windows-x64\.exe$/i, macos: /macos-arm64\.zip$/i, linux: /linux-x64\.tar\.gz$/i };
const OS_NAME = { windows: "Windows", macos: "macOS", linux: "Linux" };
const REDUCED = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const NS = "http://www.w3.org/2000/svg";
const M_PER_UNIT = 24.8; // Map scale: one map unit is 24.8 m.

// ---------- Helpers ----------

function s(tag, attrs, parent) {
  const el = document.createElementNS(NS, tag);
  for (const k in attrs) el.setAttribute(k, attrs[k]);
  if (parent) parent.appendChild(el);
  return el;
}

function seeded(seed) {
  return () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
}

const fmtDistance = (m) => (m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(2)} km`);
const fmtEle = (m) => `${Math.round(m)} m`;
function fmtDuration(sec) {
  const t = Math.round(sec);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  return `${h}:${String(m).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
}

// Smooth a few control points into a dense track, with a little GPS noise.
function densify(pts, n, rand) {
  const out = [];
  const segs = pts.length - 1;
  for (let i = 0; i < n; i++) {
    const u = (i / (n - 1)) * segs;
    const k = Math.min(Math.floor(u), segs - 1);
    const t = u - k;
    const p0 = pts[Math.max(k - 1, 0)], p1 = pts[k], p2 = pts[k + 1], p3 = pts[Math.min(k + 2, segs)];
    const f = (a, b, c, d) =>
      0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (-a + 3 * b - 3 * c + d) * t * t * t);
    const j = i === 0 || i === n - 1 ? 0 : 0.7;
    out.push([f(p0[0], p1[0], p2[0], p3[0]) + (rand() - 0.5) * j, f(p0[1], p1[1], p2[1], p3[1]) + (rand() - 0.5) * j]);
  }
  return out;
}

// ---------- Route model (made-up files) ----------

const ROUTE_DEFS = [
  {
    name: "Mürren trail run", color: "#e2572b", speed: 2.35, stopS: 190, perKm: 210,
    start: new Date(2026, 8, 19, 7, 42),
    pts: [[372, 300], [366, 350], [384, 400], [372, 450], [388, 500], [380, 560]],
    ele: (t) => 1638 + 255 * Math.sin(Math.PI * t * 0.8) + 14 * Math.sin(t * 21),
  },
  {
    name: "Interlaken to Lauterbrunnen", color: "#2563eb", speed: 4.55, stopS: 560, perKm: 160,
    start: new Date(2026, 8, 5, 9, 12), waypoints: [0.18, 0.62],
    pts: [[452, 92], [458, 150], [492, 214], [536, 284], [556, 360], [560, 440], [574, 520]],
    ele: (t) => 568 + 228 * Math.pow(t, 1.3) + 9 * Math.sin(t * 17),
  },
  {
    name: "Lauterbrunnen–Wengen loop", color: "#16a34a", speed: 1.12, stopS: 560, perKm: 36,
    start: new Date(2026, 8, 12, 10, 10),
    pts: [[574, 520], [600, 488], [632, 464], [652, 430], [640, 404], [612, 420], [592, 462], [574, 520]],
    ele: (t) => 796 + 480 * Math.pow(Math.sin(Math.PI * t), 1.15) + 6 * Math.sin(t * 40),
  },
  {
    name: "Thun lakeside ride", color: "#d97706", speed: 5.1, stopS: 720, perKm: 150,
    start: new Date(2026, 7, 23, 16, 5),
    pts: [[60, 190], [140, 188], [220, 170], [300, 150], [380, 128], [446, 106]],
    ele: (t) => 560 + 18 * Math.sin(t * 9) + 6 * Math.sin(t * 31),
  },
  {
    name: "Grütschalp ridge walk", color: "#c026d3", speed: 1.05, stopS: 900, perKm: 40,
    start: new Date(2026, 9, 3, 11, 30),
    pts: [[300, 360], [318, 330], [332, 290], [318, 250], [336, 214]],
    ele: (t) => 1486 + 160 * t + 40 * Math.sin(t * 6),
  },
];

function buildRoute(def, seed) {
  const rand = seeded(seed);
  const pts = densify(def.pts, 180, rand);
  const dist = [0];
  for (let i = 1; i < pts.length; i++) {
    dist.push(dist[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]) * M_PER_UNIT);
  }
  const ele = pts.map((_, i) => def.ele(i / (pts.length - 1)));
  // Climbing uses the app's 5 m threshold.
  let ref = ele[0], gain = 0, loss = 0;
  for (const e of ele) {
    const d = e - ref;
    if (d >= 5) { gain += d; ref = e; } else if (d <= -5) { loss -= d; ref = e; }
  }
  const distance = dist[dist.length - 1];
  const moving = distance / def.speed;
  const date = def.start.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
  const time = def.start.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  const short = def.start.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  let top = 0;
  ele.forEach((e, i) => { if (e > ele[top]) top = i; });
  const wpts = (def.waypoints || []).map((t) => pts[Math.round(t * (pts.length - 1))]);
  return {
    ...def, pts, dist, ele, wpts, distance,
    date: `${date}, ${time}`,
    // The four key figures the inspector shows first, then the rest of "All details".
    key: [
      ["Distance", fmtDistance(distance)],
      ["Moving time", fmtDuration(moving)],
      ["Climb", fmtEle(gain)],
      ["Avg speed", `${((distance / moving) * 3.6).toFixed(1)} km/h`],
    ],
    more: [
      ["Duration", fmtDuration(moving + def.stopS)],
      ["Descent", fmtEle(loss)],
      ["Lowest point", fmtEle(Math.min(...ele))],
      ["Highest point", fmtEle(Math.max(...ele))],
    ],
    gain, loss, top,
    sub: `${fmtDistance(distance)} · ${short}`,
  };
}

const ROUTES = ROUTE_DEFS.map((d, i) => buildRoute(d, 1009 + i * 77));

// ---------- Map ----------

const FORESTS = [
  "M40 260 C 120 230 210 250 250 310 C 280 360 250 450 170 470 C 90 490 20 420 30 340 Z",
  "M610 210 C 680 180 780 200 820 250 C 850 300 790 340 720 330 C 650 320 590 270 610 210 Z",
  "M420 520 C 470 500 520 540 520 590 C 520 640 440 650 410 610 C 390 580 395 535 420 520 Z",
  "M820 470 C 900 440 990 470 1000 540 L 1000 640 L 860 640 C 820 600 790 510 820 470 Z",
];
const LAKE =
  "M-1200 170 C -600 190 -100 160 -10 150 C 60 170 160 175 260 150 C 330 132 390 112 446 102 C 520 90 600 70 700 56 C 800 42 900 40 1010 46 C 1400 50 1800 60 2200 60 L 2200 -1000 L -1200 -1000 Z";
const RIVER = "M452 104 C 470 170 500 230 540 290 C 566 340 566 420 572 490 C 578 560 590 600 600 650 C 620 800 640 1000 660 1600";
const ROAD_MAJOR = "M-1200 214 C -600 210 -100 202 -10 200 C 120 200 260 190 360 160 C 420 140 450 130 480 128 C 600 112 760 92 1010 96 C 1400 100 1800 100 2200 104";
const ROADS = [
  "M470 130 C 490 200 520 250 548 300 C 568 350 566 430 570 500 C 572 560 580 610 586 650",
  "M574 520 C 610 486 640 470 660 440",
  "M372 640 C 380 590 376 530 392 480",
  "M700 320 C 760 360 820 380 880 380",
];

function ringPath(cx, cy, rx, ry, rand) {
  const a1 = rand() * 6.28, a2 = rand() * 6.28;
  let d = "";
  for (let i = 0; i <= 72; i++) {
    const a = (i / 72) * Math.PI * 2;
    const k = 1 + 0.09 * Math.sin(3 * a + a1) + 0.05 * Math.sin(5 * a + a2);
    d += `${i ? "L" : "M"}${(cx + rx * k * Math.cos(a)).toFixed(1)} ${(cy + ry * k * Math.sin(a)).toFixed(1)}`;
  }
  return d + "Z";
}

function drawContours(svgEl, peaks, cls, seed) {
  const rand = seeded(seed);
  for (const [cx, cy, max, step, squash] of peaks) {
    for (let r = step; r <= max; r += step) s("path", { d: ringPath(cx, cy, r, r * squash, rand), class: cls }, svgEl);
  }
}

function drawMap(container, routes) {
  const svgEl = s("svg", { viewBox: "0 0 1000 640", preserveAspectRatio: "xMidYMid slice", "aria-hidden": "true" }, container);
  s("rect", { x: -1200, y: -1000, width: 3400, height: 2600, class: "m-land" }, svgEl);
  for (const d of FORESTS) s("path", { d, class: "m-forest" }, svgEl);
  drawContours(svgEl, [[790, 430, 230, 24, 0.8], [210, 500, 170, 22, 0.9], [720, 230, 110, 22, 0.7]], "m-contour", 7);
  s("path", { d: LAKE, class: "m-water" }, svgEl);
  s("path", { d: RIVER, class: "m-river" }, svgEl);
  for (const d of ROADS) s("path", { d, class: "m-case" }, svgEl);
  for (const d of ROADS) s("path", { d, class: "m-road" }, svgEl);
  s("path", { d: ROAD_MAJOR, class: "m-case-major" }, svgEl);
  s("path", { d: ROAD_MAJOR, class: "m-major" }, svgEl);

  const layer = s("g", {}, svgEl);
  const els = routes.map((r) => {
    const g = s("g", {}, layer);
    const line = s("polyline", {
      points: r.pts.map((p) => p.map((v) => v.toFixed(1)).join(",")).join(" "),
      class: "route", stroke: r.color, "stroke-width": 3.5, opacity: 0.85,
    }, g);
    for (const w of r.wpts) s("circle", { cx: w[0], cy: w[1], r: 6, fill: r.color, class: "wpt" }, g);
    return { g, line };
  });
  const marker = s("g", { class: "marker", opacity: 0 }, svgEl);
  const dot = s("circle", { r: 6.5, cx: 0, cy: 0, "stroke-width": 2.5 }, marker);

  container.insertAdjacentHTML("beforeend",
    '<div class="zoom" aria-hidden="true"><span>+</span><span>−</span></div><div class="attrib">© OpenStreetMap contributors</div>');

  // Zoom to fit all routes in the box, like the app does when files open. Pixel sizes stay the same.
  let scale = 1;
  function fit() {
    const w = container.clientWidth, h = container.clientHeight;
    if (!w || !h) return;
    const xs = routes.flatMap((r) => r.pts.map((p) => p[0]));
    const ys = routes.flatMap((r) => r.pts.map((p) => p[1]));
    let x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const padX = 56, padY = 40; // In screen pixels.
    scale = Math.max((x1 - x0) / (w - 2 * padX), (y1 - y0) / (h - 2 * padY));
    const vw = w * scale, vh = h * scale;
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    svgEl.setAttribute("viewBox", `${(cx - vw / 2).toFixed(1)} ${(cy - vh / 2).toFixed(1)} ${vw.toFixed(1)} ${vh.toFixed(1)}`);
    svgEl.style.setProperty("--k", scale);
    svgEl.querySelectorAll(".m-case, .m-road, .m-case-major, .m-major, .m-river, .m-contour, .route, .wpt, .marker circle").forEach((el) => {
      el.setAttribute("vector-effect", "non-scaling-stroke");
    });
    svgEl.querySelectorAll(".wpt").forEach((c) => { c.setAttribute("r", 5 * scale); });
    dot.setAttribute("r", 6.5 * scale);
  }
  fit();

  return {
    fit,
    select(index) {
      els.forEach((e, i) => {
        e.line.setAttribute("stroke-width", i === index ? 5 : 3.5);
        e.line.setAttribute("opacity", i === index ? 1 : 0.85);
      });
      layer.appendChild(els[index].g); // Selected route draws on top.
      dot.setAttribute("fill", routes[index].color);
    },
    setVisible(index, on) { els[index].g.style.opacity = on ? 1 : 0; },
    moveMarker(p) {
      marker.setAttribute("opacity", 1);
      marker.style.transform = `translate(${p[0]}px, ${p[1]}px)`;
    },
  };
}

// ---------- Elevation chart ----------

function niceStep(range, maxTicks, steps) {
  return steps.find((st) => range / st <= maxTicks) || steps[steps.length - 1];
}

function makeChart(body, readout, summary) {
  const svgEl = s("svg", { "aria-hidden": "true" }, body);
  let route = null, geo = null, idx = 0;

  function render(r) {
    route = r;
    const w = body.clientWidth, h = body.clientHeight;
    if (!w || !h) return;
    svgEl.setAttribute("viewBox", `0 0 ${w} ${h}`);
    svgEl.replaceChildren();
    const pad = { l: 46, r: 8, t: 8, b: 20 };
    const lo = Math.min(...r.ele), hi = Math.max(...r.ele);
    const span = Math.max(hi - lo, 60);
    const yMin = lo - span * 0.08, yMax = hi + span * 0.12;
    const total = r.distance;
    const X = (d) => pad.l + (d / total) * (w - pad.l - pad.r);
    const Y = (e) => pad.t + (1 - (e - yMin) / (yMax - yMin)) * (h - pad.t - pad.b);

    const yStep = niceStep(yMax - yMin, 4, [10, 20, 25, 50, 100, 200, 250, 500]);
    for (let v = Math.ceil(yMin / yStep) * yStep; v <= yMax; v += yStep) {
      s("line", { x1: pad.l, x2: w - pad.r, y1: Y(v), y2: Y(v), class: "chart-grid" }, svgEl);
      s("text", { x: pad.l - 6, y: Y(v) + 4, "text-anchor": "end", class: "chart-label" }, svgEl).textContent = `${v} m`;
    }
    const km = total / 1000;
    const xStep = niceStep(km, Math.max(2, Math.floor(w / 90)), [0.5, 1, 2, 5, 10]);
    for (let v = 0; v <= km + 1e-9; v += xStep) {
      s("text", { x: X(v * 1000), y: h - 4, "text-anchor": "middle", class: "chart-label" }, svgEl).textContent =
        `${+v.toFixed(1)} km`;
    }
    const line = r.ele.map((e, i) => `${X(r.dist[i]).toFixed(1)},${Y(e).toFixed(1)}`).join(" ");
    s("polygon", {
      points: `${X(0)},${h - pad.b} ${line} ${X(total)},${h - pad.b}`, fill: r.color, opacity: 0.16,
    }, svgEl);
    s("polyline", { points: line, class: "chart-line", stroke: r.color }, svgEl);
    // Start ring and end dot, as in the app.
    s("circle", { cx: X(0), cy: Y(r.ele[0]), r: 4, class: "chart-start", stroke: r.color }, svgEl);
    s("circle", { cx: X(total), cy: Y(r.ele[r.ele.length - 1]), r: 4, class: "chart-end", fill: r.color }, svgEl);
    const cursor = s("g", { class: "cursor" }, svgEl);
    s("line", { x1: 0, x2: 0, y1: pad.t, y2: h - pad.b }, cursor);
    const dotG = s("g", { class: "cursor-dot" }, svgEl);
    s("circle", { r: 5, fill: r.color }, dotG);
    geo = { X, Y, cursor, dotG };
    if (summary) {
      summary.innerHTML = "<strong></strong><span></span>";
      summary.firstChild.textContent = `${fmtEle(r.gain)} up, ${fmtEle(r.loss)} down`;
      summary.lastChild.textContent = ` · highest ${fmtEle(r.ele[r.top])} at ${fmtDistance(r.dist[r.top])}`;
    }
    place(idx, true);
  }

  function place(i, instant) {
    idx = i;
    if (!geo) return;
    const x = geo.X(route.dist[i]), y = geo.Y(route.ele[i]);
    const box = body.closest(".window, .demo") || body;
    if (instant) box.classList.add("no-anim");
    geo.cursor.style.transform = `translate(${x}px, 0px)`;
    geo.dotG.style.transform = `translate(${x}px, ${y}px)`;
    if (instant) { void box.offsetWidth; box.classList.remove("no-anim"); }
    if (readout) readout.textContent = `${fmtDistance(route.dist[i])} · ${fmtEle(route.ele[i])} · ${grade(route, i)}% grade`;
  }

  return { render, place, rerender: () => route && render(route) };
}

/** Slope in percent over about 100 m around a point, as the app works it out. */
function grade(r, i) {
  const near = (d) => r.dist.reduce((b, x, j) => (Math.abs(x - d) < Math.abs(r.dist[b] - d) ? j : b), 0);
  const a = near(r.dist[i] - 50), b = near(r.dist[i] + 50);
  const run = r.dist[b] - r.dist[a];
  return run < 20 ? 0 : Math.round(((r.ele[b] - r.ele[a]) / run) * 100);
}

// ---------- App pieces ----------

const ICON_EYE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
const ICON_EYE_OFF = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3l18 18"/><path d="M10.6 5.1A10.4 10.4 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-2.6 3.4M6.6 6.6C3.9 8.4 2 12 2 12s3.5 7 10 7c1.8 0 3.4-.5 4.8-1.3"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>';
const ICON_CLOSE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>';

// The app's route glyph: a start ring, a Z-shaped track and an end dot, drawn in the file's colour.
const GLYPH = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5.5 5h9l-9 10h9"/><circle cx="4" cy="5" r="2" fill="var(--panel)"/><circle cx="16" cy="15" r="2" fill="currentColor"/></svg>';

function fileList(ul, routes) {
  return routes.map((r) => {
    const li = document.createElement("li");
    li.className = "file-row";
    li.innerHTML = `<span class="glyph">${GLYPH}</span><span class="file-name"><span class="title"></span><span class="sub"></span></span><span class="ico eye">${ICON_EYE}</span><span class="ico">${ICON_CLOSE}</span>`;
    li.querySelector(".glyph").style.color = r.color;
    li.querySelector(".title").textContent = r.name;
    li.querySelector(".sub").textContent = r.sub;
    ul.appendChild(li);
    return li;
  });
}

/** Fills a .facts block: name, date, the four key figures and, if present, the other details. */
function facts(root) {
  root.innerHTML = '<div class="facts-head"><div class="facts-name"></div><div class="facts-date"></div></div><dl class="key-figures"></dl><dl class="all-details"></dl>';
  const fill = (dl, pairs) => {
    dl.replaceChildren();
    for (const [k, v] of pairs) {
      const div = document.createElement("div");
      const dt = document.createElement("dt");
      const dd = document.createElement("dd");
      dt.textContent = k;
      dd.textContent = v;
      div.append(dt, dd);
      dl.append(div);
    }
  };
  return (r) => {
    root.querySelector(".facts-name").textContent = r.name;
    root.querySelector(".facts-date").textContent = r.date;
    fill(root.querySelector(".key-figures"), r.key);
    fill(root.querySelector(".all-details"), r.more);
  };
}

const isMac = /mac/i.test(navigator.userAgentData?.platform || navigator.platform || "");
const SHORTCUT = isMac ? "⌘O" : "Ctrl+O";
const ICON_FOLDER = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v1"/><path d="M3 7v11a1 1 0 0 0 1 1h14l3-8H7l-3 8"/></svg>';

/** The sidebar's two tabs, as in the app. */
const tabs = (plan) =>
  `<div class="seg tabs"><span class="${plan ? "" : "on"}">Files</span><span class="${plan ? "on" : ""}">Plan route</span></div>`;

// ---------- Hero: the app window ----------

function heroApp(root) {
  root.innerHTML = `
    <div class="win-bar"><span class="dots"><i></i><i></i><i></i></span>GPX-Z</div>
    <div class="app">
      <aside class="sidebar">
        <div class="sidebar-head">
          <div class="brand"><strong>GPX-Z</strong><span class="version" data-version></span></div>
          <div class="open-btn">${ICON_FOLDER}Open<kbd>${SHORTCUT}</kbd></div>
        </div>
        ${tabs(false)}
        <ul class="file-list"></ul>
        <div class="sidebar-foot"><span>Report a Problem…</span><span>View Logs</span></div>
      </aside>
      <div class="main">
        <div class="map-wrap"></div>
        <div class="inspector">
          <div class="facts"></div>
          <div class="profile">
            <div class="profile-head"><span class="summary"></span><span class="readout"></span></div>
            <div class="profile-body"></div>
          </div>
        </div>
      </div>
    </div>`;
  const routes = ROUTES.slice(0, 3);
  const rows = fileList(root.querySelector(".file-list"), routes);
  const setFacts = facts(root.querySelector(".facts"));
  const map = drawMap(root.querySelector(".map-wrap"), routes);
  const chart = makeChart(root.querySelector(".profile-body"), root.querySelector(".readout"), root.querySelector(".summary"));

  const STEPS = 16; // Pointer steps along the chart; 1 s each.
  const order = [2, 1, 0];
  let sel = 0, step = 6;

  function select(i) {
    const r = routes[order[i]];
    rows.forEach((row, j) => row.classList.toggle("selected", j === order[i]));
    setFacts(r);
    map.select(order[i]);
    chart.render(r);
  }
  function point(instant) {
    const r = routes[order[sel]];
    const i = Math.round((Math.min(step, STEPS - 1) / (STEPS - 1)) * (r.pts.length - 1));
    chart.place(i, instant);
    if (instant) root.classList.add("no-anim");
    map.moveMarker(r.pts[i]);
    if (instant) { void root.offsetWidth; root.classList.remove("no-anim"); }
  }
  select(sel);
  point(true);

  return {
    tick() {
      step++;
      if (step >= STEPS + 2) { // Hold at the end for two ticks, then select the next file.
        sel = (sel + 1) % order.length;
        step = 0;
        select(sel);
        point(true);
      } else if (step < STEPS) {
        point(false);
      }
    },
    resize: () => { map.fit(); chart.rerender(); point(true); },
  };
}

// ---------- Feature demos ----------

function demoMap(root) {
  root.innerHTML = `<aside class="sidebar">${tabs(false)}<ul class="file-list"></ul></aside><div class="map-wrap"></div>`;
  const rows = fileList(root.querySelector(".file-list"), ROUTES);
  const map = drawMap(root.querySelector(".map-wrap"), ROUTES);
  map.select(0);
  rows[0].classList.add("selected");
  const visible = ROUTES.map(() => true);
  const script = [3, 1, 3, 4, 1, 4]; // Files to hide or show, in turn.
  let n = 0, t = 0;
  function toggle(i) {
    visible[i] = !visible[i];
    map.setVisible(i, visible[i]);
    rows[i].classList.toggle("off", !visible[i]);
    rows[i].querySelector(".eye").innerHTML = visible[i] ? ICON_EYE : ICON_EYE_OFF;
  }
  return {
    tick() {
      if (++t % 3) return;
      toggle(script[n]);
      n = (n + 1) % script.length;
    },
    resize: () => map.fit(),
  };
}

function demoStats(root, sw) {
  root.innerHTML = '<div class="facts"></div>';
  const setFacts = facts(root.querySelector(".facts"));
  const order = [2, 1, 0];
  let n = 0, t = 0;
  function show() {
    const r = ROUTES[order[n]];
    setFacts(r);
    sw.style.setProperty("--c", r.color);
  }
  show();
  return {
    tick() {
      t++;
      if (t % 5 === 4) root.classList.add("fading");
      if (t % 5 === 0) {
        n = (n + 1) % order.length;
        show();
        root.classList.remove("fading");
      }
    },
  };
}

function demoProfile(root) {
  root.innerHTML = '<div class="profile-head"><span class="summary"></span><span class="readout"></span></div><div class="profile-body"></div>';
  const r = ROUTES[0];
  const chart = makeChart(root.querySelector(".profile-body"), root.querySelector(".readout"), root.querySelector(".summary"));
  const STEPS = 20;
  let step = 8;
  const place = (instant) => chart.place(Math.round((step / (STEPS - 1)) * (r.pts.length - 1)), instant);
  chart.render(r);
  place(true);
  return {
    tick() {
      step++;
      if (step >= STEPS + 2) step = 0;
      if (step < STEPS) place(step === 0);
    },
    resize: () => { chart.rerender(); place(true); },
  };
}

// Footpaths for the planner demo, one per section of the planned route.
const TRAILS = [
  [[574, 520], [602, 496], [646, 510], [626, 474], [672, 482], [654, 446], [698, 452], [704, 416]],
  [[704, 416], [734, 398], [758, 428], [796, 420], [812, 384]],
  [[812, 384], [846, 356], [822, 322], [858, 296], [898, 288]],
];

/** Plans a route: two points make a straight line, one click makes it follow the paths. */
function demoPlan(root) {
  root.innerHTML = `
    <aside class="sidebar">
      ${tabs(true)}
      <div class="plan-name"><span class="glyph">${GLYPH}</span><span class="box">Ridge hike</span></div>
      <div class="plan-mode"><div class="section-title">Next points</div>
        <div class="seg"><span data-mode="follow">Follow paths</span><span data-mode="straight">Straight line</span></div></div>
      <div class="plan-activity"><div class="section-title">Activity</div><div class="box">Hiking</div></div>
      <div class="plan-message"><span class="status"></span><span class="offer">Follow paths instead</span></div>
      <div class="plan-summary"></div>
      <div class="plan-export">Export .gpx</div>
    </aside><div class="map-wrap"></div>`;
  const color = "#c026d3";
  root.querySelector(".glyph").style.color = color;
  const wrap = root.querySelector(".map-wrap");
  const sections = TRAILS.map((t, i) => densify(t, 90, seeded(401 + i)));
  const points = [TRAILS[0][0], ...TRAILS.map((t) => t[t.length - 1])];
  // The full route sets the zoom; its own line stays hidden, because the sections are drawn below.
  const map = drawMap(wrap, [{ pts: sections.flat(), wpts: [], color }]);
  map.setVisible(0, false);

  const svgEl = wrap.querySelector("svg");
  const line = (pts, cls, parent) => s("polyline", {
    points: pts.map((p) => p.map((v) => v.toFixed(1)).join(",")).join(" "), class: cls, "vector-effect": "non-scaling-stroke",
  }, parent);
  for (const t of sections) line(t, "m-trail", svgEl);
  const drawn = sections.map((t, i) => {
    const pair = [[points[i], points[i + 1]], t].map((pts, follow) => {
      const g = s("g", { class: "plan-line", opacity: 0 }, svgEl);
      line(pts, "plan-case", g);
      line(pts, follow ? "plan-path" : "plan-straight", g).setAttribute("stroke", color);
      return g;
    });
    return { straight: pair[0], follow: pair[1] };
  });
  const dots = points.map((p) => s("circle", {
    cx: p[0], cy: p[1], class: "plan-dot", stroke: color, fill: color, "vector-effect": "non-scaling-stroke", opacity: 0,
  }, svgEl));
  const length = (pts) => pts.reduce((d, p, i) => (i ? d + Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) * M_PER_UNIT : 0), 0);

  // The story, one entry per change: points on the map, the mode, and the text the app shows.
  const HINT = "Drag a point to move it. Right-click a point to delete it. Click a section to change it.";
  const STORY = [
    { at: 0, n: 0, text: "Click the map to add the start point." },
    { at: 2, n: 1, text: "Click the map to add the next point." },
    { at: 4, n: 2, text: "This section is a straight line.", offer: true },
    { at: 7, n: 2, text: "This section is a straight line.", offer: true, press: true },
    { at: 8, n: 2, follow: true, text: HINT },
    { at: 11, n: 3, follow: true, text: HINT },
    { at: 13, n: 4, follow: true, text: HINT },
  ];
  const LENGTH = 18;
  let t = 4; // Start with two points, so the first frame already shows the choice.

  function show(st) {
    drawn.forEach((d, i) => {
      const on = i < st.n - 1;
      d.straight.setAttribute("opacity", on && !st.follow ? 1 : 0);
      d.follow.setAttribute("opacity", on && st.follow ? 1 : 0);
    });
    dots.forEach((d, i) => {
      d.setAttribute("opacity", i < st.n ? 1 : 0);
      d.classList.toggle("end", i > 0 && i === st.n - 1); // The end dot is filled, the others are rings.
    });
    root.querySelectorAll("[data-mode]").forEach((el) => el.classList.toggle("on", (el.dataset.mode === "follow") === !!st.follow));
    root.querySelector(".status").textContent = st.text;
    const offer = root.querySelector(".offer");
    offer.style.visibility = st.offer ? "visible" : "hidden";
    offer.classList.toggle("press", !!st.press);
    const dist = sections.slice(0, Math.max(st.n - 1, 0))
      .reduce((d, sec, i) => d + length(st.follow ? sec : [points[i], points[i + 1]]), 0);
    root.querySelector(".plan-summary").textContent =
      `${st.n} point${st.n === 1 ? "" : "s"}${st.n > 1 ? ` · ${fmtDistance(dist)}` : ""}`;
  }
  function fit() {
    map.fit();
    const k = +svgEl.style.getPropertyValue("--k") || 1;
    dots.forEach((d) => d.setAttribute("r", 6 * k));
  }
  fit();
  show(STORY[2]);

  return {
    tick() {
      t = (t + 1) % LENGTH;
      const st = STORY.find((x) => x.at === t);
      if (st) show(st);
    },
    resize: fit,
  };
}

// ---------- Hero background ----------

function heroContours() {
  const el = document.getElementById("contours");
  if (!el) return;
  drawContours(el, [[1340, 760, 640, 36, 0.62], [220, 120, 420, 36, 0.7]], "", 31);
  el.querySelectorAll("path").forEach((p) => {
    p.setAttribute("fill", "none");
    p.setAttribute("stroke", "currentColor");
    p.setAttribute("stroke-width", "1");
  });
}

// ---------- Downloads ----------

function detectOS() {
  const platform = (navigator.userAgentData?.platform || navigator.platform || "").toLowerCase();
  const ua = navigator.userAgent.toLowerCase();
  if (/android|iphone|ipad|ipod/.test(ua)) return null; // Phones and tablets get no direct download.
  if (platform.includes("win")) return "windows";
  if (platform.includes("mac")) return "macos";
  if (platform.includes("linux")) return "linux";
  return null;
}

async function wireDownloads() {
  const os = detectOS();
  const hero = document.getElementById("hero-download");
  if (os) {
    hero.textContent = `Download for ${OS_NAME[os]}`;
    document.querySelector(`.platform[data-os="${os}"]`)?.classList.add("detected");
  }
  try {
    const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`,
      { headers: { Accept: "application/vnd.github+json" } });
    if (!res.ok) return;
    const rel = await res.json();
    for (const [key, pattern] of Object.entries(ASSET)) {
      const asset = rel.assets?.find((a) => pattern.test(a.name));
      if (!asset) continue;
      const card = document.querySelector(`.platform[data-os="${key}"]`);
      card.querySelector(".dl").href = asset.browser_download_url;
      card.querySelector(".size").textContent = `${Math.max(1, Math.round(asset.size / 1048576))} MB`;
      if (key === os) hero.href = asset.browser_download_url;
    }
    const date = new Date(rel.published_at).toLocaleDateString("en-GB",
      { day: "numeric", month: "short", year: "numeric" });
    document.getElementById("dl-version").textContent = `${rel.tag_name} · released ${date}`;
    document.getElementById("hero-meta").textContent = `${rel.tag_name} · Free · Open source · No account · No tracking`;
    document.querySelectorAll("[data-version]").forEach((el) => (el.textContent = rel.tag_name));
  } catch {
    // Offline, rate-limited (60 requests an hour) or no release yet: change nothing.
  }
}

// ---------- Start ----------

function start() {
  document.querySelectorAll("[data-kbd]").forEach((el) => (el.textContent = SHORTCUT));
  document.querySelectorAll("[data-mod]").forEach((el) => (el.textContent = (isMac ? "⌘" : "Ctrl+") + el.dataset.mod));
  heroContours();
  const parts = [
    heroApp(document.getElementById("hero-window")),
    demoMap(document.getElementById("demo-map")),
    demoStats(document.getElementById("demo-stats"), document.getElementById("stats-sw")),
    demoProfile(document.getElementById("demo-profile")),
    demoPlan(document.getElementById("demo-plan")),
  ];
  let timer;
  window.addEventListener("resize", () => {
    clearTimeout(timer);
    timer = setTimeout(() => parts.forEach((p) => p.resize?.()), 150);
  });
  if (!REDUCED) {
    setInterval(() => {
      if (!document.hidden) parts.forEach((p) => p.tick());
    }, 1000);
  }
  wireDownloads();
}

start();
