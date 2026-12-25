// What the PDF itself says its title is, and whether a stored title belongs
// to this PDF at all. Pure (no database), so `npm test` runs it on every fixture.
import { citationHints } from "@/engine/hints";
import type { DocModel } from "@/engine/types";
import { bestMatch, fileLikeTitle, normTitle } from "./titleMatch";

/** The paper's own title as printed on its first page (never the file name unless nothing else exists). */
export function detectedTitle(model: DocModel, fileName?: string): string {
  const t = citationHints(model).titles.find((x) => !fileLikeTitle(x, fileName));
  return t ?? model.info.title ?? (fileName ?? "").replace(/\.pdf$/i, "").replace(/[_]+/g, " ").trim() ?? "";
}

/**
 * The stored title belongs to a different paper than this PDF (a wrong
 * bibliographic match). Two tests must agree, so a poorly detected title on a
 * scan never throws away correct metadata: the title resembles none of the
 * titles read from the first page, and most of its words do not occur
 * anywhere on the first pages.
 */
export function titleMismatch(paper: { title: string }, model: DocModel): boolean {
  const printed = citationHints(model).titles;
  if (!printed.length) return false;
  if (bestMatch(paper.title, [...printed, model.info.title]) >= 0.45) return false;
  const words = [...new Set(normTitle(paper.title).split(" ").filter((w) => w.length >= 4))];
  if (words.length < 2) return false;
  const text = normTitle(
    model.pages
      .slice(0, 2)
      .flatMap((pg) => pg.blocks.map((b) => (b.kind === "skip" ? (b.text ?? "") : b.sids.map((sid) => model.sentences[sid]?.text ?? "").join(" "))))
      .join(" "),
  );
  const found = words.filter((w) => text.includes(w)).length;
  return found / words.length < 0.7;
}
