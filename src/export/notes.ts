// Highlight notes: the reader's highlights and comments gathered by category
// (or colour), as data for the Markdown export and as pages of a PDF.
import type { PDFDocument } from "pdf-lib";
import type { DocModel } from "../engine/types";
import type { Highlight } from "../lib/db";
import { type Embedded, type Face, f2, rgbOp, tidy } from "./pdf";
import { atomize, breakLines } from "./textLayout";

export interface NoteItem {
  page: number;
  /** Printed page number when known, else the position in the file. */
  pageLabel: string;
  /** The words that were marked. */
  marked: string;
  /** The same passage in the other language (whole sentences). */
  other: string;
  note: string;
  comment: boolean;
}

export interface NoteGroup {
  key: string;
  title: string;
  color: string;
  items: NoteItem[];
}

export function collectNotes(o: {
  highlights: Highlight[];
  model: DocModel;
  translations: Map<string, string>;
  categories: { key: string; label: string; color: string }[];
  colors: { key: string; label: string; color: string }[];
  pageLabel(index: number): string;
}): NoteGroup[] {
  const groups = new Map<string, NoteGroup>();
  const hs = o.highlights.filter((h) => !h.deleted).sort((a, b) => a.page - b.page || a.createdAt - b.createdAt);
  for (const h of hs) {
    const cat = h.c ? o.categories.find((c) => c.key === h.c) : undefined;
    const col = o.colors.find((c) => c.key === h.color);
    const key = cat ? `c:${cat.key}` : `k:${h.color}`;
    let g = groups.get(key);
    if (!g) {
      g = { key, title: cat ? cat.label : `${col?.label ?? ""}色劃線`, color: cat?.color ?? col?.color ?? "#facc15", items: [] };
      groups.set(key, g);
    }
    const sids = [...new Set(h.ranges.map((r) => r.sid))];
    const other = h.side === "tgt" ? sids.map((sid) => o.model.sentences[sid]?.text ?? "").join(" ") : sids.map((sid) => o.translations.get(sid) ?? "").join("");
    g.items.push({ page: h.page, pageLabel: o.pageLabel(h.page), marked: h.text, other: other.trim(), note: h.note ?? "", comment: h.style === "comment" });
  }
  // categories first, in the order of the settings; then colours
  const order = [...o.categories.map((c) => `c:${c.key}`), ...o.colors.map((c) => `k:${c.key}`)];
  return [...groups.values()].sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
}

export function notesMarkdown(title: string, reference: string, groups: NoteGroup[]): string {
  const out: string[] = [`# ${title}`, ""];
  if (reference) out.push(reference, "");
  if (!groups.length) out.push("還沒有劃線。", "");
  for (const g of groups) {
    out.push(`## ${g.title}（${g.items.length}）`, "");
    for (const it of g.items) {
      out.push(`- ${it.marked}（p. ${it.pageLabel}）`);
      if (it.other) out.push(`  - ${it.other}`);
      if (it.note) out.push(`  - 筆記：${it.note}`);
    }
    out.push("");
  }
  return out.join("\n");
}

// ---------------------------------------------------------------- pages ----

const PAGE: [number, number] = [595.28, 841.89]; // A4
const MARGIN = 56;

interface Para {
  text: string;
  face: "regular" | "bold";
  size: number;
  color: string;
  gapBefore: number;
  indent: number; // from the left margin
  /** Coloured rule drawn to the left of the paragraph. */
  rule?: string;
  /** Group heading: a coloured block in front of the text. */
  chip?: string;
}

