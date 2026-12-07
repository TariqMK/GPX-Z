// Elevation profile chart drawn on a canvas. Reports the hovered point so the
// map can mark it.

/** `[distance_m, elevation_m, lat, lon]`, as sent by the Rust side. */
export type ProfilePoint = [number, number, number, number];

const PAD = { left: 44, right: 8, top: 8, bottom: 18 };

export class ElevationProfile {
  private ctx: CanvasRenderingContext2D;
  private data: ProfilePoint[] = [];
  private color = "#d64f24";
  private hoverIndex: number | null = null;

  constructor(
    private canvas: HTMLCanvasElement,
    private onHover: (p: ProfilePoint | null) => void,
  ) {
    this.ctx = canvas.getContext("2d")!;
    new ResizeObserver(() => this.draw()).observe(canvas);
    window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => this.draw());
    canvas.addEventListener("mousemove", (e) => this.hover(e.offsetX));
    canvas.addEventListener("mouseleave", () => this.setHover(null));
  }

  setData(data: ProfilePoint[], color: string) {
    this.data = data;
    this.color = color;
    this.hoverIndex = null;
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

  private hover(px: number) {
    if (this.data.length === 0) return;
    const total = this.data[this.data.length - 1][0];
    const w = this.width - PAD.left - PAD.right;
    const dist = ((px - PAD.left) / w) * total;
    // Binary search for the nearest point by distance.
    let lo = 0;
    let hi = this.data.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.data[mid][0] < dist) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0 && Math.abs(this.data[lo - 1][0] - dist) < Math.abs(this.data[lo][0] - dist)) lo--;
    this.setHover(lo);
  }

  private setHover(i: number | null) {
    if (i === this.hoverIndex) return;
    this.hoverIndex = i;
    this.draw();
    this.onHover(i === null ? null : this.data[i]);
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
    const muted = css.getPropertyValue("--muted").trim();
    const line = css.getPropertyValue("--line").trim();
    const ink = css.getPropertyValue("--ink").trim();
    const total = this.data[this.data.length - 1][0];
    const { lo, hi } = this.range();

    // Grid and labels.
    ctx.font = "11px -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif";
    ctx.fillStyle = muted;
    ctx.strokeStyle = line;
    ctx.lineWidth = 1;
    ctx.textBaseline = "middle";
    ctx.textAlign = "right";
    for (const ele of niceTicks(lo, hi, 3)) {
      const y = Math.round(this.y(ele, lo, hi)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(PAD.left, y);
      ctx.lineTo(w - PAD.right, y);
      ctx.stroke();
      ctx.fillText(`${Math.round(ele)} m`, PAD.left - 6, y);
    }
    ctx.textBaseline = "alphabetic";
    const ticks = niceTicks(0, total / 1000, Math.max(2, Math.floor((w - PAD.left) / 90)));
    ticks.forEach((km) => {
      const x = this.x(km * 1000, total);
      ctx.textAlign = "center";
      ctx.fillText(`${trimNum(km)} km`, x, h - 4);
    });

    // Area and line.
    ctx.beginPath();
    this.data.forEach((p, i) => {
      const x = this.x(p[0], total);
      const y = this.y(p[1], lo, hi);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = this.color;
    ctx.lineWidth = 1.5;
    ctx.lineJoin = "round";
    ctx.stroke();
    const baseY = h - PAD.bottom;
    ctx.lineTo(this.x(total, total), baseY);
    ctx.lineTo(this.x(0, total), baseY);
    ctx.closePath();
    ctx.globalAlpha = 0.18;
    ctx.fillStyle = this.color;
    ctx.fill();
    ctx.globalAlpha = 1;

    // Hover marker.
    if (this.hoverIndex !== null) {
      const p = this.data[this.hoverIndex];
      const x = Math.round(this.x(p[0], total)) + 0.5;
      const y = this.y(p[1], lo, hi);
      ctx.strokeStyle = ink;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, PAD.top);
      ctx.lineTo(x, baseY);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(x, y, 4, 0, Math.PI * 2);
      ctx.fillStyle = this.color;
      ctx.fill();
      ctx.strokeStyle = css.getPropertyValue("--panel").trim();
      ctx.lineWidth = 2;
      ctx.stroke();
    }
  }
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
