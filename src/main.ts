// GPX-Z main UI: opens GPX files (dialog or drag and drop), draws them on the
// OpenStreetMap map, and shows the file list, stats and elevation profile.

import L from "leaflet";
import "leaflet/dist/leaflet.css";
import "./styles.css";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open } from "@tauri-apps/plugin-dialog";
import { ElevationProfile, type ProfilePoint } from "./profile";

interface Stats {
  distance_m: number;
  duration_s: number | null;
  moving_s: number | null;
  gain_m: number | null;
  loss_m: number | null;
  min_ele_m: number | null;
  max_ele_m: number | null;
  start_time_ms: number | null;
  points: number;
}

interface GpxFile {
  name: string;
  tracks: { name: string | null; segments: [number, number][][] }[];
  routes: { name: string | null; points: [number, number][] }[];
  waypoints: { lat: number; lon: number; ele: number | null; name: string | null; desc: string | null }[];
  stats: Stats;
  profile: ProfilePoint[];
}

interface AppInfo {
  version: string;
  data_dir: string;
  data_dir_error: string | null;
}

interface Loaded {
  id: number;
  path: string;
  data: GpxFile;
  color: string;
  visible: boolean;
  layer: L.FeatureGroup;
}

const COLORS = ["#e4572e", "#2563eb", "#16a34a", "#c026d3", "#d97706", "#0891b2", "#dc2626", "#4f46e5"];
const isMac = navigator.userAgent.includes("Mac");
const isWindows = navigator.userAgent.includes("Windows");
const shortcut = isMac ? "⌘O" : "Ctrl+O";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

// ---------- Map ----------

// Tiles come through the app's own protocol, which caches them in the data folder.
const tileBase = isWindows ? "http://tiles.localhost" : "tiles://localhost";
const map = L.map("map", { preferCanvas: true, worldCopyJump: true }).setView([30, 0], 2);
map.attributionControl.setPrefix(false);
L.tileLayer(`${tileBase}/{z}/{x}/{y}.png`, {
  maxZoom: 19,
  attribution: "© OpenStreetMap contributors",
}).addTo(map);

let hoverMarker: L.CircleMarker | null = null;

// ---------- State ----------

const files: Loaded[] = [];
let selectedId: number | null = null;
let nextId = 1;

const profile = new ElevationProfile($<HTMLCanvasElement>("profile-canvas"), (p) => {
  const readout = $("profile-readout");
  if (!p) {
    readout.textContent = "";
    hoverMarker?.remove();
    hoverMarker = null;
    return;
  }
  readout.textContent = `${fmtDistance(p[0])} · ${Math.round(p[1])} m`;
  const sel = selected();
  if (!hoverMarker) {
    hoverMarker = L.circleMarker([p[2], p[3]], {
      radius: 6,
      color: "#fff",
      weight: 2,
      fillColor: sel?.color ?? COLORS[0],
      fillOpacity: 1,
      interactive: false,
    }).addTo(map);
  } else {
    hoverMarker.setLatLng([p[2], p[3]]);
  }
});

const selected = () => files.find((f) => f.id === selectedId) ?? null;

// ---------- Formatting ----------

function fmtDistance(m: number) {
  return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(2)} km`;
}

function fmtDuration(s: number) {
  const t = Math.round(s);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const sec = t % 60;
  return `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

const fmtEle = (m: number | null) => (m === null ? "—" : `${Math.round(m)} m`);

function baseName(path: string) {
  return path.split(/[\\/]/).pop() ?? path;
}

// ---------- Drawing ----------

function buildLayer(f: Loaded) {
  f.layer.clearLayers();
  const sel = f.id === selectedId;
  const style = { color: f.color, weight: sel ? 5 : 3.5, opacity: sel ? 1 : 0.85 };
  for (const t of f.data.tracks) {
    for (const seg of t.segments) {
      L.polyline(seg, style).addTo(f.layer);
    }
  }
  for (const r of f.data.routes) {
    if (r.points.length > 1) {
      L.polyline(r.points, { ...style, dashArray: "6 8" }).addTo(f.layer);
    }
  }
  for (const w of f.data.waypoints) {
    const m = L.circleMarker([w.lat, w.lon], {
      radius: 5,
      color: "#fff",
      weight: 2,
      fillColor: f.color,
      fillOpacity: 1,
    }).addTo(f.layer);
    if (w.name) m.bindTooltip(w.name, { direction: "top", offset: [0, -4] });
  }
  f.layer.off("click").on("click", () => select(f.id, false));
}

function fitTo(layers: L.FeatureGroup[]) {
  const bounds = L.latLngBounds([]);
  for (const l of layers) {
    const b = l.getBounds();
    if (b.isValid()) bounds.extend(b);
  }
  if (bounds.isValid()) map.fitBounds(bounds, { padding: [32, 32], maxZoom: 16 });
}

// ---------- File list, stats, profile ----------

const ICONS = {
  eye: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>',
  eyeOff:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3l18 18"/><path d="M10.6 5.1A10.4 10.4 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-2.6 3.4M6.6 6.6C3.9 8.4 2 12 2 12s3.5 7 10 7c1.8 0 3.4-.5 4.8-1.3"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>',
  close:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
};

