"use client";
// Download of a paper as PDF, from the reader: gathers everything the pure
// exporter (src/export/pdf.ts) needs from IndexedDB, renders the pages that
// have to be painted over (scans) to read their paper colour, checks the
// result for leftover original text, and hands back a file.
import { PDFDocument } from "pdf-lib";
import type { InkSpan } from "@/engine/boxes";
import type { PdfDoc } from "@/engine/extract";
import type { DocModel } from "@/engine/types";
import { collectNotes, notesAppendix, notesMarkdown } from "@/export/notes";
import { EncryptedPdfError, type ExportLayout, type ExportReport, embedFaces, exportPdf, makeFace } from "@/export/pdf";
import { type Subsetter, createSubsetter } from "@/export/subset";
import { findLeftovers } from "@/export/verify";
import { apaReference, printedPage, safeFileName } from "./citation";
import { type Paper, db } from "./db";
import { HIGHLIGHT_COLORS } from "./defaults";
import { fitPageToInk } from "./inkFit";
import { acquireRender, inkSpans, openPdf, samplePaperColors } from "./pdf";
import { getSettings } from "./settings";

export interface ExportRequest {
  paperId: string;
  layout: ExportLayout;
  /** My highlights and comments. */
  mine: boolean;
  /** AI highlights. */
  auto: boolean;
  /** Handwriting. */
  ink: boolean;
  /** Add the highlight notes as pages at the end. */
  notes: boolean;
  /** Page indices; all pages when absent. */
  pages?: number[];
}

export interface ExportSummary {
  pagesIn: number;
  pagesOut: number;
  translated: number;
  kept: number;
  untranslated: number;
  covered: number;
  shrunk: number;
  overflow: number;
  missingSentences: number;
  missingGlyphs: string[];
  /** Places where original text was still found after the first pass (fixed by painting over). */
  repaired: number;
  /** Places that still show original text after the repair. */
  leftovers: number;
  /** A few of those leftover strings. */
  leftoverSamples: string[];
  /** The pages were turned into images first (protected file). */
  raster: boolean;
  notePages: boolean;
}

export interface ExportResult {
  blob: Blob;
  fileName: string;
  summary: ExportSummary;
}

type Stage = (label: string, done?: number, total?: number) => void;

// ---------------------------------------------------------------- assets ----

let fontsPromise: Promise<{ regular: Uint8Array; bold: Uint8Array }> | null = null;
let subsetterPromise: Promise<Subsetter> | null = null;

async function bytesOf(url: string): Promise<Uint8Array> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`無法載入 ${url}（${r.status}）`);
  return new Uint8Array(await r.arrayBuffer());
}

function loadFonts() {
  fontsPromise ??= Promise.all([bytesOf("/fonts/NotoSansTC-Regular.ttf"), bytesOf("/fonts/NotoSansTC-Bold.ttf")]).then(([regular, bold]) => ({ regular, bold }));
  fontsPromise.catch(() => (fontsPromise = null));
  return fontsPromise;
}

function loadSubsetter() {
  subsetterPromise ??= bytesOf("/pdfjs/harfbuzz-subset.wasm").then((w) => createSubsetter(w.buffer as ArrayBuffer));
  subsetterPromise.catch(() => (subsetterPromise = null));
  return subsetterPromise;
}

/** Starts loading the Chinese fonts (14 MB the first time) so the download itself is quick. */
export function warmExport() {
  void loadFonts().catch(() => {});
  void loadSubsetter().catch(() => {});
}

// ------------------------------------------------------------------ data ----

