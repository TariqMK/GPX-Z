// Route planner: draws a new route on the map from clicked points. Each section between
// two points is a straight line or follows paths (found by BRouter through the Rust side).
// Keeps undo history, works out the figures through the GPX writer, and exports .gpx.

import L from "leaflet";
import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";

export type Mode = "follow" | "straight";
export type Activity = "hiking" | "walking" | "cycling";
export type Kind = "track" | "route";
/** `[lat, lon, elevation]`, as the Rust side reads and writes them. */
export type PlanPoint = [number, number, number | null];
type Pt = [number, number];

/** One section between two points. Its ends, mode and activity never change: an edit
 *  makes a new section, so undo history can share sections and keep paths already found. */
interface Section {
  from: Pt;
  to: Pt;
  mode: Mode;
  activity: Activity;
  path: PlanPoint[] | null;
  state: "straight" | "finding" | "found" | "failed";
  error: string | null;
}

interface Snapshot {
  points: Pt[];
  sections: Section[];
}

export interface PlannerHost {
  map: L.Map;
  /** The layer the planned route is drawn in (the draft file's layer). */
  layer: () => L.FeatureGroup;
  color: () => string;
  casing: () => string;
  /** True while the planned route is the selected file. */
  active: () => boolean;
  /** The route's geometry changed. */
  changed: (line: PlanPoint[]) => void;
  failed: (message: string, reason: string) => void;
  saved: (path: string, data: unknown) => void;
}

/** Most path requests sent to BRouter at the same time. */
const MAX_REQUESTS = 2;

export class Planner {
  name = "New route";
  mode: Mode = "straight";
  activity: Activity = "hiking";
  kind: Kind = "track";
  dirty = false;
  /** Set when the mode was just switched: offer to change the sections already drawn too.
   *  Adding a point turns the offer down. */
  offer = false;

  private points: Pt[] = [];
  private sections: Section[] = [];
  private undoStack: Snapshot[] = [];
  private redoStack: Snapshot[] = [];
  private inFlight = new Set<Section>();
  private popup: L.Popup | null = null;
  private popupWasOpen = false;

  constructor(private host: PlannerHost) {
    const map = host.map;
    // A click that only closes a popup must not also add a point.
    map.on("preclick", () => {
      this.popupWasOpen = !!this.popup && map.hasLayer(this.popup);
    });
    map.on("click", (e: L.LeafletMouseEvent) => {
      if (!host.active() || this.popupWasOpen) return;
      this.addPoint(e.latlng);
    });
  }

  get pointCount() {
    return this.points.length;
  }
  get canUndo() {
    return this.undoStack.length > 0;
  }
  get canRedo() {
    return this.redoStack.length > 0;
  }
  /** Sections still waiting for BRouter. */
  get finding() {
    return this.sections.filter((s) => s.state === "finding").length;
  }

  /** Sections that don't use the mode chosen for the next points. */
  get otherMode() {
    return this.sections.filter((s) => s.mode !== this.mode).length;
  }

  /** Starts again with an empty route. */
  reset() {
    this.points = [];
    this.sections = [];
    this.undoStack = [];
    this.redoStack = [];
    this.name = "New route";
    this.dirty = false;
    this.offer = false;
    this.closePopup();
  }

  // ---------- Editing ----------

  private section(from: Pt, to: Pt, mode: Mode): Section {
    return {
      from,
      to,
      mode,
      activity: this.activity,
      path: null,
      state: mode === "follow" ? "finding" : "straight",
      error: null,
    };
  }

  private snapshot(): Snapshot {
    return { points: [...this.points], sections: [...this.sections] };
  }

  /** Runs one change as one undo step. */
  private edit(change: () => void) {
    this.undoStack.push(this.snapshot());
    this.redoStack = [];
    change();
    this.dirty = true;
    this.update();
  }

  addPoint(ll: L.LatLng) {
    this.offer = false;
    const p: Pt = [ll.lat, ll.lng];
    this.edit(() => {
      const last = this.points[this.points.length - 1];
      if (last) this.sections.push(this.section(last, p, this.mode));
      this.points.push(p);
    });
  }

  movePoint(i: number, ll: L.LatLng) {
    const p: Pt = [ll.lat, ll.lng];
    this.edit(() => {
      this.points[i] = p;
      if (i > 0) {
        const s = this.sections[i - 1];
        this.sections[i - 1] = this.section(s.from, p, s.mode);
      }
      if (i < this.sections.length) {
        const s = this.sections[i];
        this.sections[i] = this.section(p, s.to, s.mode);
      }
    });
  }