function renderList() {
  const list = $("file-list");
  list.replaceChildren();
  $("files-empty").hidden = files.length > 0;
  $("empty-state").hidden = files.length > 0;

  for (const f of files) {
    const li = document.createElement("li");
    li.className = "file-row";
    li.classList.toggle("selected", f.id === selectedId);
    li.classList.toggle("hidden-layer", !f.visible);

    const swatch = document.createElement("input");
    swatch.type = "color";
    swatch.className = "swatch";
    swatch.value = f.color;
    swatch.title = "Track colour";
    swatch.addEventListener("input", () => {
      f.color = swatch.value;
      buildLayer(f);
      if (f.id === selectedId) showDetails();
    });

    const name = document.createElement("button");
    name.type = "button";
    name.className = "file-name";
    name.title = f.path;
    const title = document.createElement("span");
    title.className = "title";
    title.textContent = f.data.name;
    const sub = document.createElement("span");
    sub.className = "sub";
    sub.textContent = summary(f.data);
    name.append(title, sub);
    name.addEventListener("click", () => select(f.id, true));

    const eye = iconButton(f.visible ? ICONS.eye : ICONS.eyeOff, f.visible ? "Hide on map" : "Show on map");
    eye.addEventListener("click", () => toggleVisible(f));

    const close = iconButton(ICONS.close, "Close (the file is not changed)");
    close.addEventListener("click", () => removeFile(f));

    li.append(swatch, name, eye, close);
    list.append(li);
  }
}

function summary(d: GpxFile) {
  const parts: string[] = [];
  if (d.stats.points > 0) parts.push(fmtDistance(d.stats.distance_m));
  if (d.waypoints.length) parts.push(`${d.waypoints.length} waypoint${d.waypoints.length === 1 ? "" : "s"}`);
  return parts.join(" · ");
}

function iconButton(svg: string, label: string) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "icon-btn";
  b.title = label;
  b.setAttribute("aria-label", label);
  b.innerHTML = svg;
  return b;
}

function showDetails() {
  const f = selected();
  $("stats").hidden = !f;
  const panel = $("profile");
  if (panel.hidden !== !f) {
    panel.hidden = !f;
    // The map gets shorter or taller; Leaflet must know before fitting bounds.
    map.invalidateSize();
  }
  if (!f) return;

  const s = f.data.stats;
  $("stats-title").textContent = f.data.name;
  const avg = s.moving_s && s.moving_s > 0 ? `${((s.distance_m / s.moving_s) * 3.6).toFixed(1)} km/h` : "—";
  const rows: [string, string][] = [
    ["Distance", fmtDistance(s.distance_m)],
    ["Duration", s.duration_s === null ? "—" : fmtDuration(s.duration_s)],
    ["Moving time", s.moving_s === null ? "—" : fmtDuration(s.moving_s)],
    ["Average speed", avg],
    ["Elevation gain", fmtEle(s.gain_m)],
    ["Elevation loss", fmtEle(s.loss_m)],
    ["Lowest point", fmtEle(s.min_ele_m)],
    ["Highest point", fmtEle(s.max_ele_m)],
    ["Points", s.points.toLocaleString()],
  ];
  if (s.start_time_ms !== null) {
    const d = new Date(s.start_time_ms);
    const date = d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
    const time = d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
    rows.unshift(["Date", `${date}, ${time}`]);
  }
  const dl = $("stats-list");
  dl.replaceChildren(
    ...rows.flatMap(([k, v]) => {
      const dt = document.createElement("dt");
      dt.textContent = k;
      const dd = document.createElement("dd");
      dd.textContent = v;
      return [dt, dd];
    }),
  );

  const hasProfile = f.data.profile.length > 1;
  $("profile-empty").hidden = hasProfile;
  profile.setData(hasProfile ? f.data.profile : [], f.color);
  hoverMarker?.setStyle({ fillColor: f.color });
}

function select(id: number | null, fit: boolean) {
  const prev = selected();
  selectedId = id;
  if (prev) buildLayer(prev);
  const f = selected();
  if (f) {
    if (!f.visible) toggleVisible(f, false);
    buildLayer(f);
    f.layer.bringToFront();
    if (fit) fitTo([f.layer]);
  }
  renderList();
  showDetails();
}

function toggleVisible(f: Loaded, render = true) {
  f.visible = !f.visible;
  if (f.visible) f.layer.addTo(map);
  else f.layer.remove();
  if (render) renderList();
}

function removeFile(f: Loaded) {
  f.layer.remove();
  files.splice(files.indexOf(f), 1);
  if (selectedId === f.id) {
    hoverMarker?.remove();
    hoverMarker = null;
    select(files.length ? files[files.length - 1].id : null, false);
  } else {
    renderList();
  }
}

// ---------- Notices ----------