async function loadData(paperId: string) {
  const paper = await db.papers.get(paperId);
  const model = (await db.models.get(paperId))?.model;
  if (!paper || !model) throw new Error("找不到這篇論文的資料");
  let file = await db.files.get(paperId);
  if (!file) {
    const { ensurePaperLocal } = await import("./sync");
    await ensurePaperLocal(paperId);
    file = await db.files.get(paperId);
  }
  if (!file) throw new Error("這台裝置上沒有這篇的 PDF 檔");
  const transRecs = await db.translations.where("paperId").equals(paperId).toArray();
  const translations = new Map(transRecs.filter((r) => r.t).map((r) => [r.sid, r.t]));
  const auto = await db.autohl.where("paperId").equals(paperId).toArray();
  const cats = new Map<string, string>();
  if (auto.length) for (const r of auto) cats.set(r.sid, r.c);
  else for (const r of transRecs) if (r.c) cats.set(r.sid, r.c);
  const highlights = await db.highlights.where("paperId").equals(paperId).filter((h) => !h.deleted).toArray();
  const explanations = await db.explanations.where("paperId").equals(paperId).filter((e) => !e.deleted).toArray();
  const ink = await db.ink.where("paperId").equals(paperId).filter((s) => !s.deleted).toArray();
  const settings = await getSettings();
  return { paper, model, pdf: new Uint8Array(await file.blob.arrayBuffer()), translations, cats, highlights, explanations, ink, settings };
}

const reloadModel = async (paperId: string, fallback: DocModel) => (await db.models.get(paperId))?.model ?? fallback;

async function canvasOf(paperId: string, index: number, scale: number): Promise<{ canvas: HTMLCanvasElement; release: () => void } | null> {
  const r = acquireRender(paperId, index, scale);
  const canvas = await r.promise.catch(() => null);
  if (!canvas) {
    r.release();
    return null;
  }
  return { canvas, release: r.release };
}

/** Renders the given pages once to learn what a painted-over block needs: paper colour and where the print really is. */
async function measurePages(paperId: string, model: DocModel, pages: number[], stage: Stage) {
  const paper = new Map<string, string>();
  const spans = new Map<number, Map<string, InkSpan>>();
  let done = 0;
  for (const index of pages) {
    stage("讀取頁面底色", done++, pages.length);
    const r = await canvasOf(paperId, index, 1.5);
    if (!r) continue;
    try {
      if (!model.pages[index].inkFit) {
        await fitPageToInk(paperId, index, r.canvas).catch(() => {});
        model = await reloadModel(paperId, model);
      }
      const page = model.pages[index];
      const per = r.canvas.width / page.w;
      const blocks = page.blocks.filter((b) => b.kind !== "skip");
      for (const [id, c] of samplePaperColors(r.canvas, blocks.map((b) => ({ id: b.id, r: b.r })), per)) paper.set(id, c);
      const text = blocks.filter((b) => (b.kind === "para" && b.nl >= 2) || b.kind === "heading" || b.kind === "caption").map((b) => ({ id: b.id, r: b.r, fs: b.fs }));
      spans.set(index, inkSpans(r.canvas, text, per));
    } finally {
      r.release();
    }
  }
  return { model, paper, spans };
}

/** A protected file cannot be rewritten: turn every page into a picture and work on that. */
async function rasterCopy(paperId: string, model: DocModel, stage: Stage): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (const info of model.pages) {
    stage("將頁面轉成圖片", info.i, model.pages.length);
    const page = doc.addPage([info.w, info.h]);
    const r = await canvasOf(paperId, info.i, 2.2);
    if (!r) continue;
    try {
      const blob = await new Promise<Blob | null>((res) => r.canvas.toBlob(res, "image/jpeg", 0.88));
      if (blob) {
        const img = await doc.embedJpg(new Uint8Array(await blob.arrayBuffer()));
        page.drawImage(img, { x: 0, y: 0, width: info.w, height: info.h });
      }
    } finally {
      r.release();
    }
  }
  return doc.save();
}

const SUFFIX: Record<ExportLayout, string> = { tgt: "_繁體中文原版翻譯", both: "_中英對照", src: "_原文" };

export function exportFileName(paper: Pick<Paper, "title">, req: Pick<ExportRequest, "layout" | "mine" | "auto" | "ink">): string {
  const marked = req.layout === "src" && (req.mine || req.auto || req.ink) ? "劃線" : "";
  return `${safeFileName(paper.title)}${SUFFIX[req.layout]}${marked}.pdf`;
}