  deletePoint(i: number) {
    this.edit(() => {
      const n = this.points.length;
      this.points.splice(i, 1);
      if (n === 1) return;
      if (i === 0) this.sections.shift();
      else if (i === n - 1) this.sections.pop();
      else {
        // Join the two sections around the point, keeping the first one's mode.
        const before = this.sections[i - 1];
        const after = this.sections[i];
        this.sections.splice(i - 1, 2, this.section(before.from, after.to, before.mode));
      }
    });
  }

  removeLastPoint() {
    if (this.points.length) this.deletePoint(this.points.length - 1);
  }

  insertPoint(sectionIndex: number, ll: L.LatLng) {
    const p: Pt = [ll.lat, ll.lng];
    this.edit(() => {
      const s = this.sections[sectionIndex];
      this.points.splice(sectionIndex + 1, 0, p);
      this.sections.splice(sectionIndex, 1, this.section(s.from, p, s.mode), this.section(p, s.to, s.mode));
    });
  }

  setSectionMode(i: number, mode: Mode) {
    this.edit(() => {
      const s = this.sections[i];
      this.sections[i] = this.section(s.from, s.to, mode);
    });
  }

  /** Chooses the mode for the next points. Sections already drawn stay as they are. */
  setMode(mode: Mode) {
    this.mode = mode;
    this.offer = true;
  }

  /** Changes every section to one mode, as one undo step. The next points use it too. */
  setAllModes(mode: Mode) {
    this.mode = mode;
    this.offer = false;
    this.edit(() => {
      this.sections = this.sections.map((s) => (s.mode === mode ? s : this.section(s.from, s.to, mode)));
    });
  }

  retry(i: number) {
    this.setSectionMode(i, "follow");
  }

  /** Changes the activity and finds new paths for every section that follows paths. */
  setActivity(a: Activity) {
    this.activity = a;
    if (!this.sections.some((s) => s.mode === "follow")) return;
    this.edit(() => {
      this.sections = this.sections.map((s) => (s.mode === "follow" ? this.section(s.from, s.to, "follow") : s));
    });
  }

  clear() {
    if (!this.points.length) return;
    this.edit(() => {
      this.points = [];
      this.sections = [];
    });
  }

  undo() {
    const prev = this.undoStack.pop();
    if (!prev) return;
    this.redoStack.push(this.snapshot());
    this.restore(prev);
  }

  redo() {
    const next = this.redoStack.pop();
    if (!next) return;
    this.undoStack.push(this.snapshot());
    this.restore(next);
  }

  private restore(s: Snapshot) {
    this.points = [...s.points];
    this.sections = [...s.sections];
    this.dirty = true;
    this.update();
  }

  // ---------- Paths ----------

  /** Asks BRouter for sections that still need a path, a few at a time. */
  private findPaths() {
    for (const s of this.sections) {
      if (this.inFlight.size >= MAX_REQUESTS) return;
      if (s.state !== "finding" || this.inFlight.has(s)) continue;
      this.inFlight.add(s);
      invoke<PlanPoint[]>("route_section", { from: s.from, to: s.to, activity: s.activity })
        .then((path) => {
          s.path = path;
          s.state = "found";
        })
        .catch((e) => {
          s.state = "failed";
          s.error = String(e);
          if (this.sections.includes(s)) this.host.failed("Couldn't find a path for a section", s.error);
        })
        .finally(() => {
          this.inFlight.delete(s);
          // Sections no longer in the route (moved, undone) are kept for redo but not redrawn.
          if (this.sections.includes(s)) this.update();
          else this.findPaths();
        });
    }
  }

  /** The whole route as one line of points. Sections without a found path are straight. */
  line(): PlanPoint[] {
    if (this.points.length === 1) return [[...this.points[0], null]];
    const out: PlanPoint[] = [];
    for (const s of this.sections) {
      const pts: PlanPoint[] = s.path ?? [
        [...s.from, null],
        [...s.to, null],
      ];
      for (const p of pts) {
        const last = out[out.length - 1];
        if (last && last[0] === p[0] && last[1] === p[1]) continue;
        out.push(p);
      }
    }
    return out;
  }

  private update() {
    this.findPaths();
    this.draw();
    this.host.changed(this.line());
  }

  // ---------- Drawing ----------

