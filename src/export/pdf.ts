// PDF export. The translated page is the original page itself: the English
// sentences of every translated block are taken out of the page's content
// stream and the translation is set into the same place with an embedded
// Traditional Chinese font. Figures, rules, tables, formulas, page numbers and
// anything that was not translated stay exactly as they were.
//
// Pure (pdf-lib + fontkit): runs in the browser and in `npm test`.
import fontkit from "@pdf-lib/fontkit";
import { PDFArray, PDFContentStream, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFRef, type PDFFont, type PDFPage, type PDFStream, decodePDFRawStream } from "pdf-lib";
import { type InkSpan, layoutBoxes } from "../engine/boxes";
import { rectsForRange } from "../engine/geometry";
import { MARKER_OPACITY, outlineToCubics, strokeOutline, toPoints } from "../engine/ink";
import type { Block, DocModel, Rect } from "../engine/types";
import type { Explanation, Highlight, InkStroke } from "../lib/db";
import { type Matrix, type Shown, stripText } from "./content";
import { fontLookup } from "./pdfFonts";
import type { Subsetter } from "./subset";
import { type Advance, type Atom, type Line, atomize, breakLines, fitText, lineEnd, xAt } from "./textLayout";

export type ExportLayout = "tgt" | "src" | "both";

export interface ExportOptions {
  layout: ExportLayout;
  /** The reader's own highlights and comments. */
  mine: boolean;
  /** AI highlights by category. */
  auto: boolean;
  /** Handwriting. */
  ink: boolean;
  colorScheme?: "basic" | "deep" | "stroke";
  /** Page indices to export, in order. All pages when absent. */
  pages?: number[];
  /** Pages whose translated blocks must be painted over as well (set after a check found leftovers). */
  coverPages?: Set<number>;
  title?: string;
}

/** Fonts as embedded in one document. */
export type Embedded = Record<"regular" | "bold", { font: PDFFont; glyphs: (ch: string) => string } | null>;

/** Embeds the subset of each face that was actually used. Call after all text has been measured. */
export async function embedFaces(doc: PDFDocument, fonts: { regular: Uint8Array; bold: Uint8Array }, faces: Record<"regular" | "bold", Face>, subsetter: Subsetter): Promise<Embedded> {
  doc.registerFontkit(fontkit);
  const embed = async (which: "regular" | "bold") => {
    const face = faces[which];
    if (!face.used.size) return null;
    const bytes = subsetter.subset(fonts[which], face.used);
    const font = await doc.embedFont(bytes, { subset: false, customName: which === "bold" ? "PaperSunshineTC-Bold" : "PaperSunshineTC" });
    const cache = new Map<string, string>();
    const glyphs = (ch: string) => {
      let h = cache.get(ch);
      if (h === undefined) {
        h = font.encodeText(face.safe(ch)).toString().slice(1, -1);
        cache.set(ch, h);
      }
      return h;
    };
    return { font, glyphs };
  };
  return { regular: await embed("regular"), bold: await embed("bold") };
}

export interface ExportInput {
  pdf: Uint8Array;
  model: DocModel;
  /** Translation per sentence id. */
  translations: Map<string, string>;
  highlights: Highlight[];
  explanations?: Explanation[];
  /** Category of each auto-highlighted sentence. */
  cats: Map<string, string>;
  catColor(key: string): string;
  hlColor(key: string): string;
  ink: InkStroke[];
  fonts: { regular: Uint8Array; bold: Uint8Array };
  subsetter: Subsetter;
  /** Paper colour behind a block (hex), sampled from the rendered page. White when absent. */
  paper?: Map<string, string>;
  /** Where the printed text of a block really is, per page (scans). */
  inkSpans?: Map<number, Map<string, InkSpan>>;
  /** Pages known to be images of text (scans). */
  scanPages?: Set<number>;
  /** Pages added at the end (highlight notes). `measure` registers their text before the fonts are cut down. */
  appendix?: { measure(faces: Record<"regular" | "bold", Face>): void; draw(doc: PDFDocument, fonts: Embedded, faces: Record<"regular" | "bold", Face>): void };
  options: ExportOptions;
  onProgress?(done: number, total: number): void;
}

/** One block as it was drawn, for the leftover check. */
export interface DrawnBlock {
  id: string;
  page: number;
  /** Position in the output file (page index and x offset in model units). */
  outPage: number;
  dx: number;
  box: Rect;
  text: string;
  covered: boolean;
  size: number;
  sourceSize: number;
}

export interface ExportReport {
  pagesIn: number;
  pagesOut: number;
  /** Text blocks replaced by their translation. */
  translated: number;
  /** Blocks left as they are because their translation equals the source (references, names, formulas). */
  kept: number;
  /** Blocks that have no translation yet. */
  untranslated: number;
  /** Translated blocks that were also painted over (scans, text that could not be removed). */
  covered: number;
  /** Blocks whose type had to shrink below 80% of the original size. */
  shrunk: number;
  /** Blocks whose text did not fit even at the smallest size. */
  overflow: number;
  sentences: number;
  /** Sentences inside translated blocks that still show the original text. */
  missingSentences: number;
  /** Original strings removed from the pages. */
  removed: number;
  /** Characters the font cannot show. */
  missingGlyphs: string[];
  drawn: DrawnBlock[];
  /** Per exported page: where original text was taken out (model units), for the leftover check. */
  zones: { page: number; outPage: number; dx: number; rects: Rect[] }[];
}

export class EncryptedPdfError extends Error {
  constructor() {
    super("這份 PDF 有加密保護，無法直接改寫頁面內容");
    this.name = "EncryptedPdfError";
  }
}

const N = (s: string) => PDFName.of(s);
const GAP = 8; // between the two pages of a side-by-side spread (page units)

// ------------------------------------------------------------ helpers ----