async function leftoverPages(bytes: Uint8Array, report: ExportReport): Promise<{ pages: Set<number>; count: number; samples: string[] }> {
  const doc = await openPdf(bytes.slice());
  try {
    const left = await findLeftovers(doc as unknown as PdfDoc, report);
    return { pages: new Set(left.map((l) => l.page)), count: left.length, samples: left.slice(0, 6).map((l) => `p.${l.page + 1}「${l.text.slice(0, 24)}」`) };
  } finally {
    void doc.loadingTask.destroy();
  }
}

// ---------------------------------------------------------------- export ----

export async function exportPaperPdf(req: ExportRequest, onStage?: Stage): Promise<ExportResult> {
  const stage: Stage = onStage ?? (() => {});
  stage("準備資料");
  const d = await loadData(req.paperId);
  let model = d.model;
  const needsFonts = req.layout !== "src" || req.notes;
  stage(needsFonts ? "載入中文字型" : "準備資料");
  const [fonts, subsetter] = needsFonts ? await Promise.all([loadFonts(), loadSubsetter()]) : [{ regular: new Uint8Array(), bold: new Uint8Array() }, null as unknown as Subsetter];
  const catColor = (key: string) => d.settings.categories.find((c) => c.key === key)?.color ?? "#94a3b8";
  const hlColor = (key: string) => HIGHLIGHT_COLORS.find((c) => c.key === key)?.color ?? "#facc15";
  const pageLabel = (i: number) => printedPage(d.paper, model, i) ?? String(i + 1);
  const appendix = req.notes
    ? notesAppendix(d.paper.title, apaReference(d.paper).replace(/\*/g, ""), collectNotes({ highlights: d.highlights, model, translations: d.translations, categories: d.settings.categories, colors: HIGHLIGHT_COLORS, pageLabel }))
    : undefined;

  let pdf: Uint8Array = d.pdf;
  let raster = false;
  let paper = new Map<string, string>();
  let spans = new Map<number, Map<string, InkSpan>>();
  let scanPages = new Set<number>();
  let coverPages = new Set<number>();
  const run = () =>
    exportPdf({
      pdf,
      model,
      translations: d.translations,
      highlights: d.highlights,
      explanations: d.explanations,
      cats: d.cats,
      catColor,
      hlColor,
      ink: d.ink,
      fonts,
      subsetter,
      paper,
      inkSpans: spans,
      scanPages,
      appendix,
      options: { layout: req.layout, mine: req.mine, auto: req.auto && d.settings.autoHighlight, ink: req.ink, colorScheme: d.settings.colorScheme, pages: req.pages, coverPages, title: req.layout === "src" ? d.paper.title : `${d.paper.title}（${d.settings.targetLanguage}）` },
      onProgress: (done, total) => stage("排版頁面", done, total),
    });

  stage("排版頁面", 0, model.pages.length);
  let out: Awaited<ReturnType<typeof exportPdf>>;
  try {
    out = await run();
  } catch (e) {
    if (!(e instanceof EncryptedPdfError)) throw e;
    raster = true;
    pdf = await rasterCopy(req.paperId, model, stage);
    scanPages = new Set(model.pages.map((p) => p.i));
    out = await run();
  }

  let repaired = 0;
  let leftovers = 0;
  let leftoverSamples: string[] = [];
  if (req.layout !== "src") {
    // Pages whose blocks were painted over need the real paper colour and the real extent of the print.
    const painted = new Set(out.report.drawn.filter((b) => b.covered).map((b) => b.page));
    if (painted.size) {
      const m = await measurePages(req.paperId, model, [...painted], stage);
      model = m.model;
      paper = m.paper;
      spans = m.spans;
      scanPages = new Set([...scanPages, ...painted]);
      stage("排版頁面", 0, model.pages.length);
      out = await run();
    }
    stage("逐頁檢查");
    let left = await leftoverPages(out.bytes, out.report);
    if (left.count) {
      repaired = left.count;
      const fresh = [...left.pages].filter((p) => !scanPages.has(p));
      if (fresh.length) {
        const m = await measurePages(req.paperId, model, fresh, stage);
        model = m.model;
        for (const [k, v] of m.paper) paper.set(k, v);
        for (const [k, v] of m.spans) spans.set(k, v);
      }
      coverPages = left.pages;
      stage("修正後重新輸出", 0, model.pages.length);
      out = await run();
      stage("逐頁檢查");
      left = await leftoverPages(out.bytes, out.report);
      leftovers = left.count;
      leftoverSamples = left.samples;
    }
  }

  const r = out.report;
  return {
    blob: new Blob([out.bytes as BlobPart], { type: "application/pdf" }),
    fileName: exportFileName(d.paper, req),
    summary: { pagesIn: r.pagesIn, pagesOut: r.pagesOut, translated: r.translated, kept: r.kept, untranslated: r.untranslated, covered: r.covered, shrunk: r.shrunk, overflow: r.overflow, missingSentences: r.missingSentences, missingGlyphs: r.missingGlyphs, repaired, leftovers, leftoverSamples, raster, notePages: !!appendix },
  };
}

