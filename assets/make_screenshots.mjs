// Retakes the README screenshots of GPX-Z in light and dark: assets/screenshots/<view>-<theme>.png.
// Runs the real web UI in a headless browser at 2x. Its calls to the Rust side are answered with the real
// Rust parser's output (src-tauri/examples/gpx_json.rs) for made-up sample routes written to a temporary folder.
// Map tiles come from the app's development cache (GPX-Z-data/tiles); missing ones are downloaded once from
// OpenStreetMap. The planned route in the "plan" view gets its paths from BRouter (brouter.de), as in the app,
// for made-up points only. Nothing else goes online. Works the same on Windows, macOS and Linux.
//
// Run from the repository root:  npm run screenshots
// To show a version that isn't tagged yet (before a release):  SHOWN_VERSION=1.2.0 npm run screenshots
// Needs Node.js, Rust and the npm packages. The first run downloads Playwright's Chromium into node_modules.

import { execFileSync, spawnSync } from "node:child_process";
import { createReadStream, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Keep Playwright's browser inside node_modules, not in the user's home folder.
process.env.PLAYWRIGHT_BROWSERS_PATH ??= "0";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT_DIR = path.join(ROOT, "assets", "screenshots");
const TILE_CACHE = path.join(ROOT, "GPX-Z-data", "tiles");
const WIDTH = 1120;
const HEIGHT = 720;
const SCALE = 2;
// A fixed user agent, so every system shows the same keyboard shortcut text in the UI.
const USER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)";
// Made-up locations shown to the UI in place of the real temporary paths.
const SHOWN_FOLDER = "/Users/alex/Documents/Routes";
const SHOWN_DATA_DIR = "/Users/alex/Applications/GPX-Z-data";
const isWindows = process.platform === "win32";

function run(cmd, args, options = {}) {
  const result = spawnSync(cmd, args, { cwd: ROOT, stdio: "inherit", shell: isWindows, ...options });
  if (result.status !== 0) {
    console.error(`Stopped: "${cmd} ${args.join(" ")}" failed.`);
    process.exit(1);
  }
  return result;
}

/** The newest vX.Y.Z release tag, so screenshots don't show the development version. */
function versionLabel() {
  if (process.env.SHOWN_VERSION) return process.env.SHOWN_VERSION;
  try {
    const tags = execFileSync("git", ["tag", "--list", "v*", "--sort=-v:refname"], { cwd: ROOT, encoding: "utf8" });
    const latest = tags.split(/\r?\n/).find((t) => /^v\d+\.\d+\.\d+$/.test(t));
    if (latest) return latest.slice(1);
  } catch {
    // No git: fall through.
  }
  return "0.0.1"; // The first release, until one exists.
}

// ---------- Made-up sample routes (Bernese Oberland, Switzerland) ----------

