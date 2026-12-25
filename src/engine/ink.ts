// Handwriting geometry shared by the reader (SVG) and the PDF export: a stroke
// is stored as flat [x, y, pressure, …] in page units and drawn as the filled
// outline perfect-freehand gives it.
import { getStroke } from "perfect-freehand";

export type InkPoint = [number, number, number];
export type InkTool = "pen" | "marker";

export const MARKER_OPACITY = 0.38;

export function toPoints(flat: number[]): InkPoint[] {
  const out: InkPoint[] = [];
  for (let i = 0; i + 2 < flat.length; i += 3) out.push([flat[i], flat[i + 1], flat[i + 2]]);
  return out;
}

/** Mouse and finger report a constant pressure; simulate it from speed instead. */
function flatPressure(pts: InkPoint[]) {
  return pts.every((p) => Math.abs(p[2] - pts[0][2]) < 0.001);
}

/** Outline polygon of a stroke (page units). `last` is false while the stroke is still being drawn. */
export function strokeOutline(pts: InkPoint[], tool: InkTool, size: number, last = true): number[][] {
  if (!pts.length) return [];
  const input = pts.length === 1 ? [pts[0], [pts[0][0] + 0.01, pts[0][1] + 0.01, pts[0][2]] as InkPoint] : pts;
  const marker = tool === "marker";
  return getStroke(input, {
    size: marker ? size : size * 1.8,
    thinning: marker ? 0 : 0.6,
    smoothing: 0.55,
    streamline: marker ? 0.6 : 0.4,
    simulatePressure: flatPressure(pts),
    start: { cap: true, taper: 0 },
    end: { cap: true, taper: 0 },
    last,
  });
}

/** The outline as an SVG path: quadratic curves through the midpoints, closed. */
export function outlineToSvg(outline: number[][]): string {
  if (outline.length < 4) return "";
  const avg = (a: number, b: number) => ((a + b) / 2).toFixed(2);
  let [a, b, c] = outline;
  let d = `M${a[0].toFixed(2)},${a[1].toFixed(2)} Q${b[0].toFixed(2)},${b[1].toFixed(2)} ${avg(b[0], c[0])},${avg(b[1], c[1])} T`;
  for (let i = 2; i < outline.length - 1; i++) {
    a = outline[i];
    b = outline[i + 1];
    d += `${avg(a[0], b[0])},${avg(a[1], b[1])} `;
  }
  return d + "Z";
}

export function strokeToPath(pts: InkPoint[], tool: InkTool, size: number, last = true): string {
  return outlineToSvg(strokeOutline(pts, tool, size, last));
}

/**
 * The same curve as `outlineToSvg`, as cubic segments [c1x, c1y, c2x, c2y, x, y]
 * after a start point (PDF has no quadratic operator).
 */
export function outlineToCubics(outline: number[][]): { start: [number, number]; curves: number[][] } | null {
  if (outline.length < 4) return null;
  const mid = (p: number[], q: number[]) => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
  const curves: number[][] = [];
  let from = [outline[0][0], outline[0][1]];
  for (let i = 1; i < outline.length - 1; i++) {
    const ctrl = outline[i];
    const to = mid(outline[i], outline[i + 1]);
    curves.push([from[0] + (2 / 3) * (ctrl[0] - from[0]), from[1] + (2 / 3) * (ctrl[1] - from[1]), to[0] + (2 / 3) * (ctrl[0] - to[0]), to[1] + (2 / 3) * (ctrl[1] - to[1]), to[0], to[1]]);
    from = to;
  }
  return { start: [outline[0][0], outline[0][1]], curves };
}