/** The highlight notes on their own, as a PDF. */
export async function exportNotesPdf(paperId: string): Promise<{ blob: Blob; fileName: string; count: number }> {
  const d = await loadData(paperId);
  const [fonts, subsetter] = await Promise.all([loadFonts(), loadSubsetter()]);
  const groups = collectNotes({ highlights: d.highlights, model: d.model, translations: d.translations, categories: d.settings.categories, colors: HIGHLIGHT_COLORS, pageLabel: (i) => printedPage(d.paper, d.model, i) ?? String(i + 1) });
  const appendix = notesAppendix(d.paper.title, apaReference(d.paper).replace(/\*/g, ""), groups);
  const faces = { regular: makeFace(fonts.regular, new Set()), bold: makeFace(fonts.bold, new Set()) };
  appendix.measure(faces);
  const doc = await PDFDocument.create();
  appendix.draw(doc, await embedFaces(doc, fonts, faces, subsetter), faces);
  doc.setTitle(`${d.paper.title}（劃線筆記）`);
  doc.setProducer("Paper Sunshine");
  const bytes = await doc.save();
  return { blob: new Blob([bytes as BlobPart], { type: "application/pdf" }), fileName: `${safeFileName(d.paper.title)}_劃線筆記.pdf`, count: groups.reduce((n, g) => n + g.items.length, 0) };
}

/** The highlight notes grouped by category, as Markdown. */
export async function exportNotesMarkdown(paperId: string): Promise<{ text: string; fileName: string }> {
  const d = await loadData(paperId);
  const groups = collectNotes({ highlights: d.highlights, model: d.model, translations: d.translations, categories: d.settings.categories, colors: HIGHLIGHT_COLORS, pageLabel: (i) => printedPage(d.paper, d.model, i) ?? String(i + 1) });
  return { text: notesMarkdown(d.paper.title, apaReference(d.paper).replace(/\*/g, ""), groups), fileName: `${safeFileName(d.paper.title)}_劃線筆記.md` };
}

export function saveBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/** Share sheet (iPad and phone: save to Files, GoodNotes, AirDrop). False when the device cannot share files. */
export async function shareBlob(blob: Blob, fileName: string): Promise<boolean> {
  const file = new File([blob], fileName, { type: blob.type });
  const nav = navigator as Navigator & { canShare?: (d: { files: File[] }) => boolean };
  if (!nav.share || !nav.canShare?.({ files: [file] })) return false;
  try {
    await nav.share({ files: [file], title: fileName });
    return true;
  } catch (e) {
    return (e as Error).name === "AbortError";
  }
}

export const canShareFiles = () => {
  if (typeof navigator === "undefined") return false;
  const nav = navigator as Navigator & { canShare?: (d: { files: File[] }) => boolean };
  try {
    return !!nav.share && !!nav.canShare?.({ files: [new File([""], "a.pdf", { type: "application/pdf" })] });
  } catch {
    return false;
  }
};
