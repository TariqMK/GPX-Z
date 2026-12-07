// Elevation profile chart drawn on a canvas. Reports the hovered point and the
// slope there, so the map can mark it. Works with the pointer and the keyboard.

/** `[distance_m, elevation_m, lat, lon]`, as sent by the Rust side. */
export type ProfilePoint = [number, number, number, number];

export interface ProfileHover {
  point: ProfilePoint;
  /** Slope in percent over about 100 m around the point, or null if too short. */
  grade: number | null;
}

const PAD = { left: 48, right: 8, top: 8, bottom: 20 };
const GRADE_WINDOW_M = 50;

export class ElevationProfile {
  private ctx: CanvasRenderingContext2D;
  private data: ProfilePoint[] = [];
  private color = "#e2572b";
  private hoverIndex: number | null = null;

  constructor(
    private canvas: HTMLCanvasElement,
    private onHover: (h: ProfileHover | null) => void,
  ) {
    this.ctx = canvas.getContext("2d")!;
    canvas.setAttribute("role", "img");
    new ResizeObserver(() => this.draw()).observe(canvas);
    window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => this.draw());
    canvas.addEventListener("mousemove", (e) => this.hoverAt(e.offsetX));
    canvas.addEventListener("mouseleave", () => this.setHover(null));
    canvas.addEventListener("blur", () => this.setHover(null));
    canvas.addEventListener("keydown", (e) => this.key(e));
  }

  setData(data: ProfilePoint[], color: string, label: string) {
    this.data = data;
    this.color = color;
    this.hoverIndex = null;
    this.canvas.setAttribute("aria-label", label);
    this.canvas.tabIndex = data.length > 1 ? 0 : -1;
    this.draw();
  }

  setColor(color: string) {
    this.color = color;
    this.draw();
  }

  private get width() {
    return this.canvas.clientWidth;
  }
  private get height() {
    return this.canvas.clientHeight;
  }

  private range() {
    let min = Infinity;
    let max = -Infinity;
    for (const p of this.data) {
      if (p[1] < min) min = p[1];
      if (p[1] > max) max = p[1];
    }
    // Keep flat tracks from filling the chart with noise.
    const span = Math.max(max - min, 20);
    const pad = span * 0.08;
    const mid = (min + max) / 2;
    return { lo: mid - span / 2 - pad, hi: mid + span / 2 + pad };
  }

  private x(dist: number, total: number) {
    const w = this.width - PAD.left - PAD.right;
    return PAD.left + (total > 0 ? (dist / total) * w : 0);
  }

  private y(ele: number, lo: number, hi: number) {
    const h = this.height - PAD.top - PAD.bottom;
    return PAD.top + h - ((ele - lo) / (hi - lo)) * h;
  }

  /** Index of the point nearest to a distance, by binary search. */
  private nearest(dist: number) {
    let lo = 0;
    let hi = this.data.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.data[mid][0] < dist) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0 && Math.abs(this.data[lo - 1][0] - dist) < Math.abs(this.data[lo][0] - dist)) lo--;
    return lo;
  }

  private hoverAt(px: number) {
    if (this.data.length < 2) return;
    const total = this.data[this.data.length - 1][0];
    const w = this.width - PAD.left - PAD.right;
    this.setHover(this.nearest(((px - PAD.left) / w) * total));
  }

  private key(e: KeyboardEvent) {
    if (this.data.length < 2) return;
    const step = Math.max(1, Math.round(this.data.length / (e.shiftKey ? 10 : 100)));
    const last = this.data.length - 1;
    const at = this.hoverIndex;
    let next: number | null;
    switch (e.key) {
      case "ArrowRight":
        next = at === null ? 0 : Math.min(last, at + step);
        break;
      case "ArrowLeft":
        next = at === null ? last : Math.max(0, at - step);
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = last;
        break;
      case "Escape":
        next = null;
        break;
      default:
        return;
    }
    e.preventDefault();
    this.setHover(next);
  }

  private grade(i: number): number | null {
    const d = this.data[i][0];
    const a = this.nearest(d - GRADE_WINDOW_M);
    const b = this.nearest(d + GRADE_WINDOW_M);
    const run = this.data[b][0] - this.data[a][0];
    if (run < 20) return null;
    return ((this.data[b][1] - this.data[a][1]) / run) * 100;
  }

  private setHover(i: number | null) {
    if (i === this.hoverIndex) return;
    this.hoverIndex = i;
    this.draw();
    this.onHover(i === null ? null : { point: this.data[i], grade: this.grade(i) });
  }

  draw() {
    const dpr = window.devicePixelRatio || 1;
    const { width: w, height: h } = this;
    if (w === 0 || h === 0) return;
    if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
    }
    const ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (this.data.length < 2) return;

    const css = getComputedStyle(document.documentElement);
    const token = (name: string) => css.getPropertyValue(name).trim();
    const muted = token("--text-3");
    const grid = token("--line");
    const ink = token("--text");
    const surface = token("--surface");
    const total = this.data[this.data.length - 1][0];
    const { lo, hi } = this.range();
    const baseY = h - PAD.bottom;

    // Grid and labels.
    ctx.font = "11px -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif";
    ctx.fillStyle = muted;
    ctx.strokeStyle = grid;
    ctx.lineWidth = 1;
    ctx.textBaseline = "middle";
    ctx.textAlign = "right";
    for (const ele of niceTicks(lo, hi, 3)) {
      const y = Math.round(this.y(ele, lo, hi)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(PAD.left, y);
      ctx.lineTo(w - PAD.right, y);
      ctx.stroke();
      ctx.fillText(`${Math.round(ele)} m`, PAD.left - 8, y);
    }
    ctx.textBaseline = "alphabetic";
    ctx.textAlign = "center";
    const ticks = niceTicks(0, total / 1000, Math.max(2, Math.floor((w - PAD.left) / 96)));
    for (const km of ticks) {
      ctx.fillText(`${trimNum(km)} km`, this.x(km * 1000, total), h - 4);
    }

    // The line, then a soft fill in the same colour beneath it.
    const path = new Path2D();
    this.data.forEach((p, i) => {
      const px = this.x(p[0], total);
      const py = this.y(p[1], lo, hi);
      if (i === 0) path.moveTo(px, py);
      else path.lineTo(px, py);
    });
    const area = new Path2D(path);
    area.lineTo(this.x(total, total), baseY);
    area.lineTo(this.x(0, total), baseY);
    area.closePath();
    const fill = ctx.createLinearGradient(0, PAD.top, 0, baseY);
    fill.addColorStop(0, withAlpha(this.color, 0.28));
    fill.addColorStop(1, withAlpha(this.color, 0.03));
    ctx.fillStyle = fill;
    ctx.fill(area);
    ctx.strokeStyle = this.color;
    ctx.lineWidth = 2;
    ctx.lineJoin = "round";
    ctx.stroke(path);

    // Start ring and end dot, as on the map.
    const first = this.data[0];
    const last = this.data[this.data.length - 1];
    dot(ctx, this.x(0, total), this.y(first[1], lo, hi), 4, surface, this.color, 2);
    dot(ctx, this.x(total, total), this.y(last[1], lo, hi), 4, this.color, surface, 2);

    // Hover marker.
    if (this.hoverIndex !== null) {
      const p = this.data[this.hoverIndex];
      const x = Math.round(this.x(p[0], total)) + 0.5;
      ctx.strokeStyle = ink;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, PAD.top);
      ctx.lineTo(x, baseY);
      ctx.stroke();
      dot(ctx, x, this.y(p[1], lo, hi), 5, this.color, surface, 2);
    }
  }
}

function dot(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, fill: string, stroke: string, sw: number) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = stroke;
  ctx.lineWidth = sw;
  ctx.stroke();
}

/** `#rrggbb` plus an alpha, as an rgba() string. */
function withAlpha(hex: string, a: number) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

/** Round tick values (1, 2 or 5 × 10ⁿ) inside [lo, hi]. */
function niceTicks(lo: number, hi: number, count: number): number[] {
  const span = hi - lo;
  if (span <= 0) return [lo];
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(v);
  return out;
}

function trimNum(n: number) {
  return Number(n.toFixed(2)).toString();
}
