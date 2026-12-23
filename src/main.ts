// GPX-Z main UI: opens GPX files (dialog, drag and drop, menu or the OS), draws
// them on the OpenStreetMap map, and shows the file list and an inspector with
// the selected file's figures and elevation profile. The sidebar has two tabs: Files,
// and Plan route, which holds the planner's controls (see planner.ts). The planned route
// is kept as a draft entry in `files`; the Plan route tab is open while it is selected.

import L from "leaflet";
import "leaflet/dist/leaflet.css";
import "./styles.css";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ask, open } from "@tauri-apps/plugin-dialog";
import { ElevationProfile, type ProfileHover, type ProfilePoint } from "./profile";
import { Planner, type Activity, type Kind, type PlanPoint } from "./planner";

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

interface UpdateInfo {
  current: string;
  latest: string;
  url: string;
  notes: string;
  case: "newer" | "current" | "dev" | "branch";
  headline: string;
  detail: string;
}

interface AppInfo {
  version: string;
  data_dir: string;
  log_file: string;
  data_dir_error: string | null;
}

interface Loaded {
  id: number;
  path: string;
  data: GpxFile;
  color: string;
  visible: boolean;
  layer: L.FeatureGroup;
  /** The route being planned. It has no file until it is exported. */
  draft?: boolean;
}

// Orange first: it is the route colour of the GPX-Z icon.
const COLORS = ["#e2572b", "#2563eb", "#16a34a", "#c026d3", "#0891b2", "#ca8a04", "#dc2626", "#4f46e5"];
const isMac = navigator.userAgent.includes("Mac");
const isWindows = navigator.userAgent.includes("Windows");
const shortcut = isMac ? "⌘O" : "Ctrl+O";
const planShortcut = isMac ? "⌘N" : "Ctrl+N";
const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const token = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

// ---------- Log ----------

/** Adds a line to the app's log file. Never pass typed text or map positions. */
function logEvent(message: string, level: "info" | "warning" | "error" = "info") {
  invoke("log_event", { level, message }).catch(() => {}); // A failure to log is never shown.
}
const stackOf = (e: unknown) => {
  if (!(e instanceof Error)) return String(e);
  // Safari's stack leaves out the message.
  return e.stack?.includes(e.message) ? e.stack : `${e}\n${e.stack ?? ""}`;
};
window.addEventListener("error", (e) => {
  logEvent(`Error in the window: ${e.error ? stackOf(e.error) : `${e.message} (${e.filename}:${e.lineno})`}`, "error");
});
window.addEventListener("unhandledrejection", (e) => logEvent(`Error in the window: ${stackOf(e.reason)}`, "error"));

// ---------- Map ----------

// Tiles come through the app's own protocol, which caches them in the data folder.
const tileBase = isWindows ? "http://tiles.localhost" : "tiles://localhost";
const map = L.map("map", { preferCanvas: true, worldCopyJump: true, zoomControl: false }).setView([30, 0], 2);
map.attributionControl.setPrefix(false);
L.tileLayer(`${tileBase}/{z}/{x}/{y}.png`, {
  maxZoom: 19,
  attribution: "© OpenStreetMap contributors",
}).addTo(map);
L.control.zoom({ position: "topright" }).addTo(map);
L.control.scale({ position: "bottomleft", imperial: false, maxWidth: 120 }).addTo(map);

let hoverMarker: L.CircleMarker | null = null;

// ---------- State ----------

const files: Loaded[] = [];
let selectedId: number | null = null;
/** The file to go back to when the Files tab is opened again. */
let lastFileId: number | null = null;
let nextId = 1;
let showAllDetails = false;

const selected = () => files.find((f) => f.id === selectedId) ?? null;

const profile = new ElevationProfile($<HTMLCanvasElement>("profile-canvas"), onProfileHover);

function onProfileHover(h: ProfileHover | null) {
  const readout = $("profile-readout");
  if (!h) {
    readout.hidden = true;
    hoverMarker?.remove();
    hoverMarker = null;
    return;
  }
  const [dist, ele, lat, lon] = h.point;
  const grade = h.grade === null ? "" : ` · ${Math.round(h.grade)}% grade`;
  readout.textContent = `${fmtDistance(dist)} · ${Math.round(ele)} m${grade}`;
  readout.hidden = false;
  const color = selected()?.color ?? COLORS[0];
  if (!hoverMarker) {
    hoverMarker = L.circleMarker([lat, lon], {
      radius: 6,
      color: token("--casing"),
      weight: 2,
      fillColor: color,
      fillOpacity: 1,
      interactive: false,
    }).addTo(map);
  } else {
    hoverMarker.setLatLng([lat, lon]);
  }
}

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