  draw() {
    const layer = this.host.layer();
    layer.clearLayers();
    const active = this.host.active();
    const color = this.host.color();
    const casing = this.host.casing();
    const weight = active ? 5 : 3.5;
    const sectionLines: L.Polyline[][] = [];

    this.sections.forEach((s, i) => {
      const pts: L.LatLngExpression[] = s.path ? s.path.map((p) => [p[0], p[1]]) : [s.from, s.to];
      const lineColor = s.state === "finding" ? token("--text-3") : s.state === "failed" ? token("--danger") : color;
      const dash = s.state === "straight" ? "1 9" : s.state === "found" ? undefined : "6 8";
      const opts = { interactive: active, bubblingMouseEvents: !active };
      const under = L.polyline(pts, { ...opts, color: casing, weight: weight + 3, opacity: 0.9, lineCap: "round" });
      const over = L.polyline(pts, { ...opts, color: lineColor, weight, dashArray: dash, lineCap: "round" });
      under.addTo(layer);
      over.addTo(layer);
      if (active) {
        for (const l of [under, over]) l.on("click", (e: L.LeafletMouseEvent) => this.openSectionPopup(i, e.latlng));
      }
      sectionLines.push([under, over]);
    });

    const n = this.points.length;
    this.points.forEach((p, i) => {
      const kind = i === 0 ? "start" : i === n - 1 ? "end" : "mid";
      if (!active && kind === "mid") return;
      const label = kind === "start" ? "Start" : kind === "end" ? "Finish" : `Point ${i + 1}`;
      const m = L.marker(p, {
        draggable: active,
        keyboard: false,
        title: active ? `${label}: drag to move, right-click to delete` : label,
        icon: L.divIcon({
          className: `plan-point ${kind}`,
          html: `<span style="--c:${color}"></span>`,
          iconSize: [16, 16],
          iconAnchor: [8, 8],
        }),
      }).addTo(layer);
      if (!active) return;
      // While dragging, the sections either side follow as straight lines.
      m.on("drag", () => {
        const at = m.getLatLng();
        if (i > 0) sectionLines[i - 1].forEach((l) => l.setLatLngs([this.points[i - 1], at]));
        if (i < this.sections.length) sectionLines[i].forEach((l) => l.setLatLngs([at, this.points[i + 1]]));
      });
      m.on("dragend", () => this.movePoint(i, m.getLatLng()));
      m.on("contextmenu", (e: L.LeafletMouseEvent) => {
        L.DomEvent.preventDefault(e.originalEvent);
        this.deletePoint(i);
      });
    });
  }

  closePopup() {
    this.popup?.remove();
    this.popup = null;
  }

  private openSectionPopup(i: number, at: L.LatLng) {
    const s = this.sections[i];
    const box = document.createElement("div");
    box.className = "section-popup";

    const title = document.createElement("p");
    title.className = "section-popup-title";
    title.textContent = `Section ${i + 1} of ${this.sections.length}`;
    box.append(title);

    const seg = document.createElement("div");
    seg.className = "segmented";
    seg.setAttribute("role", "group");
    seg.setAttribute("aria-label", "Section mode");
    for (const [mode, text] of [
      ["follow", "Follow paths"],
      ["straight", "Straight line"],
    ] as [Mode, string][]) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = text;
      b.setAttribute("aria-pressed", String(s.mode === mode));
      b.addEventListener("click", () => {
        this.closePopup();
        if (s.mode !== mode) this.setSectionMode(i, mode);
      });
      seg.append(b);
    }
    box.append(seg);

    if (s.state === "failed") {
      const err = document.createElement("p");
      err.className = "section-popup-error";
      err.textContent = s.error;
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "btn small";
      retry.textContent = "Try again";
      retry.addEventListener("click", () => {
        this.closePopup();
        this.retry(i);
      });
      box.append(err, retry);
    }

    const add = document.createElement("button");
    add.type = "button";
    add.className = "btn small";
    add.textContent = "Add point here";
    add.addEventListener("click", () => {
      this.closePopup();
      this.insertPoint(i, at);
    });
    box.append(add);

    this.closePopup();
    this.popup = L.popup({ closeButton: false, autoPanPadding: [24, 24], className: "plan-popup" })
      .setLatLng(at)
      .setContent(box)
      .openOn(this.host.map);
  }

  // ---------- Export ----------

  /** Asks where to save, then writes the route. Returns false if nothing was saved. */
  async export(): Promise<boolean> {
    const name = this.name.trim() || "New route";
    const chosen = await save({
      title: "Export route as GPX",
      defaultPath: `${name.replace(/[\\/:*?"<>|]/g, "-")}.gpx`,
      filters: [{ name: "GPX files", extensions: ["gpx"] }],
    });
    if (!chosen) return false;
    // Some systems don't add the extension. Then the dialog never asked about that
    // exact file, so the Rust side refuses to replace one with that name.
    const hasExt = /\.gpx$/i.test(chosen);
    const path = hasExt ? chosen : `${chosen}.gpx`;
    const data = await invoke("save_gpx", {
      path,
      name,
      points: this.line(),
      kind: this.kind,
      replace: hasExt,
    });
    this.dirty = false;
    this.host.saved(path, data);
    return true;
  }
}

function token(name: string) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}