function paragraphs(title: string, reference: string, groups: NoteGroup[]): Para[] {
  const out: Para[] = [{ text: title, face: "bold", size: 15, color: "#111827", gapBefore: 0, indent: 0 }];
  if (reference) out.push({ text: reference, face: "regular", size: 8.5, color: "#6b7280", gapBefore: 4, indent: 0 });
  out.push({ text: "劃線筆記整理", face: "bold", size: 10, color: "#b45309", gapBefore: 10, indent: 0 });
  if (!groups.length) out.push({ text: "還沒有劃線。", face: "regular", size: 10, color: "#6b7280", gapBefore: 14, indent: 0 });
  for (const g of groups) {
    out.push({ text: `${g.title}（${g.items.length}）`, face: "bold", size: 12, color: "#111827", gapBefore: 20, indent: 14, chip: g.color });
    for (const it of g.items) {
      out.push({ text: `p. ${it.pageLabel}${it.comment ? "　評論" : ""}`, face: "regular", size: 7.5, color: "#9ca3af", gapBefore: 10, indent: 12, rule: g.color });
      out.push({ text: it.marked, face: "regular", size: 10, color: "#111827", gapBefore: 2, indent: 12, rule: g.color });
      if (it.other) out.push({ text: it.other, face: "regular", size: 8.5, color: "#6b7280", gapBefore: 3, indent: 12, rule: g.color });
      if (it.note) out.push({ text: `筆記：${it.note}`, face: "regular", size: 9.5, color: "#92400e", gapBefore: 3, indent: 12, rule: g.color });
    }
  }
  return out.map((p) => ({ ...p, text: tidy(p.text) }));
}

/** The notes as an appendix for `exportPdf`, or for a document of their own. */
export function notesAppendix(title: string, reference: string, groups: NoteGroup[]) {
  const paras = paragraphs(title, reference, groups);
  return {
    measure(faces: Record<"regular" | "bold", Face>) {
      for (const p of paras) for (const ch of p.text) if (ch !== " ") faces[p.face].used.add(faces[p.face].safe(ch).codePointAt(0)!);
    },
    draw(doc: PDFDocument, fonts: Embedded, faces: Record<"regular" | "bold", Face>) {
      const width = PAGE[0] - MARGIN * 2;
      let page = doc.addPage(PAGE);
      let ops: string[] = [];
      let keys: Partial<Record<"regular" | "bold", string>> = {};
      let y = PAGE[1] - MARGIN;
      const flush = () => {
        if (ops.length) page.node.addContentStream(doc.context.register(doc.context.flateStream(ops.join("\n"))));
        ops = [];
      };
      const fresh = () => {
        flush();
        page = doc.addPage(PAGE);
        keys = {};
        y = PAGE[1] - MARGIN;
      };
      const keyOf = (which: "regular" | "bold") => {
        const f = fonts[which];
        if (!f) return null;
        keys[which] ??= page.node.newFontDictionary("PSzh", f.font.ref).toString();
        return keys[which]!;
      };
      for (const p of paras) {
        const face = faces[p.face];
        const f = fonts[p.face];
        if (!f) continue;
        const lineH = p.size * 1.5;
        const lines = breakLines(atomize(p.text, face.adv), face.adv, (width - p.indent) / p.size);
        y -= p.gapBefore;
        let first = true;
        for (const line of lines) {
          if (y - lineH < MARGIN) fresh();
          const key = keyOf(p.face);
          if (!key) break;
          const top = y;
          y -= lineH;
          const baseline = y + (lineH - (face.ascent + face.descent) * p.size) / 2 + face.descent * p.size;
          if (p.rule) ops.push(`q ${rgbOp(p.rule)} ${f2(MARGIN)} ${f2(y)} 2.2 ${f2(top - y + (first && p.gapBefore <= 4 ? p.gapBefore : 0))} re f Q`);
          if (p.chip && first) ops.push(`q ${rgbOp(p.chip)} ${f2(MARGIN)} ${f2(y + lineH * 0.22)} 8 ${f2(lineH * 0.56)} re f Q`);
          let tj = "";
          let run = "";
          line.atoms.forEach((a, i) => {
            for (const ch of a.text) run += f.glyphs(ch);
            const next = line.xs[i + 1];
            if (next === undefined) return;
            const gap = next - (line.xs[i] + a.w);
            if (Math.abs(gap) > 1e-4) {
              tj += `<${run}>${f2(-gap * 1000)}`;
              run = "";
            }
          });
          if (run) tj += `<${run}>`;
          ops.push(`BT ${rgbOp(p.color)} ${key} ${f2(p.size)} Tf 1 0 0 1 ${f2(MARGIN + p.indent + line.xs[0] * p.size)} ${f2(baseline)} Tm [${tj}] TJ ET`);
          first = false;
        }
      }
      flush();
    },
  };
}