function fmtDate(ms: number, long: boolean) {
  const d = new Date(ms);
  const date = d.toLocaleDateString(undefined, {
    weekday: long ? "short" : undefined,
    day: "numeric",
    month: "short",
    // The short form, used in file rows, leaves out the year when it is this year.
    year: long || d.getFullYear() !== new Date().getFullYear() ? "numeric" : undefined,
  });
  if (!long) return date;
  return `${date}, ${d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}`;
}

function baseName(path: string) {
  return path.split(/[\\/]/).pop() ?? path;
}

// ---------- Drawing ----------

/** The main line of a file: track segments, or routes when it has no tracks. */
function lines(d: GpxFile): { pts: [number, number][]; route: boolean }[] {
  const t = d.tracks.flatMap((tr) => tr.segments).filter((s) => s.length > 1);
  if (t.length) return t.map((pts) => ({ pts, route: false }));
  return d.routes.filter((r) => r.points.length > 1).map((r) => ({ pts: r.points, route: true }));
}

function buildLayer(f: Loaded) {
  // A click on a file's line selects it, except while planning: then it adds a point there.
  f.layer.off("click").on("click", (e: L.LeafletMouseEvent) => {
    if (planningActive()) return;
    L.DomEvent.stopPropagation(e);
    select(f.id, false);
  });
  if (f.draft) {
    planner.draw();
    return;
  }
  f.layer.clearLayers();
  const sel = f.id === selectedId;
  const weight = sel ? 5 : 3.5;
  const casing = token("--casing");
  const all = lines(f.data);

  for (const { pts, route } of all) {
    // A casing under each line keeps it readable over any map colour.
    L.polyline(pts, { color: casing, weight: weight + 3, opacity: sel ? 0.95 : 0.7, interactive: false }).addTo(f.layer);
    L.polyline(pts, {
      color: f.color,
      weight,
      opacity: sel ? 1 : 0.85,
      dashArray: route ? "6 8" : undefined,
    }).addTo(f.layer);
  }
  // Start ring and end dot, the GPX-Z signature.
  if (all.length) {
    const start = all[0].pts[0];
    const endLine = all[all.length - 1].pts;
    const end = endLine[endLine.length - 1];
    L.circleMarker(start, { radius: 5.5, color: f.color, weight: 3, fillColor: casing, fillOpacity: 1 })
      .bindTooltip("Start", { direction: "top", offset: [0, -6] })
      .addTo(f.layer);
    L.circleMarker(end, { radius: 5.5, color: casing, weight: 2, fillColor: f.color, fillOpacity: 1 })
      .bindTooltip("Finish", { direction: "top", offset: [0, -6] })
      .addTo(f.layer);
  }
  for (const w of f.data.waypoints) {
    const m = L.circleMarker([w.lat, w.lon], {
      radius: 4.5,
      color: casing,
      weight: 2,
      fillColor: f.color,
      fillOpacity: 1,
    }).addTo(f.layer);
    if (w.name) m.bindTooltip(w.name, { direction: "top", offset: [0, -4] });
  }
}

function fitTo(layers: L.FeatureGroup[]) {
  const bounds = L.latLngBounds([]);
  for (const l of layers) {
    const b = l.getBounds();
    if (b.isValid()) bounds.extend(b);
  }
  if (bounds.isValid()) map.fitBounds(bounds, { padding: [32, 32], maxZoom: 16 });
}

// Casings and markers use the surface colour, so redraw on an appearance change.
darkQuery.addEventListener("change", () => {
  files.forEach(buildLayer);
  hoverMarker?.setStyle({ color: token("--casing") });
});

// ---------- File list ----------

const ICONS = {
  eye: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>',
  eyeOff:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 3l18 18"/><path d="M10.6 5.1A10.4 10.4 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-2.6 3.4M6.6 6.6C3.9 8.4 2 12 2 12s3.5 7 10 7c1.8 0 3.4-.5 4.8-1.3"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>',
  close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
};

