// The check after an export: read the finished PDF back and look for original
// text that is still present where a translation was set. What it finds is
// painted over in a second pass, so the reader never sees two texts on top of
// each other.
import { type PdfDoc, extractRawPages } from "../engine/extract";
import type { Rect } from "../engine/types";
import type { ExportReport } from "./pdf";

export interface Leftover {
  /** Page of the paper (not of the output file). */
  page: number;
  text: string;
  /** Block the text sits in, when it is inside a translated box. */
  block?: string;
}

const squeeze = (s: string) => s.replace(/\s+/g, "");
const inside = (r: Rect, x: number, y: number, pad = 1) => x >= r[0] - pad && x <= r[2] + pad && y >= r[1] - pad && y <= r[3] + pad;

/** Text of the output that sits in a translated place and is not part of the translation drawn there. */
export async function findLeftovers(pdf: PdfDoc, report: ExportReport): Promise<Leftover[]> {
  const raw = await extractRawPages(pdf);
  const out: Leftover[] = [];
  for (const z of report.zones) {
    const page = raw[z.outPage];
    if (!page) continue;
    const boxes = report.drawn.filter((d) => d.page === z.page).map((d) => ({ id: d.id, box: d.box, text: squeeze(d.text) }));
    for (const it of page.items) {
      const text = squeeze(it.str);
      if (text.replace(/[^A-Za-z0-9\u3400-\u9fff]/g, "").length < 2) continue;
      const x = it.x + it.w / 2 - z.dx;
      const y = it.y + it.h / 2;
      const hits = boxes.filter((b) => inside(b.box, x, y));
      const inZone = z.rects.some((r) => inside(r, x, y, -2)); // zones are drawn generously: only what is well inside counts
      if (!hits.length && !inZone) continue;
      if (hits.some((b) => b.text.includes(text))) continue;
      // one run can span two boxes that touch: accept it when every part belongs to one of them
      if (hits.length > 1 && [...text].every((ch) => hits.some((b) => b.text.includes(ch)))) continue;
      out.push({ page: z.page, text: it.str, block: hits[0]?.id });
    }
  }
  return out;
}