export const f2 = (v: number) => {
  const s = v.toFixed(3);
  return s.replace(/\.?0+$/, "") || "0";
};

function hexRgb(hex: string): [number, number, number] {
  const m = /^rgba?\((\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(hex);
  if (m) return [Number(m[1]) / 255, Number(m[2]) / 255, Number(m[3]) / 255];
  const h = hex.replace("#", "");
  const n = Number.parseInt(h.length === 3 ? h.replace(/(.)/g, "$1$1") : h.slice(0, 6), 16);
  return Number.isNaN(n) ? [1, 1, 1] : [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
export const rgbOp = (hex: string, stroke = false) => `${hexRgb(hex).map(f2).join(" ")} ${stroke ? "RG" : "rg"}`;

function invert(m: Matrix): Matrix {
  const det = m[0] * m[3] - m[1] * m[2] || 1;
  return [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det, (m[2] * m[5] - m[3] * m[4]) / det, (m[1] * m[4] - m[0] * m[5]) / det];
}

/** How a page's user space relates to the model (pdf.js viewport at scale 1, origin top-left). */
interface View {
  w: number; // model width
  h: number; // model height
  box: [number, number, number, number];
  /** Model frame with y pointing up (a = u, b = h - v) to user space. */
  ctm: Matrix;
  toModel(x: number, y: number): [number, number];
}

function viewOf(page: PDFPage): View {
  const media = page.getMediaBox();
  const crop = page.getCropBox();
  let x0 = Math.max(media.x, crop.x);
  let y0 = Math.max(media.y, crop.y);
  let x1 = Math.min(media.x + media.width, crop.x + crop.width);
  let y1 = Math.min(media.y + media.height, crop.y + crop.height);
  if (x1 - x0 <= 0 || y1 - y0 <= 0) [x0, y0, x1, y1] = [media.x, media.y, media.x + media.width, media.y + media.height];
  const rot = (((page.getRotation().angle % 360) + 360) % 360) as 0 | 90 | 180 | 270;
  const W = x1 - x0;
  const H = y1 - y0;
  const box: [number, number, number, number] = [x0, y0, x1, y1];
  if (rot === 90) return { w: H, h: W, box, ctm: [0, 1, -1, 0, x0 + W, y0], toModel: (x, y) => [y - y0, x - x0] };
  if (rot === 180) return { w: W, h: H, box, ctm: [-1, 0, 0, -1, x1, y1], toModel: (x, y) => [x1 - x, y - y0] };
  if (rot === 270) return { w: H, h: W, box, ctm: [0, -1, 1, 0, x0, y1], toModel: (x, y) => [y1 - y, x1 - x] };
  return { w: W, h: H, box, ctm: [1, 0, 0, 1, x0, y0], toModel: (x, y) => [x - x0, y1 - y] };
}

function pageContent(page: PDFPage): Uint8Array {
  const ctx = page.doc.context;
  const contents = page.node.Contents();
  const streams: PDFStream[] = [];
  if (contents instanceof PDFArray) {
    for (let i = 0; i < contents.size(); i++) {
      const s = ctx.lookup(contents.get(i));
      if (s) streams.push(s as PDFStream);
    }
  } else if (contents) streams.push(contents as PDFStream);
  const parts: Uint8Array[] = [];
  for (const s of streams) {
    if (s instanceof PDFRawStream) parts.push(decodePDFRawStream(s).decode());
    else if (s instanceof PDFContentStream) parts.push(s.getUnencodedContents());
  }
  let len = 0;
  for (const p of parts) len += p.length + 1;
  const out = new Uint8Array(len);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
    out[o++] = 10;
  }
  return out;
}

/**
 * Operators that paint a page's annotations (form fields, stamps, highlights made in
 * other apps) from their appearance streams. A page placed inside another page loses
 * its annotations, so the side-by-side layout draws them into the content instead.
 */
function annotationOps(page: PDFPage): string {
  const ctx = page.doc.context;
  const annots = page.node.Annots();
  if (!annots) return "";
  const nums = (a: PDFArray | undefined) => (a ? a.asArray().map((o) => (ctx.lookup(o) instanceof PDFNumber ? (ctx.lookup(o) as PDFNumber).asNumber() : 0)) : []);
  const ops: string[] = [];
  for (let i = 0; i < annots.size(); i++) {
    try {
      const a = ctx.lookup(annots.get(i));
      if (!(a instanceof PDFDict)) continue;
      const sub = a.get(N("Subtype"))?.toString();
      if (sub === "/Link" || sub === "/Popup") continue;
      const flags = a.lookupMaybe(N("F"), PDFNumber)?.asNumber() ?? 0;
      if (flags & 2 || flags & 32) continue; // hidden, no view
      const ap = a.lookupMaybe(N("AP"), PDFDict);
      let normal = ap?.get(N("N"));
      let target = normal ? ctx.lookup(normal) : undefined;
      if (target instanceof PDFDict) {
        // one appearance per state (check boxes): take the current one
        const state = a.get(N("AS"));
        normal = state instanceof PDFName ? target.get(state) : undefined;
        target = normal ? ctx.lookup(normal) : undefined;
      }
      if (!(normal instanceof PDFRef) || !target || !("dict" in target)) continue;
      const form = (target as PDFStream).dict;
      const rect = nums(a.lookupMaybe(N("Rect"), PDFArray));
      const bbox = nums(form.lookupMaybe(N("BBox"), PDFArray));
      if (rect.length < 4 || bbox.length < 4) continue;
      const m = nums(form.lookupMaybe(N("Matrix"), PDFArray));
      const fm: Matrix = m.length === 6 ? (m as Matrix) : [1, 0, 0, 1, 0, 0];
      const xs: number[] = [];
      const ys: number[] = [];
      for (const [x, y] of [
        [bbox[0], bbox[1]],
        [bbox[2], bbox[1]],
        [bbox[0], bbox[3]],
        [bbox[2], bbox[3]],
      ]) {
        xs.push(fm[0] * x + fm[2] * y + fm[4]);
        ys.push(fm[1] * x + fm[3] * y + fm[5]);
      }
      const bx = Math.min(...xs);
      const by = Math.min(...ys);
      const bw = Math.max(...xs) - bx;
      const bh = Math.max(...ys) - by;
      const rx = Math.min(rect[0], rect[2]);
      const ry = Math.min(rect[1], rect[3]);
      const rw = Math.abs(rect[2] - rect[0]);
      const rh = Math.abs(rect[3] - rect[1]);
      if (bw <= 0 || bh <= 0 || rw <= 0 || rh <= 0) continue;
      const sx = rw / bw;
      const sy = rh / bh;
      const key = page.node.newXObject("PSap", normal).toString();
      ops.push(`q ${f2(sx)} 0 0 ${f2(sy)} ${f2(rx - bx * sx)} ${f2(ry - by * sy)} cm ${key} Do Q`);
    } catch {
      /* an annotation that cannot be read is left out */
    }
  }
  return ops.length ? `${ops.join("\n")}\n` : "";
}

const ascii = (s: string) => {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 255;
  return out;
};

function concat(parts: Uint8Array[]) {
  let len = 0;
  for (const p of parts) len += p.length;
  const out = new Uint8Array(len);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

// --------------------------------------------------------------- type ----

export interface Face {
  adv: Advance;
  ascent: number;
  descent: number;
  used: Set<number>;
  /** The character to draw for `ch` (itself, or a stand-in the font has). */
  safe(ch: string): string;
}

interface FkFont {
  unitsPerEm: number;
  ascent: number;
  descent: number;
  hasGlyphForCodePoint(cp: number): boolean;
  glyphForCodePoint(cp: number): { advanceWidth: number };
}

const STAND_IN: Record<string, string> = { "\u2212": "-", "\u2010": "-", "\u2011": "-", "\u2012": "-", "\u2013": "-", "\u2032": "'", "\u2033": '"', "\u00a0": " ", "\u2009": " ", "\u202f": " ", "\u2003": " ", "\u2002": " " };

export function makeFace(bytes: Uint8Array, missing: Set<string>): Face {
  const font = (fontkit as unknown as { create(b: Uint8Array): FkFont }).create(bytes);
  const widths = new Map<string, number>();
  const safeMap = new Map<string, string>();
  const used = new Set<number>();
  const safe = (ch: string) => {
    let s = safeMap.get(ch);
    if (s !== undefined) return s;
    const cp = ch.codePointAt(0)!;
    if (font.hasGlyphForCodePoint(cp)) s = ch;
    else {
      const alt = STAND_IN[ch] ?? ch.normalize("NFKD");
      const first = Array.from(alt)[0];
      if (first && first !== ch && font.hasGlyphForCodePoint(first.codePointAt(0)!)) s = first;
      else {
        missing.add(ch);
        s = font.hasGlyphForCodePoint(0x25a1) ? "\u25a1" : "?";
      }
    }
    safeMap.set(ch, s);
    return s;
  };
  const adv: Advance = (ch) => {
    let w = widths.get(ch);
    if (w === undefined) {
      const s = safe(ch);
      w = font.glyphForCodePoint(s.codePointAt(0)!).advanceWidth / font.unitsPerEm;
      widths.set(ch, w);
    }
    return w;
  };
  return { adv, ascent: font.ascent / font.unitsPerEm, descent: -font.descent / font.unitsPerEm, used, safe };
}

/** Whitespace of any kind becomes a plain space, one for one, so offsets into the translation stay valid. */
export const tidy = (text: string) => text.replace(/[\t\n\r\u00a0\u2000-\u200a\u202f\u205f\u3000]/g, " ").replace(/[\u200b-\u200d\u2060\ufeff\u00ad]/g, " ");

const normText = (s: string) => s.replace(/\s+/g, " ").trim();

interface SentSpan {
  sid: string;
  a: number;
  b: number;
  /** Offset of the translation string inside the block text (for highlights drawn on the translation). */
  translated: boolean;
}

interface Plan {
  block: Block;
  page: number;
  box: Rect;
  text: string;
  spans: SentSpan[];
  face: "regular" | "bold";
  atoms: Atom[];
  size: number;
  lines: Line[];
  lineFactor: number;
  align: "left" | "center";
  top: number; // top of the first line box (model units)
  overflow: boolean;
  indent: number;
  justify: boolean;
}

function planBlock(block: Block, page: number, box: Rect, model: DocModel, translations: Map<string, string>, faces: Record<"regular" | "bold", Face>): Plan {
  let text = "";
  const spans: SentSpan[] = [];
  for (const sid of block.sids) {
    const src = model.sentences[sid]?.text ?? "";
    const t = translations.get(sid);
    const piece = tidy(t ?? src);
    if (text && /[A-Za-z0-9,.;:!?)\]]$/.test(text) && /^[A-Za-z0-9(\[]/.test(piece)) text += " ";
    spans.push({ sid, a: text.length, b: text.length + piece.length, translated: t !== undefined });
    text += piece;
  }
  const which = block.kind === "heading" ? "bold" : "regular";
  const face = faces[which];
  const atoms = atomize(text, face.adv);
  const pad = block.fs * 0.2;
  const width = box[2] - box[0];
  const height = box[3] - box[1] - pad;
  const lineFactor = block.nl > 1 ? Math.min(1.65, Math.max(1.18, block.lh / block.fs)) : 1.15;
  const maxSize = block.fs * (block.kind === "heading" ? 1 : 0.98);
  const align = block.kind === "label" || (block.centered && block.kind !== "para") ? "center" : "left";
  // First-line indent as in the source: the paragraph starts in this block, to the right of its left edge.
  let indent = 0;
  const firstSid = block.sids[0];
  const first = firstSid ? model.sentences[firstSid]?.pieces[0] : undefined;
  if (block.kind === "para" && block.nl > 1 && first && first.p === page && first.s === 0 && Math.abs(first.r[1] - block.r[1]) < block.fs) {
    const d = first.r[0] - block.r[0];
    if (d > block.fs * 0.7 && d < block.fs * 4) indent = d;
  }
  const justify = block.kind === "para" && block.nl > 1;
  const fit = fitText(atoms, face.adv, width, height, maxSize, lineFactor, { indent, justify });
  for (const a of atoms) for (const ch of a.text) face.used.add(face.safe(ch).codePointAt(0)!);
  return { block, page, box, text, spans, face: which, atoms, size: fit.size, lines: fit.lines, lineFactor, align, top: box[1] + pad * 0.5, overflow: fit.overflow, indent, justify };
}

/** Rects (model units) of the block-text range [a, b) in a planned block. */
function planRects(pl: Plan, a: number, b: number, adv: Advance): Rect[] {
  const out: Rect[] = [];
  const width = pl.box[2] - pl.box[0];
  pl.lines.forEach((line, k) => {
    const ls = line.atoms[0].i;
    const le = lineEnd(line);
    const s = Math.max(a, ls);
    const e = Math.min(b, le);
    if (s >= e) return;
    const shift = pl.align === "center" ? Math.max(0, (width - line.width * pl.size) / 2) : 0;
    const x0 = xAt(line, s, adv);
    const x1 = xAt(line, e, adv);
    if (x0 === null || x1 === null || x1 <= x0) return;
    const lineTop = pl.top + k * pl.lineFactor * pl.size;
    const h = Math.min(pl.lineFactor, 1.3) * pl.size;
    const y0 = lineTop + (pl.lineFactor * pl.size - h) / 2;
    out.push([pl.box[0] + shift + x0 * pl.size, y0, pl.box[0] + shift + x1 * pl.size, y0 + h]);
  });
  return out;
}

// ------------------------------------------------------------ drawing ----

/** Collects operators for one page overlay, in the model frame with y up. */
class Overlay {
  ops: string[] = [];
  private states = new Map<string, string>();
  constructor(
    readonly page: PDFPage,
    readonly h: number,
  ) {}

  private gs(alpha: number, multiply: boolean) {
    const key = `${alpha.toFixed(2)}${multiply ? "m" : ""}`;
    let name = this.states.get(key);
    if (!name) {
      const dict = this.page.doc.context.obj(multiply ? { Type: "ExtGState", ca: alpha, CA: alpha, BM: "Multiply" } : { Type: "ExtGState", ca: alpha, CA: alpha });
      name = this.page.node.newExtGState("PSgs", dict).toString();
      this.states.set(key, name);
    }
    return name;
  }

  fill(r: Rect, hex: string, alpha = 1, multiply = false) {
    const w = r[2] - r[0];
    const h = r[3] - r[1];
    if (w <= 0 || h <= 0) return;
    this.ops.push(`q ${alpha < 1 || multiply ? `${this.gs(alpha, multiply)} gs ` : ""}${rgbOp(hex)} ${f2(r[0])} ${f2(this.h - r[3])} ${f2(w)} ${f2(h)} re f Q`);
  }

  /** A line along the bottom of a rect. */
  underline(r: Rect, hex: string, alpha: number, width: number, dash?: "dashed" | "dotted") {
    const y = this.h - r[3] + width / 2;
    const d = dash === "dashed" ? "[3 2] 0 d " : dash === "dotted" ? "[0.1 2] 0 d 1 J " : "";
    this.ops.push(`q ${this.gs(alpha, false)} gs ${rgbOp(hex, true)} ${f2(width)} w ${d}${f2(r[0])} ${f2(y)} m ${f2(r[2])} ${f2(y)} l S Q`);
  }

  stroke(s: InkStroke, faint: boolean) {
    const c = outlineToCubics(strokeOutline(toPoints(s.pts), s.tool, s.size));
    if (!c) return;
    const marker = s.tool === "marker";
    const alpha = marker ? (faint ? 0.16 : MARKER_OPACITY) : faint ? 0.28 : 1;
    const y = (v: number) => f2(this.h - v);
    let d = `${f2(c.start[0])} ${y(c.start[1])} m `;
    for (const k of c.curves) d += `${f2(k[0])} ${y(k[1])} ${f2(k[2])} ${y(k[3])} ${f2(k[4])} ${y(k[5])} c `;
    this.ops.push(`q ${alpha < 1 || marker ? `${this.gs(alpha, marker)} gs ` : ""}${rgbOp(s.color)} ${d}h f Q`);
  }

  text(pl: Plan, font: PDFFont, fontKey: string, face: Face, glyphs: (ch: string) => string) {
    const width = pl.box[2] - pl.box[0];
    const out: string[] = [`BT 0 g 0 Tr ${fontKey} ${f2(pl.size)} Tf`];
    pl.lines.forEach((line, k) => {
      const shift = pl.align === "center" ? Math.max(0, (width - line.width * pl.size) / 2) : 0;
      const lineTop = pl.top + k * pl.lineFactor * pl.size;
      const baseline = lineTop + ((pl.lineFactor - (face.ascent + face.descent)) / 2 + face.ascent) * pl.size;
      const x = pl.box[0] + shift + line.xs[0] * pl.size;
      let tj = "";
      let run = "";
      line.atoms.forEach((a, i) => {
        for (const ch of a.text) run += glyphs(ch);
        const next = line.xs[i + 1];
        if (next === undefined) return;
        const gap = next - (line.xs[i] + a.w);
        if (Math.abs(gap) > 1e-4) {
          tj += `<${run}>${f2(-gap * 1000)}`;
          run = "";
        }
      });
      if (run) tj += `<${run}>`;
      out.push(`1 0 0 1 ${f2(x)} ${f2(this.h - baseline)} Tm [${tj}] TJ`);
    });
    out.push("ET");
    this.ops.push(out.join("\n"));
    void font;
  }

  /** Wraps everything in the page's view transform. */
  bytes(view: View) {
    if (!this.ops.length) return "";
    return `q ${view.ctm.map(f2).join(" ")} cm\n${this.ops.join("\n")}\nQ\n`;
  }
}

// --------------------------------------------------------------- main ----

interface PageWork {
  index: number;
  plans: Plan[];
}

export async function exportPdf(input: ExportInput): Promise<{ bytes: Uint8Array; report: ExportReport }> {
  const { model, translations, options } = input;
  const pages = [...new Set(options.pages ?? model.pages.map((_, i) => i))].filter((i) => i >= 0 && i < model.pages.length).sort((a, b) => a - b);
  const missing = new Set<string>();
  // the plain source layout sets no text of its own: no font file is needed then
  const idle: Face = { adv: () => 0.5, ascent: 0.9, descent: 0.2, used: new Set(), safe: (ch) => ch };
  const faces = options.layout !== "src" || input.appendix ? { regular: makeFace(input.fonts.regular, missing), bold: makeFace(input.fonts.bold, missing) } : { regular: idle, bold: idle };
  const report: ExportReport = { pagesIn: model.pages.length, pagesOut: pages.length, translated: 0, kept: 0, untranslated: 0, covered: 0, shrunk: 0, overflow: 0, sentences: 0, missingSentences: 0, removed: 0, missingGlyphs: [], drawn: [], zones: [] };
  const wantTgt = options.layout !== "src";

  // 1. Plan every translated block (text, lines, size) so the fonts can be cut down to what is used.
  //    `redrawn` covers the whole paper: a sentence that starts on one page and ends on the next
  //    is shown in full where it starts, so its tail has to leave the other page too.
  const work: PageWork[] = [];
  const redrawn = new Set<string>();
  if (wantTgt) {
    const selected = new Set(pages);
    for (const info of model.pages) {
      const index = info.i;
      const blocks = info.blocks.filter((b) => b.kind !== "skip");
      const boxes = selected.has(index) ? layoutBoxes(blocks, input.inkSpans?.get(index), info.w, info.h) : null;
      const plans: Plan[] = [];
      for (const b of blocks) {
        if (!b.sids.length) continue;
        let changed = false;
        let have = 0;
        for (const sid of b.sids) {
          const t = translations.get(sid);
          if (t === undefined) continue;
          have++;
          if (normText(t) !== normText(model.sentences[sid]?.text ?? "")) changed = true;
        }
        if (changed) for (const sid of b.sids) redrawn.add(sid);
        if (!boxes) continue;
        if (!have) {
          report.untranslated++;
          continue;
        }
        if (!changed) {
          report.kept++;
          continue;
        }
        const pl = planBlock(b, index, boxes.get(b.id) ?? b.r, model, translations, faces);
        plans.push(pl);
        report.translated++;
        report.sentences += b.sids.length;
        report.missingSentences += b.sids.length - have;
      }
      if (boxes) work.push({ index, plans });
    }
    work.sort((a, b) => pages.indexOf(a.index) - pages.indexOf(b.index));
    // One size for running text: paragraphs set in the same source size share the size most of
    // them fit at, instead of each paragraph having a slightly different one. A paragraph that
    // needs less keeps its own smaller size.
    const groups = new Map<number, Plan[]>();
    for (const w of work) for (const pl of w.plans) if (pl.block.kind === "para" && pl.block.nl > 1) groups.set(Math.round(pl.block.fs * 2), [...(groups.get(Math.round(pl.block.fs * 2)) ?? []), pl]);
    for (const list of groups.values()) {
      if (list.length < 3) continue;
      const sizes = list.map((pl) => pl.size).sort((a, b) => a - b);
      const common = sizes[Math.floor(sizes.length * 0.25)];
      for (const pl of list) {
        if (pl.size <= common + 0.01) continue;
        pl.size = common;
        pl.lines = breakLines(pl.atoms, faces[pl.face].adv, (pl.box[2] - pl.box[0]) / common, pl.indent / common, pl.justify);
      }
    }
    for (const w of work) {
      for (const pl of w.plans) {
        if (pl.overflow) report.overflow++;
        else if (pl.size < pl.block.fs * 0.8) report.shrunk++;
      }
    }
  }
  report.missingGlyphs = [...missing];

  // 2. Documents. The translated pages are edited in place in `tgt`; `src` stays the original (plus marks).
  const load = async () => {
    const doc = await PDFDocument.load(input.pdf, { updateMetadata: false, ignoreEncryption: true });
    if (doc.isEncrypted) throw new EncryptedPdfError();
    return doc;
  };
  const tgtDoc = wantTgt ? await load() : null;
  const srcDoc = options.layout !== "tgt" ? await load() : null;

  input.appendix?.measure(faces);
  report.missingGlyphs = [...missing];
  let fontKeys: Embedded = { regular: null, bold: null };
  if (tgtDoc) fontKeys = await embedFaces(tgtDoc, input.fonts, faces, input.subsetter);

  const hlBySid = new Map<string, Highlight[]>();
  for (const h of input.highlights) if (!h.deleted) for (const r of h.ranges) hlBySid.set(r.sid, [...(hlBySid.get(r.sid) ?? []), h]);
  const exBySid = new Map<string, Explanation[]>();
  for (const e of input.explanations ?? []) if (!e.deleted) for (const r of e.ranges ?? []) exBySid.set(r.sid, [...(exBySid.get(r.sid) ?? []), e]);
  const scheme = options.colorScheme ?? "basic";
  const byPage = new Map<number, Set<string>>();
  for (const sid of model.order) for (const pc of model.sentences[sid].pieces) byPage.set(pc.p, (byPage.get(pc.p) ?? new Set()).add(sid));
  const piecesOn = (index: number) => byPage.get(index) ?? new Set<string>();

  /** Marks on the original text (source page, or sentences of the translated page that were left alone). */
  const sourceMarks = (ov: Overlay, index: number, only?: (sid: string) => boolean, multiply = true) => {
    for (const sid of piecesOn(index)) {
      if (only && !only(sid)) continue;
      const s = model.sentences[sid];
      const cat = input.cats.get(sid);
      if (options.auto && cat) {
        const color = input.catColor(cat);
        for (const r of rectsForRange(s, 0, s.text.length, index)) {
          if (scheme === "stroke") ov.underline(r, color, 0.85, 1.4);
          else ov.fill(r, color, scheme === "deep" ? 0.34 : 0.18, multiply);
        }
      }
      if (options.mine) {
        for (const h of hlBySid.get(sid) ?? []) {
          const color = input.hlColor(h.color);
          for (const range of h.ranges) {
            if (range.sid !== sid) continue;
            const mirrored = h.side === "tgt";
            for (const r of mirrored ? rectsForRange(s, 0, s.text.length, index) : rectsForRange(s, range.start, range.end, index)) {
              if (h.style === "comment") {
                ov.fill(r, color, 0.18, multiply);
                ov.underline(r, color, 0.95, 1.2, "dotted");
              } else if (mirrored) {
                ov.fill(r, color, 0.22, multiply);
                ov.underline(r, color, 0.9, 0.9, "dashed");
              } else ov.fill(r, color, 0.42, multiply);
            }
          }
        }
        for (const e of exBySid.get(sid) ?? []) {
          for (const range of e.ranges ?? []) {
            if (range.sid !== sid) continue;
            for (const r of e.side === "tgt" ? rectsForRange(s, 0, s.text.length, index) : rectsForRange(s, range.start, range.end, index)) ov.underline(r, "#8b5cf6", 0.9, 1.2, "dotted");
          }
        }
      }
    }
  };

  const inkOn = (ov: Overlay, index: number, side: "src" | "tgt") => {
    if (!options.ink) return;
    for (const s of input.ink) if (!s.deleted && s.page === index) ov.stroke(s, s.side !== side);
  };

  /** Rewrites one page of the translated document. */
  const flatten = options.layout === "both";
  const translatePage = (w: PageWork, outPage: number, dx: number) => {
    const page = tgtDoc!.getPage(w.index);
    const view = viewOf(page);
    const info = model.pages[w.index];
    const ctx = tgtDoc!.context;
    const usable = Math.abs(view.w - info.w) < 1.5 && Math.abs(view.h - info.h) < 1.5;

    // Where the original text of the redrawn sentences is on this page.
    const here = new Set<string>(); // redrawn sentences with text on this page
    for (const sid of piecesOn(w.index)) if (redrawn.has(sid)) here.add(sid);
    const zones = removalZones(model, w.index, redrawn);
    // On a scan the text layer is an invisible OCR layer that does not line up with the print:
    // everything it holds inside a translated box goes.
    const knownScan = !!info.inkFit || !!input.scanPages?.has(w.index);
    if (knownScan) {
      for (const pl of w.plans) {
        zones.push([pl.block.r[0] - 4, pl.block.r[1] - 2, pl.block.r[2] + 4, pl.block.r[3] + 2]);
        zones.push([pl.box[0] - 4, pl.box[1] - 1, pl.box[2] + 4, pl.box[3] + 1]);
      }
    }
    const inZone = (u: number, v: number) => {
      for (const z of zones) if (u >= z[0] && u <= z[2] && v >= z[1] && v <= z[3]) return true;
      return false;
    };
    const decide = (s: Shown) => {
      const [u, v] = view.toModel(s.x, s.y);
      const [eu, ev] = view.toModel(s.ex, s.ey);
      const len = Math.hypot(eu - u, ev - v);
      if (len > 1 && Math.abs(ev - v) > 0.04 * len + 0.5) return false; // not horizontal on the page
      if (len > 1 && eu < u) return false;
      const y = v - s.size * 0.3;
      if (inZone(u + Math.min(1, s.size * 0.2), y)) return true;
      // An OCR layer sits loosely on the print: a word that starts just outside a box but lies in it goes as well.
      return (knownScan || s.invisible) && len > 1 && (inZone((u + eu) / 2, y) || inZone(eu - Math.min(1, s.size * 0.2), y));
    };

    // The page needs its own font and graphics-state entries: normalise first (this also wraps the old content in q/Q).
    const keys: Record<string, string> = {};
    for (const which of ["regular", "bold"] as const) {
      const f = fontKeys[which];
      if (f && w.plans.some((p) => p.face === which)) keys[which] = page.node.newFontDictionary("PSzh", f.font.ref).toString();
    }
    page.node.normalize();
    const original = pageContent(page);
    let stripped = original;
    let removedHere = 0;
    let stuck = 0;
    let openQ = 0;
    let scan = knownScan;
    if (usable && zones.length) {
      const res = stripText(original, fontLookup(ctx, page.node.Resources()), decide);
      stripped = res.bytes;
      removedHere = res.removed;
      stuck = res.stuck;
      openQ = res.openQ;
      // A page that is mostly one image is a scan: its visible text lives in the picture.
      const xobjects = page.node.Resources()?.lookupMaybe(N("XObject"), PDFDict);
      const pageArea = (view.box[2] - view.box[0]) * (view.box[3] - view.box[1]);
      for (const f of res.forms) {
        const x = xobjects?.lookup(N(f.name));
        const sub = x && "dict" in x ? (x as PDFStream).dict.get(N("Subtype"))?.toString() : undefined;
        if (sub !== "/Image") continue;
        const area = Math.abs(f.ctm[0] * f.ctm[3] - f.ctm[1] * f.ctm[2]);
        if (area > pageArea * 0.5) scan = true;
      }
    }
    report.removed += removedHere;

    const ov = new Overlay(page, view.h);
    // everything a painted box must stay clear of: the other boxes and the blocks that keep their text
    const others: { id: string; r: Rect }[] = [...w.plans.map((pl) => ({ id: pl.block.id, r: pl.box })), ...info.blocks.filter((b) => !w.plans.some((pl) => pl.block.id === b.id)).map((b) => ({ id: b.id, r: b.r }))];
    const coverAll = scan || !usable || stuck > 0 || removedHere === 0 || !!options.coverPages?.has(w.index);
    report.zones.push({ page: w.index, outPage, dx, rects: zones });
    for (const pl of w.plans) {
      const covered = coverAll;
      if (covered) {
        report.covered++;
        const paper = input.paper?.get(pl.block.id) ?? "#ffffff";
        ov.fill(scan ? grown(pl, others) : pl.box, paper);
        // lines of these sentences that lie outside the box (a paragraph running on in the next column)
        for (const sid of pl.block.sids) {
          for (const pc of model.sentences[sid]?.pieces ?? []) {
            if (pc.p !== w.index) continue;
            const inside = pc.r[0] >= pl.box[0] - 1 && pc.r[2] <= pl.box[2] + 1 && pc.r[1] >= pl.box[1] - 1 && pc.r[3] <= pl.box[3] + 1;
            if (!inside) ov.fill([pc.r[0] - 1, pc.r[1] - 0.5, pc.r[2] + 1, pc.r[3] + 0.5], paper);
          }
        }
      }
      report.drawn.push({ id: pl.block.id, page: w.index, outPage, dx, box: pl.box, text: pl.text, covered, size: pl.size, sourceSize: pl.block.fs });
    }
    if (coverAll) {
      // the tail of a sentence that is shown on another page
      const mine = new Set(w.plans.flatMap((pl) => pl.block.sids));
      for (const sid of here) {
        if (mine.has(sid)) continue;
        const home = model.sentences[sid].b;
        for (const pc of model.sentences[sid].pieces) if (pc.p === w.index) ov.fill([pc.r[0] - 1, pc.r[1] - 0.5, pc.r[2] + 1, pc.r[3] + 0.5], input.paper?.get(home) ?? "#ffffff");
      }
    }
    // highlights sit under the text
    const planOf = new Map<string, { pl: Plan; span: SentSpan }>();
    for (const pl of w.plans) for (const span of pl.spans) planOf.set(span.sid, { pl, span });
    for (const [sid, { pl, span }] of planOf) {
      const adv = faces[pl.face].adv;
      const cat = input.cats.get(sid);
      if (options.auto && cat) {
        const color = input.catColor(cat);
        for (const r of planRects(pl, span.a, span.b, adv)) {
          if (scheme === "stroke") ov.underline(r, color, 0.85, 1.4);
          else ov.fill(r, color, scheme === "deep" ? 0.34 : 0.18);
        }
      }
      if (!options.mine) continue;
      for (const h of hlBySid.get(sid) ?? []) {
        const color = input.hlColor(h.color);
        for (const range of h.ranges) {
          if (range.sid !== sid) continue;
          const own = h.side === "tgt" && span.translated;
          const a = own ? span.a + Math.max(0, range.start) : span.a;
          const b = own ? Math.min(span.b, span.a + range.end) : span.b;
          for (const r of planRects(pl, a, b, adv)) {
            if (h.style === "comment") {
              ov.fill(r, color, own ? 0.2 : 0.14);
              ov.underline(r, color, 0.95, 1.2, "dotted");
            } else if (own) ov.fill(r, color, 0.45);
            else {
              ov.fill(r, color, 0.22);
              ov.underline(r, color, 0.9, 0.9, "dashed");
            }
          }
        }
      }
      for (const e of exBySid.get(sid) ?? []) {
        for (const range of e.ranges ?? []) {
          if (range.sid !== sid) continue;
          const own = e.side === "tgt" && span.translated;
          for (const r of planRects(pl, own ? span.a + range.start : span.a, own ? Math.min(span.b, span.a + range.end) : span.b, adv)) ov.underline(r, "#8b5cf6", 0.9, 1.2, "dotted");
        }
      }
    }
    // sentences that keep their original text are marked where that text is
    sourceMarks(ov, w.index, (sid) => !redrawn.has(sid));
    for (const pl of w.plans) {
      const f = fontKeys[pl.face];
      if (f && pl.lines.length) ov.text(pl, f.font, keys[pl.face], faces[pl.face], f.glyphs);
    }
    inkOn(ov, w.index, "tgt");

    const body = concat([ascii("q\n"), stripped, ascii(`\n${"Q\n".repeat(1 + openQ)}`), ascii(flatten ? annotationOps(page) : ""), ascii(ov.bytes(view))]);
    page.node.set(N("Contents"), ctx.register(ctx.flateStream(body)));
  };

  /** Adds marks and handwriting on top of an untouched source page. */
  const markSourcePage = (index: number) => {
    const page = srcDoc!.getPage(index);
    const view = viewOf(page);
    const ov = new Overlay(page, view.h);
    sourceMarks(ov, index);
    inkOn(ov, index, "src");
    page.node.normalize();
    const extra = (flatten ? annotationOps(page) : "") + ov.bytes(view);
    if (!extra) return;
    const body = concat([ascii("q\n"), pageContent(page), ascii("\nQ\n"), ascii(extra)]);
    page.node.set(N("Contents"), srcDoc!.context.register(srcDoc!.context.flateStream(body)));
  };

  let done = 0;
  const total = pages.length * (options.layout === "both" ? 2 : 1);
  const tick = async () => {
    input.onProgress?.(++done, total);
    if (done % 4 === 0) await new Promise((r) => setTimeout(r, 0)); // let the page breathe
  };

  let out: PDFDocument;
  if (options.layout === "tgt") {
    for (const w of work) {
      translatePage(w, 0, 0);
      await tick();
    }
    out = tgtDoc!;
    keepPages(out, pages);
    report.drawn.forEach((d) => (d.outPage = pages.indexOf(d.page)));
    report.zones.forEach((z) => (z.outPage = pages.indexOf(z.page)));
  } else if (options.layout === "src") {
    for (const index of pages) {
      markSourcePage(index);
      await tick();
    }
    out = srcDoc!;
    keepPages(out, pages);
  } else {
    for (const w of work) {
      translatePage(w, 0, 0);
      await tick();
    }
    for (const index of pages) {
      markSourcePage(index);
      await tick();
    }
    await tgtDoc!.flush();
    await srcDoc!.flush();
    out = await PDFDocument.create();
    for (let k = 0; k < pages.length; k++) {
      const index = pages[k];
      const sp = srcDoc!.getPage(index);
      const tp = tgtDoc!.getPage(index);
      const view = viewOf(sp);
      const bbox = { left: view.box[0], bottom: view.box[1], right: view.box[2], top: view.box[3] };
      const m = invert(view.ctm);
      const [left] = await out.embedPages([sp], [bbox], [m]);
      const [right] = await out.embedPages([tp], [bbox], [m]);
      const page = out.addPage([view.w * 2 + GAP, view.h]);
      page.drawPage(left, { x: 0, y: 0 });
      page.drawPage(right, { x: view.w + GAP, y: 0 });
      for (const d of [...report.drawn, ...report.zones]) {
        if (d.page !== index) continue;
        d.outPage = k;
        d.dx = view.w + GAP;
      }
    }
  }
  if (input.appendix) {
    // the side-by-side file and the plain source file are documents without our fonts yet
    const fonts = out === tgtDoc ? fontKeys : await embedFaces(out, input.fonts, faces, input.subsetter);
    input.appendix.draw(out, fonts, faces);
  }
  if (options.title) out.setTitle(options.title);
  out.setProducer("Paper Sunshine");
  out.setModificationDate(new Date());
  const bytes = await out.save({ useObjectStreams: true });
  return { bytes, report };
}

/**
 * The box of a block on a scan, enlarged a little where nothing is in the way:
 * printed letters reach slightly past the measured text box (ascenders, tails).
 */
function grown(pl: Plan, others: { id: string; r: Rect }[]): Rect {
  const b = pl.box;
  const fs = pl.block.fs;
  let up = fs * 0.35;
  let down = fs * 0.3;
  let left = 2.5;
  let right = 2.5;
  for (const o of others) {
    if (o.id === pl.block.id) continue;
    const ox = Math.min(b[2], o.r[2]) - Math.max(b[0], o.r[0]);
    const oy = Math.min(b[3], o.r[3]) - Math.max(b[1], o.r[1]);
    if (ox > 0 && oy <= 0) {
      if (o.r[3] <= b[1]) up = Math.min(up, Math.max(0, b[1] - o.r[3] - 0.5));
      else down = Math.min(down, Math.max(0, o.r[1] - b[3] - 0.5));
    } else if (oy > 0 && ox <= 0) {
      if (o.r[2] <= b[0]) left = Math.min(left, Math.max(0, b[0] - o.r[2] - 0.5));
      else right = Math.min(right, Math.max(0, o.r[0] - b[2] - 0.5));
    }
  }
  return [b[0] - left, b[1] - up, b[2] + right, b[3] + down];
}

/**
 * Rects (model units) that hold the original text of the redrawn sentences on a
 * page. Piece edges inside a line are estimates, so neighbouring pieces of one
 * line are joined: the space between two sentences belongs to the zone too.
 * A piece that stays (another sentence in between) always ends the run.
 */
export function removalZones(model: DocModel, index: number, redrawn: Set<string>): Rect[] {
  const all: { r: Rect; go: boolean }[] = [];
  for (const sid of model.order) for (const pc of model.sentences[sid].pieces) if (pc.p === index) all.push({ r: pc.r, go: redrawn.has(sid) });
  all.sort((a, b) => (a.r[1] + a.r[3]) / 2 - (b.r[1] + b.r[3]) / 2 || a.r[0] - b.r[0]);
  // group into lines by vertical overlap, then walk each line left to right
  const lines: { r: Rect; go: boolean }[][] = [];
  for (const it of all) {
    const line = lines[lines.length - 1];
    const ref = line?.[0].r;
    const h = it.r[3] - it.r[1];
    if (ref && Math.min(ref[3], it.r[3]) - Math.max(ref[1], it.r[1]) > 0.5 * Math.min(h, ref[3] - ref[1])) line.push(it);
    else lines.push([it]);
  }
  const zones: Rect[] = [];
  for (const line of lines) {
    line.sort((a, b) => a.r[0] - b.r[0]);
    let run: Rect | null = null;
    for (const it of line) {
      if (!it.go) {
        run = null;
        continue;
      }
      const h = it.r[3] - it.r[1];
      if (run && it.r[0] - run[2] < 2.5 * h) {
        run[1] = Math.min(run[1], it.r[1] - h * 0.15);
        run[2] = Math.max(run[2], it.r[2] + 1);
        run[3] = Math.max(run[3], it.r[3] + h * 0.15);
      } else {
        run = [it.r[0] - 1.5, it.r[1] - h * 0.15, it.r[2] + 1, it.r[3] + h * 0.15];
        zones.push(run);
      }
    }
  }
  return zones;
}

/** Drops every page that is not in `pages` and puts the rest in that order. */
function keepPages(doc: PDFDocument, pages: number[]) {
  const count = doc.getPageCount();
  const identity = pages.length === count && pages.every((p, i) => p === i);
  if (identity) return;
  const keep = new Set(pages);
  for (let i = count - 1; i >= 0; i--) if (!keep.has(i)) doc.removePage(i);
}