function seeded(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function metres([a, b], [c, d]) {
  const r = Math.PI / 180;
  const h = Math.sin(((c - a) * r) / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin(((d - b) * r) / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.sqrt(h));
}

/** Smooth path through control points (Catmull-Rom), one point every `step` metres. */
function smoothPath(ctrl, step) {
  const dense = [];
  const p = [ctrl[0], ...ctrl, ctrl[ctrl.length - 1]];
  for (let i = 1; i < p.length - 2; i++) {
    for (let t = 0; t < 1; t += 0.01) {
      const f = (k) =>
        0.5 *
        (2 * p[i][k] +
          (-p[i - 1][k] + p[i + 1][k]) * t +
          (2 * p[i - 1][k] - 5 * p[i][k] + 4 * p[i + 1][k] - p[i + 2][k]) * t * t +
          (-p[i - 1][k] + 3 * p[i][k] - 3 * p[i + 1][k] + p[i + 2][k]) * t * t * t);
      dense.push([f(0), f(1)]);
    }
  }
  dense.push(ctrl[ctrl.length - 1]);
  const out = [dense[0]];
  let acc = 0;
  for (let i = 1; i < dense.length; i++) {
    acc += metres(dense[i - 1], dense[i]);
    if (acc >= step) {
      out.push(dense[i]);
      acc = 0;
    }
  }
  return out;
}

/** Writes one GPX track. `ele(i, n)` gives the height, `speed(i, n)` metres per second, `stopAt` a pause. */
function trackGpx({ name, start, ctrl, step, ele, speed, stop, waypoints = [], seed }) {
  const rand = seeded(seed);
  const pts = smoothPath(ctrl, step);
  let time = Date.parse(start);
  const rows = pts.map((pt, i) => {
    if (i > 0) time += (metres(pts[i - 1], pt) / speed(i, pts.length)) * 1000;
    if (stop && i === Math.round(stop.at * pts.length)) time += stop.minutes * 60000;
    const h = ele(i, pts.length) + (rand() - 0.5) * 3;
    return `<trkpt lat="${pt[0].toFixed(6)}" lon="${pt[1].toFixed(6)}"><ele>${h.toFixed(1)}</ele><time>${new Date(time).toISOString().replace(".000", "")}</time></trkpt>`;
  });
  const wpts = waypoints.map(([lat, lon, n]) => `<wpt lat="${lat}" lon="${lon}"><name>${n}</name></wpt>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="GPX-Z screenshots" xmlns="http://www.topografix.com/GPX/1/1">
<metadata><name>${name}</name></metadata>
${wpts}
<trk><name>${name}</name><trkseg>
${rows.join("\n")}
</trkseg></trk>
</gpx>
`;
}

const SAMPLES = [
  {
    file: "Murren trail run.gpx",
    name: "Mürren trail run",
    start: "2026-07-05T07:20:00Z",
    ctrl: [[46.5994, 7.8952], [46.5905, 7.8925], [46.5812, 7.8946], [46.5703, 7.8921], [46.5591, 7.8925]],
    step: 20,
    ele: (i, n) => 1486 + 152 * (i / (n - 1)) + 18 * Math.sin((i / n) * 9),
    speed: () => 2.9,
    seed: 3,
  },
  {
    file: "Interlaken to Lauterbrunnen.gpx",
    name: "Interlaken to Lauterbrunnen",
    start: "2026-08-23T09:05:00Z",
    ctrl: [[46.6863, 7.8632], [46.6648, 7.8681], [46.6471, 7.8842], [46.6322, 7.9015], [46.6135, 7.9064], [46.5934, 7.9086]],
    step: 40,
    ele: (i, n) => 568 + 230 * (i / (n - 1)) ** 1.6 + 14 * Math.sin((i / n) * 17),
    speed: (i, n) => 6.2 - 2.0 * (i / n),
    stop: { at: 0.45, minutes: 12 },
    waypoints: [[46.6648, 7.8681, "Wilderswil station"], [46.6322, 7.9015, "Zweilütschinen bridge"]],
    seed: 7,
  },
  {
    file: "Lauterbrunnen Wengen loop.gpx",
    name: "Lauterbrunnen–Wengen loop",
    start: "2026-09-12T08:10:00Z",
    ctrl: [[46.5934, 7.9086], [46.5978, 7.9148], [46.6031, 7.9178], [46.6056, 7.9216], [46.6004, 7.9262], [46.5949, 7.9196], [46.5902, 7.9131], [46.5934, 7.9086]],
    step: 25,
    ele: (i, n) => 797 + 478 * Math.sin((Math.PI * i) / (n - 1)) ** 1.3,
    speed: (i, n) => (i < n / 2 ? 0.95 : 1.35),
    stop: { at: 0.5, minutes: 9 },
    seed: 11,
  },
];

// ---------- Planned route: paths from BRouter and figures from the app's parser ----------

/** Clicks for the planned route, as fractions of the map: [x, y, mode of the section that ends there]. */
const PLAN_NAME = "Wengen hike";
const PLAN_CLICKS = [
  [0.3, 0.78, "follow"],
  [0.44, 0.52, "follow"],
  [0.58, 0.3, "follow"],
  [0.72, 0.36, "straight"],
];

/** The same request the app's Rust side makes, with only the section's two end points. */
async function routeSection({ from, to }) {
  const url =
    `https://brouter.de/brouter?lonlats=${from[1].toFixed(6)},${from[0].toFixed(6)}|${to[1].toFixed(6)},${to[0].toFixed(6)}` +
    "&profile=hiking-mountain&alternativeidx=0&format=geojson";
  const res = await fetch(url, { headers: { "User-Agent": `GPX-Z/${versionLabel()} (desktop GPX viewer; screenshots)` } });
  if (!res.ok) throw `BRouter: HTTP ${res.status} ${await res.text()}`;
  const coords = (await res.json()).features[0].geometry.coordinates;
  return coords.map(([lon, lat, ele]) => [lat, lon, ele ?? null]);
}

/** Works out a planned route's figures with the app's parser, as the app's preview does. */
let planCount = 0;
function previewPlan({ name, points }) {
  const rows = points.map(([lat, lon, ele]) =>
    ele === null
      ? `<trkpt lat="${lat.toFixed(6)}" lon="${lon.toFixed(6)}"/>`
      : `<trkpt lat="${lat.toFixed(6)}" lon="${lon.toFixed(6)}"><ele>${ele.toFixed(1)}</ele></trkpt>`,
  );
  const file = path.join(tmp, `plan-${planCount++}.gpx`);
  writeFileSync(
    file,
    `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="GPX-Z" xmlns="http://www.topografix.com/GPX/1/1">\n` +
      `<metadata><name>${name}</name></metadata>\n<trk><name>${name}</name><trkseg>\n${rows.join("\n")}\n</trkseg></trk>\n</gpx>\n`,
  );
  return parseWithApp([file])[file];
}

/** Runs the app's own GPX parser on files and returns its results keyed by path. */
function parseWithApp(files) {
  const json = run(
    "cargo",
    ["run", "--quiet", "--manifest-path", path.join("src-tauri", "Cargo.toml"), "--example", "gpx_json", "--", ...files],
    { stdio: ["ignore", "pipe", "inherit"], encoding: "utf8" },
  ).stdout;
  return JSON.parse(json);
}

// ---------- Map tiles: cache first, then OpenStreetMap (two downloads at a time) ----------

let active = 0;
const waiting = [];
async function limited(job) {
  while (active >= 2) await new Promise((r) => waiting.push(r));
  active++;
  try {
    return await job();
  } finally {
    active--;
    waiting.shift()?.();
  }
}

async function tile(z, x, y, version) {
  const file = path.join(TILE_CACHE, z, x, `${y}.png`);
  if (existsSync(file) && statSync(file).size > 0) return readFile(file);
  return limited(async () => {
    const res = await fetch(`https://tile.openstreetmap.org/${z}/${x}/${y}.png`, {
      headers: { "User-Agent": `GPX-Z/${version} (desktop GPX viewer; screenshots)` },
    });
    if (!res.ok) throw new Error(`tile ${z}/${x}/${y}: HTTP ${res.status}`);
    const bytes = Buffer.from(await res.arrayBuffer());
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, bytes);
    return bytes;
  });
}

// ---------- The stand-in for the app's Rust side, injected before the UI loads ----------

function standIn(data) {
  return `(() => {
  const D = ${JSON.stringify(data)};
  const callbacks = new Map();
  let next = 1;
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } },
    transformCallback(cb, once) {
      const id = next++;
      callbacks.set(id, (d) => { if (once) callbacks.delete(id); return cb && cb(d); });
      return id;
    },
    unregisterCallback: (id) => callbacks.delete(id),
    runCallback: (id, d) => callbacks.get(id)?.(d),
    callbacks,
    convertFileSrc: (p) => p,
    async invoke(cmd, args) {
      switch (cmd) {
        case "app_info": return { version: D.version, data_dir: D.dataDir, log_file: D.dataDir + "/GPX-Z.log", data_dir_error: null };
        case "log_event": return null;
        case "take_open_requests": return D.paths;
        case "load_gpx":
          if (args.path in D.files) return D.files[args.path];
          throw "Couldn't read the file";
        case "preview_plan":
        case "route_section":
          return window.__rustSide(cmd, args);
        case "plugin:event|listen": return args.handler;
        case "plugin:event|unlisten": return null;
        default: throw new Error("make_screenshots has no stand-in for " + cmd);
      }
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  // The app serves tiles through its own tiles:// protocol; here they come over http and are answered by the script.
  const src = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src");
  Object.defineProperty(HTMLImageElement.prototype, "src", {
    ...src,
    set(v) { src.set.call(this, typeof v === "string" ? v.replace("tiles://localhost", "http://tiles.localhost") : v); },
  });
})();`;
}

// ---------- Main ----------

const version = versionLabel();
const tmp = mkdtempSync(path.join(os.tmpdir(), "gpx-z-screenshots-"));
let server;
let browser;
try {
  console.log("Building the web files…");
  run("npm", ["run", "build"]);

  console.log("Reading the sample routes with the app's parser…");
  const real = SAMPLES.map((s) => {
    const file = path.join(tmp, s.file);
    writeFileSync(file, trackGpx(s));
    return file;
  });
  const parsed = parseWithApp(real);
  const files = {};
  const shown = SAMPLES.map((s, i) => {
    const p = `${SHOWN_FOLDER}/${s.file}`;
    files[p] = parsed[real[i]];
    return p;
  });

  const dist = path.join(ROOT, "dist");
  server = http.createServer((req, res) => {
    const rel = decodeURIComponent(new URL(req.url, "http://x").pathname);
    const file = path.join(dist, rel === "/" ? "index.html" : rel);
    if (!file.startsWith(dist) || !existsSync(file) || statSync(file).isDirectory()) {
      res.writeHead(404).end();
      return;
    }
    const type = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png" };
    res.writeHead(200, { "Content-Type": type[path.extname(file)] ?? "application/octet-stream" });
    createReadStream(file).pipe(res);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const origin = `http://127.0.0.1:${server.address().port}`;

  const { chromium } = await import("playwright");
  try {
    browser = await chromium.launch();
  } catch {
    console.log("Downloading Playwright's Chromium into node_modules (first run only)…");
    run("npx", ["playwright", "install", "chromium-headless-shell"]);
    browser = await chromium.launch();
  }
  mkdirSync(OUT_DIR, { recursive: true });
  const tileErrors = [];

  for (const theme of ["light", "dark"]) {
    const context = await browser.newContext({
      viewport: { width: WIDTH, height: HEIGHT },
      deviceScaleFactor: SCALE,
      colorScheme: theme,
      userAgent: USER_AGENT,
      locale: "en-GB",
      timezoneId: "Europe/Zurich",
    });
    // Block everything that isn't the UI or a map tile, so nothing else goes online.
    await context.route("**/*", (route) => (route.request().url().startsWith(origin) ? route.continue() : route.abort()));
    await context.route("http://tiles.localhost/**", async (route) => {
      const m = new URL(route.request().url()).pathname.match(/^\/(\d+)\/(\d+)\/(\d+)\.png$/);
      try {
        const body = await tile(m[1], m[2], m[3], version);
        await route.fulfill({ status: 200, contentType: "image/png", body });
      } catch (e) {
        tileErrors.push(String(e));
        await route.fulfill({ status: 503 });
      }
    });
    await context.exposeFunction("__rustSide", (cmd, args) =>
      cmd === "route_section" ? routeSection(args) : previewPlan(args),
    );
    await context.addInitScript({ content: standIn({ version, dataDir: SHOWN_DATA_DIR, paths: shown, files }) });

    const page = await context.newPage();
    const pageErrors = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));
    page.on("console", (m) => m.type() === "error" && pageErrors.push(m.text()));

    const settle = async () => {
      await page.waitForFunction(() => {
        const tiles = [...document.querySelectorAll(".leaflet-tile")];
        return tiles.length > 0 && tiles.every((t) => t.classList.contains("leaflet-tile-loaded"));
      });
      await page.waitForTimeout(700); // Let Leaflet's zoom animation and tile fade finish.
    };
    const shot = async (view) => {
      if (tileErrors.length) throw new Error(`Map tiles failed (offline?):\n${tileErrors.join("\n")}`);
      if (pageErrors.length) throw new Error(`The UI reported errors:\n${pageErrors.join("\n")}`);
      const file = path.join(OUT_DIR, `${view}-${theme}.png`);
      await page.screenshot({ path: file });
      console.log(`wrote ${path.relative(ROOT, file)}`);
    };
    const selectFile = async (name) => {
      await page.locator(".file-name", { hasText: name }).click();
      await settle();
    };

    await page.goto(origin);
    await page.waitForFunction((n) => document.querySelectorAll("#file-list li").length === n, SAMPLES.length);
    await settle();
    await shot("overview"); // All routes; the last one opened is selected.

    await selectFile("Interlaken to Lauterbrunnen");
    await page.locator("#details-btn").click(); // Show every figure, not just the four key ones.
    await page.waitForTimeout(300);
    await shot("stats");
    await page.locator("#details-btn").click();

    await selectFile("Lauterbrunnen–Wengen loop");
    const box = await page.locator("#profile-canvas").boundingBox();
    await page.mouse.move(box.x + box.width * 0.42, box.y + box.height * 0.5);
    await page.waitForTimeout(300);
    await shot("profile");

    // Plan a route over the loop's area, with the opened files hidden.
    await page.mouse.move(0, 0);
    for (const row of await page.locator(".file-row").all()) {
      await row.hover();
      await row.locator(".eye-btn").click();
    }
    await page.locator("#tab-plan").click();
    await page.locator("#plan-name").fill(PLAN_NAME);
    const map = await page.locator("#map").boundingBox();
    for (const [x, y, mode] of PLAN_CLICKS) {
      await page.locator(`#mode-${mode}`).click();
      await page.mouse.click(map.x + map.width * x, map.y + map.height * y);
      await page.waitForFunction(() => !document.querySelector("#planner-status").textContent.includes("Finding"), null, {
        timeout: 60000,
      });
    }
    await page.mouse.move(map.x + map.width * 0.9, map.y + map.height * 0.9);
    await page.waitForFunction(() => document.querySelector("#plan-summary").textContent.includes("km"));
    await settle();
    await shot("plan");

    await context.close();
  }
} finally {
  await browser?.close();
  server?.close();
  rmSync(tmp, { recursive: true, force: true });
}