function notice(message: string, opts: { error?: boolean; items?: string[] } = {}) {
  const box = document.createElement("div");
  box.className = `notice${opts.error ? " error" : ""}`;
  box.setAttribute("role", opts.error ? "alert" : "status");
  const text = document.createElement(opts.error ? "strong" : "span");
  text.textContent = message;
  box.append(text);
  if (opts.items?.length) {
    const ul = document.createElement("ul");
    for (const item of opts.items) {
      const li = document.createElement("li");
      li.textContent = item;
      ul.append(li);
    }
    box.append(ul);
  }
  const close = iconButton(ICONS.close, "Dismiss");
  close.addEventListener("click", () => box.remove());
  box.append(close);
  $("notices").append(box);
  return box;
}

// ---------- Loading ----------

const queue: string[] = [];
let loading = false;
let cancelled = false;

/** Adds files to the load queue. Files that are already open are selected instead. */
function openPaths(paths: string[]) {
  const fresh = paths.filter((p) => !files.some((f) => f.path === p) && !queue.includes(p));
  const existing = files.find((f) => paths.includes(f.path));
  if (existing && fresh.length === 0) select(existing.id, true);
  queue.push(...fresh);
  if (!loading && queue.length) void runQueue();
}

async function runQueue() {
  loading = true;
  cancelled = false;
  const progress = $("progress");
  const bar = $("progress-bar");
  const text = $("progress-text");
  // Only show progress for loads that take long enough to notice.
  const showTimer = window.setTimeout(() => (progress.hidden = false), 250);

  const added: Loaded[] = [];
  const failed: string[] = [];
  let done = 0;

  while (queue.length && !cancelled) {
    const path = queue.shift()!;
    const total = done + queue.length + 1;
    text.textContent = `Opening ${done + 1} of ${total}: ${baseName(path)}`;
    bar.style.width = `${(done / total) * 100}%`;
    try {
      const data = await invoke<GpxFile>("load_gpx", { path });
      if (cancelled) break; // Leave nothing half-added after Cancel.
      const f: Loaded = {
        id: nextId++,
        path,
        data,
        color: COLORS[(nextId - 2) % COLORS.length],
        visible: true,
        layer: L.featureGroup().addTo(map),
      };
      files.push(f);
      added.push(f);
      buildLayer(f);
      renderList();
    } catch (e) {
      failed.push(`${baseName(path)}: ${e}`);
    }
    done++;
  }

  window.clearTimeout(showTimer);
  bar.style.width = "100%";
  progress.hidden = true;
  const skipped = queue.length;
  queue.length = 0;
  loading = false;

  if (added.length) {
    select(added[added.length - 1].id, false);
    fitTo(added.map((f) => f.layer));
  }
  if (cancelled) {
    notice(`Cancelled. Opened ${added.length} file${added.length === 1 ? "" : "s"}, ${skipped + 1} not opened.`);
  }
  if (failed.length) {
    notice(`Couldn't open ${failed.length} file${failed.length === 1 ? "" : "s"}.`, { error: true, items: failed });
  }
}

$("cancel-btn").addEventListener("click", () => {
  cancelled = true;
  $("progress-text").textContent = "Cancelling…";
});

async function showOpenDialog() {
  const result = await open({
    multiple: true,
    directory: false,
    title: "Open GPX files",
    filters: [
      { name: "GPX files", extensions: ["gpx", "GPX"] },
      { name: "All files", extensions: ["*"] },
    ],
  });
  if (result) openPaths(Array.isArray(result) ? result : [result]);
}

// ---------- Wiring ----------

$("open-btn").addEventListener("click", () => void showOpenDialog());
$("open-kbd").textContent = shortcut;
$("empty-kbd").textContent = shortcut;

window.addEventListener("keydown", (e) => {
  if ((isMac ? e.metaKey : e.ctrlKey) && e.key.toLowerCase() === "o") {
    e.preventDefault();
    void showOpenDialog();
  }
});

// Links must never navigate the app window away.
document.addEventListener("click", (e) => {
  if ((e.target as HTMLElement).closest("a")) e.preventDefault();
});

const overlay = $("drop-overlay");
void getCurrentWebview().onDragDropEvent((event) => {
  const p = event.payload;
  if (p.type === "enter" || p.type === "over") {
    overlay.hidden = false;
  } else if (p.type === "leave") {
    overlay.hidden = true;
  } else if (p.type === "drop") {
    overlay.hidden = true;
    const gpx = p.paths.filter((x) => /\.gpx$/i.test(x));
    const other = p.paths.length - gpx.length;
    if (other > 0) {
      notice(`Skipped ${other} file${other === 1 ? "" : "s"} that ${other === 1 ? "isn't a" : "aren't"} .gpx.`);
    }
    if (gpx.length) openPaths(gpx);
  }
});

void invoke<AppInfo>("app_info").then((info) => {
  $("version").textContent = `v${info.version}`;
  if (info.data_dir_error) {
    notice(`GPX-Z can't write to its data folder, so map tiles won't be saved for offline use.`, {
      error: true,
      items: [`Folder: ${info.data_dir}`, `Reason: ${info.data_dir_error}`],
    });
  }
});

renderList();

// Files the OS asked us to open: waiting ones now, later ones as events.
void listen<string[]>("open-paths", (e) => openPaths(e.payload));
void invoke<string[]>("take_open_requests").then((paths) => {
  if (paths.length) openPaths(paths);
});