/** The route glyph from the app icon, in a file's colour: start ring, Z line, end dot. */
function routeGlyph(color: string) {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 20 20");
  svg.setAttribute("class", "route-glyph");
  svg.setAttribute("aria-hidden", "true");
  svg.innerHTML =
    `<path d="M5 6 H15 L5 14 H15" stroke="${color}" stroke-width="2.4"/>` +
    `<circle cx="5" cy="6" r="2.6" fill="none" stroke="${color}" stroke-width="1.6"/>` +
    `<circle cx="15" cy="14" r="2.6" fill="${color}" stroke="none"/>`;
  return svg;
}

function renderList() {
  const list = $("file-list");
  list.replaceChildren();
  const opened = openFiles();
  $("files-empty").hidden = opened.length > 0;
  $("empty-state").hidden = opened.length > 0 || planningActive() || planner.pointCount > 0;

  for (const f of opened) {
    const li = document.createElement("li");
    li.className = "file-row";
    li.classList.toggle("selected", f.id === selectedId);
    li.classList.toggle("hidden-layer", !f.visible);

    // The glyph is the colour control: a hidden colour input covers it.
    const colourBtn = document.createElement("label");
    colourBtn.className = "colour-btn";
    colourBtn.title = "Track colour";
    const input = document.createElement("input");
    input.type = "color";
    input.value = f.color;
    input.setAttribute("aria-label", `Track colour for ${f.data.name}`);
    const glyph = routeGlyph(f.color);
    input.addEventListener("input", () => {
      f.color = input.value;
      glyph.replaceWith(routeGlyph(f.color));
      buildLayer(f);
      if (f.id === selectedId) {
        profile.setColor(f.color);
        hoverMarker?.setStyle({ fillColor: f.color });
      }
    });
    input.addEventListener("change", () => renderList());
    colourBtn.append(glyph, input);

    const text = document.createElement("button");
    text.type = "button";
    text.className = "file-text";
    text.title = f.path;
    text.setAttribute("aria-current", f.id === selectedId ? "true" : "false");
    const name = document.createElement("span");
    name.className = "file-name";
    name.textContent = f.data.name;
    const meta = document.createElement("span");
    meta.className = "file-meta";
    meta.textContent = rowMeta(f.data);
    text.append(name, meta);
    text.addEventListener("click", () => select(f.id, true));

    const eye = iconButton(f.visible ? ICONS.eye : ICONS.eyeOff, f.visible ? "Hide on map" : "Show on map");
    eye.classList.add("eye-btn");
    eye.addEventListener("click", () => toggleVisible(f));

    const close = iconButton(ICONS.close, "Close file (the file is not changed)");
    close.addEventListener("click", () => closeFile(f));

    li.append(colourBtn, text, eye, close);
    list.append(li);
  }
}

function rowMeta(d: GpxFile) {
  const parts: string[] = [];
  if (d.stats.points > 1) parts.push(fmtDistance(d.stats.distance_m));
  if (d.stats.start_time_ms !== null) parts.push(fmtDate(d.stats.start_time_ms, false));
  else if (d.waypoints.length) parts.push(`${d.waypoints.length} waypoint${d.waypoints.length === 1 ? "" : "s"}`);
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

// ---------- Inspector ----------

function definitions(target: HTMLElement, rows: [string, string][], wrap: boolean) {
  target.replaceChildren(
    ...rows.flatMap(([k, v]) => {
      const dt = document.createElement("dt");
      dt.textContent = k;
      const dd = document.createElement("dd");
      dd.textContent = v;
      if (!wrap) return [dt, dd];
      const div = document.createElement("div");
      div.append(dt, dd);
      return [div];
    }),
  );
}

function showDetails() {
  const f = selected();
  const panel = $("inspector");
  if (panel.hidden !== !f) {
    panel.hidden = !f;
    // The map gets shorter or taller; Leaflet must know before fitting bounds.
    map.invalidateSize();
  }
  if (!f) return;

  const s = f.data.stats;
  $("facts-name").textContent = f.data.name;
  $("facts-date").textContent = f.draft
    ? "Planned route, not saved"
    : s.start_time_ms === null
      ? "No date in file"
      : fmtDate(s.start_time_ms, true);

  const avg = s.moving_s && s.moving_s > 0 ? `${((s.distance_m / s.moving_s) * 3.6).toFixed(1)} km/h` : "—";
  const time = s.moving_s ?? s.duration_s;
  definitions(
    $("key-figures"),
    f.draft
      ? [
          ["Distance", fmtDistance(s.distance_m)],
          ["Points", planner.pointCount.toLocaleString()],
          ["Climb", fmtEle(s.gain_m)],
          ["Descent", fmtEle(s.loss_m)],
        ]
      : [
          ["Distance", fmtDistance(s.distance_m)],
          [s.moving_s === null ? "Duration" : "Moving time", time === null ? "—" : fmtDuration(time)],
          ["Climb", fmtEle(s.gain_m)],
          ["Avg speed", avg],
        ],
    true,
  );
  definitions(
    $("all-details"),
    [
      ["Distance", fmtDistance(s.distance_m)],
      ["Duration", s.duration_s === null ? "—" : fmtDuration(s.duration_s)],
      ["Moving time", s.moving_s === null ? "—" : fmtDuration(s.moving_s)],
      ["Avg speed", avg],
      ["Climb", fmtEle(s.gain_m)],
      ["Descent", fmtEle(s.loss_m)],
      ["Lowest point", fmtEle(s.min_ele_m)],
      ["Highest point", fmtEle(s.max_ele_m)],
      ["Points", s.points.toLocaleString()],
      ["Waypoints", f.data.waypoints.length.toLocaleString()],
    ],
    false,
  );
  applyDetailsToggle();

  const pts = f.data.profile;
  const hasProfile = pts.length > 1;
  $("profile-empty").hidden = hasProfile;
  $("profile-empty").textContent = f.draft
    ? "No heights yet. Sections that follow paths get heights."
    : "This file has no elevation data";
  const summary = $("profile-summary");
  summary.replaceChildren();
  let label = "Elevation profile: no elevation data";
  if (hasProfile) {
    let top = 0;
    pts.forEach((p, i) => {
      if (p[1] > pts[top][1]) top = i;
    });
    const strong = document.createElement("strong");
    strong.textContent = `${fmtEle(s.gain_m)} up, ${fmtEle(s.loss_m)} down`;
    const rest = document.createElement("span");
    rest.textContent = ` · highest ${Math.round(pts[top][1])} m at ${fmtDistance(pts[top][0])}`;
    summary.append(strong, rest);
    label =
      `Elevation profile. Starts at ${Math.round(pts[0][1])} m, highest ${Math.round(pts[top][1])} m ` +
      `at ${fmtDistance(pts[top][0])}, ends at ${Math.round(pts[pts.length - 1][1])} m. ` +
      `Use the arrow keys to move along it.`;
  }
  profile.setData(hasProfile ? pts : [], f.color, label);
  hoverMarker?.setStyle({ fillColor: f.color });
}

function applyDetailsToggle() {
  $("key-figures").hidden = showAllDetails;
  $("all-details").hidden = !showAllDetails;
  $("details-btn").setAttribute("aria-expanded", String(showAllDetails));
  $("details-label").textContent = showAllDetails ? "Key figures" : "All details";
}

$("details-btn").addEventListener("click", () => {
  showAllDetails = !showAllDetails;
  applyDetailsToggle();
});

function select(id: number | null, fit: boolean) {
  const prev = selected();
  if (prev && !prev.draft) lastFileId = prev.id;
  if (prev?.draft && prev.id !== id) planner.closePopup();
  selectedId = id;
  if (prev) buildLayer(prev);
  const f = selected();
  if (f) {
    if (!f.visible) toggleVisible(f, false);
    buildLayer(f);
    f.layer.bringToFront();
  }
  renderList();
  showDetails();
  updatePlanPanel();
  if (f && fit && !f.draft) fitTo([f.layer]);
}

function toggleVisible(f: Loaded, render = true) {
  f.visible = !f.visible;
  if (f.visible) f.layer.addTo(map);
  else f.layer.remove();
  if (render) renderList();
}

function closeFile(f: Loaded) {
  logEvent(`Closed ${baseName(f.path)}`);
  f.layer.remove();
  files.splice(files.indexOf(f), 1);
  if (selectedId === f.id) {
    hoverMarker?.remove();
    hoverMarker = null;
    select(openFiles().pop()?.id ?? null, false);
  } else {
    renderList();
  }
}

// ---------- Route planner ----------

const emptyData = (name: string): GpxFile => ({
  name,
  tracks: [],
  routes: [],
  waypoints: [],
  stats: {
    distance_m: 0,
    duration_s: null,
    moving_s: null,
    gain_m: null,
    loss_m: null,
    min_ele_m: null,
    max_ele_m: null,
    start_time_ms: null,
    points: 0,
  },
  profile: [],
});

/** The files in the Files tab: everything except the route being planned. */
const openFiles = () => files.filter((f) => !f.draft);
const draftFile = () => files.find((f) => f.draft) ?? null;
const planningActive = () => draftFile()?.id === selectedId && selectedId !== null;
const planName = () => planner.name.trim() || "New route";

const planner = new Planner({
  map,
  layer: () => draftFile()!.layer,
  color: () => draftFile()?.color ?? COLORS[0],
  casing: () => token("--casing"),
  active: planningActive,
  changed: (line) => void refreshDraft(line),
  failed: (message, reason) => pathNotice(message, reason),
  saved: (path, data) => draftSaved(path, data as GpxFile),
});

let previewSeq = 0;
/** Works out the planned route's figures and profile, then shows them. */
async function refreshDraft(line: PlanPoint[]) {
  const seq = ++previewSeq;
  let data = emptyData(planName());
  if (line.length) {
    try {
      data = await invoke<GpxFile>("preview_plan", { name: planName(), points: line });
    } catch (e) {
      notice("Couldn't work out the route's figures", { error: true, items: [String(e)] });
    }
  }
  const f = draftFile();
  if (seq !== previewSeq || !f) return;
  f.data = data;
  renderList();
  if (f.id === selectedId) showDetails();
  updatePlanPanel();
}

function startPlanning() {
  const existing = draftFile();
  if (existing) {
    select(existing.id, false);
    return;
  }
  logEvent("Planning a new route");
  planner.reset();
  const f: Loaded = {
    id: nextId,
    path: "",
    data: emptyData(planName()),
    color: COLORS[(nextId - 1) % COLORS.length],
    visible: true,
    layer: L.featureGroup().addTo(map),
    draft: true,
  };
  nextId++;
  files.push(f);
  ($("plan-name") as HTMLInputElement).value = planner.name;
  setPlanColour(f.color);
  select(f.id, false);
}

/** Asks before throwing away a planned route that has points. */
async function confirmDiscard() {
  if (!planner.dirty || planner.pointCount === 0) return true;
  const discard = await ask("The planned route hasn't been exported. Discard it?", {
    title: "Discard planned route",
    kind: "warning",
    okLabel: "Discard",
    cancelLabel: "Keep",
  });
  logEvent(`Asked about the unsaved route when closing: ${discard ? "discard" : "keep"}`);
  return discard;
}

/** Goes back to the Files tab. The planned route stays on the map and in its own tab. */
function showFiles() {
  if (!planningActive()) return;
  const opened = openFiles();
  select((opened.find((f) => f.id === lastFileId) ?? opened.pop())?.id ?? null, false);
}

function setPlanColour(color: string) {
  ($("plan-colour-input") as HTMLInputElement).value = color;
  $("plan-colour").querySelector("svg")?.remove();
  $("plan-colour").prepend(routeGlyph(color));
}

/** The exported route becomes an ordinary open file. */
function draftSaved(path: string, data: GpxFile) {
  const f = draftFile();
  if (!f) return;
  // The export may have replaced a file that is open: show the new version once.
  for (const other of files.filter((o) => o.path === path && o !== f)) {
    other.layer.remove();
    files.splice(files.indexOf(other), 1);
  }
  f.draft = false;
  f.path = path;
  f.data = data;
  planner.reset();
  buildLayer(f);
  select(f.id, false);
  notice(`Exported ${baseName(path)}`);
}

let lastPathNotice: HTMLElement | null = null;
/** One notice for path problems, replaced by the newest one, so failures don't pile up. */
function pathNotice(message: string, reason: string) {
  lastPathNotice?.remove();
  lastPathNotice = notice(message, {
    error: true,
    logged: true, // By the Rust side, without BRouter's own text.
    items: [reason, "That section is drawn as a straight line. Click it to try again."],
  });
}

function updatePlanPanel() {
  const active = planningActive();
  $("files-panel").hidden = active;
  $("plan-panel").hidden = !active;
  for (const [id, on] of [
    ["tab-files", !active],
    ["tab-plan", active],
  ] as const) {
    $(id).setAttribute("aria-selected", String(on));
    $(id).tabIndex = on ? 0 : -1;
  }
  map.getContainer().classList.toggle("planning", active);
  if (!active) return;
  $("mode-follow").setAttribute("aria-pressed", String(planner.mode === "follow"));
  $("mode-straight").setAttribute("aria-pressed", String(planner.mode === "straight"));
  ($("plan-activity") as HTMLSelectElement).value = planner.activity;
  ($("plan-kind") as HTMLSelectElement).value = planner.kind;
  ($("plan-undo") as HTMLButtonElement).disabled = !planner.canUndo;
  ($("plan-redo") as HTMLButtonElement).disabled = !planner.canRedo;
  ($("plan-clear") as HTMLButtonElement).disabled = planner.pointCount === 0;
  const mod = isMac ? "⌘" : "Ctrl+";
  $("plan-undo").title = `Undo (${mod}Z)`;
  $("plan-redo").title = isMac ? "Redo (⇧⌘Z)" : "Redo (Ctrl+Y)";

  const finding = planner.finding;
  const exportBtn = $("plan-export") as HTMLButtonElement;
  exportBtn.disabled = planner.pointCount < 2 || finding > 0;
  exportBtn.title =
    planner.pointCount < 2
      ? "Add at least two points first"
      : finding > 0
        ? "Wait until all paths are found"
        : "Save the route as a .gpx file";

  const n = planner.pointCount;
  const dist = draftFile()!.data.stats.distance_m;
  $("plan-summary").textContent = `${n} point${n === 1 ? "" : "s"}${n > 1 ? ` · ${fmtDistance(dist)}` : ""}`;

  // Offer to change the sections already drawn: after a mode switch, and after the first
  // straight section, where people often expect a path.
  const follow = planner.mode === "follow";
  const others = planner.otherMode;
  const switched = planner.offer && others > 0;
  const firstLine = !switched && n === 2 && !follow && others === 0;
  const offer = $("plan-offer");
  offer.hidden = !switched && !firstLine;
  offer.textContent = firstLine
    ? "Follow paths instead"
    : `Change the ${others === 1 ? "" : `${others} `}${follow ? "straight" : "path"} section${others === 1 ? "" : "s"} too`;
  offer.title = firstLine || follow ? "Finds paths with BRouter, online" : "";

  $("planner-status").textContent =
    finding > 0
      ? `Finding paths with BRouter… ${finding} left`
      : switched
        ? follow
          ? "New points will follow paths."
          : "New points will be joined by straight lines."
        : n === 0
          ? "Click the map to add the start point."
          : n === 1
            ? "Click the map to add the next point."
            : firstLine
              ? "This section is a straight line."
              : "Drag a point to move it. Right-click a point to delete it. Click a section to change it.";
}

$("tab-files").addEventListener("click", showFiles);
$("tab-plan").addEventListener("click", startPlanning);
$("tab-plan").title = `Plan a new route (${planShortcut})`;
// Arrow keys move between the two tabs, as in any tab list.
document.querySelector(".tabs")!.addEventListener("keydown", (e) => {
  const key = (e as KeyboardEvent).key;
  if (key !== "ArrowLeft" && key !== "ArrowRight") return;
  e.preventDefault();
  if (planningActive()) showFiles();
  else startPlanning();
  $(planningActive() ? "tab-plan" : "tab-files").focus();
});
$("empty-open").addEventListener("click", () => void showOpenDialog());
$("empty-plan").addEventListener("click", startPlanning);
$("plan-kbd").textContent = planShortcut;
$("plan-colour-input").addEventListener("input", (e) => {
  const f = draftFile();
  if (!f) return;
  f.color = (e.target as HTMLInputElement).value;
  setPlanColour(f.color);
  buildLayer(f);
  profile.setColor(f.color);
  hoverMarker?.setStyle({ fillColor: f.color });
});
$("plan-offer").addEventListener("click", () => {
  // The two offers both end with every section in one mode.
  planner.setAllModes(planner.offer && planner.otherMode > 0 ? planner.mode : "follow");
  logEvent(`All ${planner.pointCount - 1} sections changed to ${planner.mode}`);
  updatePlanPanel();
  $(`mode-${planner.mode}`).focus(); // The offer is gone, so keep keyboard focus nearby.
});
$("plan-name").addEventListener("input", (e) => {
  planner.name = (e.target as HTMLInputElement).value;
  planner.dirty = true;
  void refreshDraft(planner.line());
});
for (const mode of ["follow", "straight"] as const) {
  $(`mode-${mode}`).addEventListener("click", () => {
    logEvent(`Next points: ${planner.mode} → ${mode}`);
    planner.setMode(mode);
    updatePlanPanel();
  });
}
$("plan-activity").addEventListener("change", (e) => {
  const activity = (e.target as HTMLSelectElement).value as Activity;
  logEvent(`Activity: ${planner.activity} → ${activity}`);
  planner.setActivity(activity);
});
$("plan-kind").addEventListener("change", (e) => {
  planner.kind = (e.target as HTMLSelectElement).value as Kind;
});
$("plan-undo").addEventListener("click", () => planner.undo());
$("plan-redo").addEventListener("click", () => planner.redo());
$("plan-clear").addEventListener("click", () => {
  logEvent(`Cleared a planned route of ${planner.pointCount} points`);
  planner.clear();
});
$("plan-export").addEventListener("click", async () => {
  try {
    if (!(await planner.export())) logEvent("Export cancelled in the Save dialog");
  } catch (e) {
    notice("Couldn't export the route", { error: true, items: [String(e)] });
  }
});

// ---------- Notices ----------

function notice(message: string, opts: { error?: boolean; items?: string[]; logged?: boolean } = {}) {
  if (opts.error && !opts.logged) logEvent(`Shown to the user: ${[message, ...(opts.items ?? [])].join(" | ")}`, "warning");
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
  const started = performance.now();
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
        id: nextId,
        path,
        data,
        color: COLORS[(nextId - 1) % COLORS.length],
        visible: true,
        layer: L.featureGroup().addTo(map),
      };
      nextId++;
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
  logEvent(
    `Opening files ${cancelled ? "cancelled" : "finished"}: ${added.length} opened, ${failed.length} failed, ` +
      `${skipped} not tried, ${Math.round(performance.now() - started)} ms`,
  );
  if (cancelled) {
    notice(`Cancelled. Opened ${added.length} file${added.length === 1 ? "" : "s"}, ${skipped + 1} not opened.`);
  }
  if (failed.length) {
    notice(`Couldn't open ${failed.length} file${failed.length === 1 ? "" : "s"}`, { error: true, items: failed });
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

// On macOS the menu bar owns ⌘O and sends "menu-open"; elsewhere the window handles Ctrl+O.
window.addEventListener("keydown", (e) => {
  const key = e.key.toLowerCase();
  if (!isMac && e.ctrlKey && key === "o") {
    e.preventDefault();
    void showOpenDialog();
  }
  if (!isMac && e.ctrlKey && key === "n") {
    e.preventDefault();
    startPlanning();
  }
  // Planner keys, except while typing in a field.
  const typing = (e.target as HTMLElement).closest("input, select, textarea");
  if (!planningActive() || typing) return;
  const mod = isMac ? e.metaKey : e.ctrlKey;
  if (mod && key === "z") {
    e.preventDefault();
    if (e.shiftKey) planner.redo();
    else planner.undo();
  } else if (!isMac && e.ctrlKey && key === "y") {
    e.preventDefault();
    planner.redo();
  } else if (!mod && (e.key === "Backspace" || e.key === "Delete")) {
    e.preventDefault();
    planner.removeLastPoint();
  }
});
void listen("menu-open", () => void showOpenDialog());
void listen("menu-plan", startPlanning);

// Closing the window asks first when a planned route hasn't been exported.
const appWindow = getCurrentWindow();
void appWindow.onCloseRequested(async (e) => {
  if (!draftFile() || !planner.dirty || planner.pointCount === 0) return;
  e.preventDefault();
  if (await confirmDiscard()) await appWindow.destroy();
});

// Links must never navigate the app window away.
document.addEventListener("click", (e) => {
  if ((e.target as HTMLElement).closest("a:not(.leaflet-control-zoom-in):not(.leaflet-control-zoom-out)")) {
    e.preventDefault();
  }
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
    logEvent(`Dropped ${p.paths.length} files, ${other} of them not .gpx`);
    if (other > 0) {
      notice(`Skipped ${other} file${other === 1 ? "" : "s"} that ${other === 1 ? "isn't a" : "aren't"} .gpx`);
    }
    if (gpx.length) openPaths(gpx);
  }
});

// ---------- Update check ----------
// Runs only when the user selects the version. The Rust side asks GitHub once; nothing is downloaded.

const versionBtn = $<HTMLButtonElement>("version");
let versionText = "";

/** Places the version button beside the title. It sits later in the page so it isn't the first Tab stop. */
function placeVersion() {
  const title = $("app-title").getBoundingClientRect();
  const app = document.querySelector(".app")!.getBoundingClientRect();
  const btn = versionBtn.getBoundingClientRect();
  versionBtn.style.left = `${title.right - app.left + 2}px`;
  versionBtn.style.top = `${title.top - app.top + title.height / 2 - btn.height / 2 + 1}px`;
}

function setVersion(v: string) {
  versionText = v;
  versionBtn.textContent = v;
  versionBtn.setAttribute("aria-label", `Version ${v}`);
  placeVersion();
}

async function checkForUpdates() {
  if (versionBtn.disabled) return; // A check is already running.
  versionBtn.disabled = true;
  versionBtn.textContent = "checking…";
  let result: { info: UpdateInfo } | { error: string };
  try {
    result = { info: await invoke<UpdateInfo>("check_for_updates") };
  } catch (e) {
    result = { error: typeof e === "string" ? e : `The check failed: ${e}` };
  }
  versionBtn.textContent = versionText;
  versionBtn.disabled = false;

  if ("info" in result && result.info.case === "newer") {
    versionBtn.classList.add("newer");
    versionBtn.title = `${result.info.latest} is available. Click for details.`;
  }
  showUpdateResult(result);
}

function showUpdateResult(result: { info: UpdateInfo } | { error: string }) {
  const dialog = $<HTMLDialogElement>("update-dialog");
  const info = "info" in result ? result.info : null;
  const offersPage = !!info && info.case !== "current";
  dialog.classList.toggle("error", !info);
  $("update-headline").textContent = info ? info.headline : ("error" in result ? result.error : "");
  $("update-detail").textContent = info?.detail ?? "";
  $("update-detail").hidden = !info;
  $("update-notes").textContent = info?.notes ?? "";
  $("update-notes-wrap").hidden = !offersPage || !info?.notes;
  ($("update-notes-wrap") as HTMLDetailsElement).open = false;
  $("update-open").hidden = !offersPage;
  dialog.returnValue = "";
  dialog.onclose = () => {
    if (dialog.returnValue !== "open" || !info) return;
    invoke("open_release_page", { url: info.url }).catch((e) =>
      notice("Couldn't open the release page", { error: true, items: [String(e)] }),
    );
  };
  dialog.showModal();
  // The default button: Open release page when offered, otherwise Close.
  (offersPage ? $("update-open") : dialog.querySelector<HTMLButtonElement>('button[value="close"]'))!.focus();
}

versionBtn.addEventListener("click", () => void checkForUpdates());
window.addEventListener("resize", placeVersion);

// ---------- Report a Problem and View Logs ----------

let logFile = "";
const fileManager = isMac ? "Finder" : isWindows ? "File Explorer" : "the file manager";

function reportFailed(reason: unknown) {
  notice("Couldn't open the report form", { error: true, items: [String(reason)] });
}

function viewLogsFailed(reason: unknown) {
  logEvent(`View Logs failed: ${reason}`, "warning");
  $<HTMLInputElement>("logs-path").value = logFile;
  $("logs-reason").textContent = String(reason);
  $("logs-copy").textContent = "Copy Path";
  const dialog = $<HTMLDialogElement>("logs-dialog");
  if (!dialog.open) dialog.showModal();
}

$("logs-btn").title = `Show the log file in ${fileManager}`;
$("report-btn").addEventListener("click", () => void invoke("report_problem").catch(reportFailed));
$("logs-btn").addEventListener("click", () => void invoke("view_logs").catch(viewLogsFailed));
$("logs-copy").addEventListener("click", () => {
  // The web view can refuse navigator.clipboard, so copy the selected text.
  $<HTMLInputElement>("logs-path").select();
  if (document.execCommand("copy")) $("logs-copy").textContent = "Copied";
});
// The macOS Help menu runs these without the UI, and reports only failures.
void listen<string>("report-failed", (e) => reportFailed(e.payload));
void listen<string>("logs-failed", (e) => viewLogsFailed(e.payload));

void invoke<AppInfo>("app_info").then((info) => {
  logFile = info.log_file;
  logEvent(
    `Window ready: language ${navigator.language}, time zone ${Intl.DateTimeFormat().resolvedOptions().timeZone}, ` +
      `${darkQuery.matches ? "dark" : "light"} appearance, ${innerWidth} x ${innerHeight} at ${devicePixelRatio}x`,
  );
  setVersion(`v${info.version}`);
  if (info.data_dir_error) {
    notice("GPX-Z can't write to its data folder, so map tiles won't be saved for offline use", {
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
