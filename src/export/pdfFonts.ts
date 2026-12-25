// Glyph advances of the fonts a PDF page uses, read from the font dictionaries
// (pdf-lib objects). Only what the text remover needs: how far a string moves
// the text position.
import { Encodings, Font, FontNames } from "@pdf-lib/standard-fonts";
import { PDFArray, PDFDict, PDFName, PDFNumber, type PDFContext, type PDFObject } from "pdf-lib";
import type { FontInfo } from "./content";

const N = (s: string) => PDFName.of(s);
const numOf = (ctx: PDFContext, o: PDFObject | undefined): number | undefined => {
  const v = o ? ctx.lookup(o) : undefined;
  return v instanceof PDFNumber ? v.asNumber() : undefined;
};

const STANDARD: [RegExp, FontNames][] = [
  [/^(times|timesnewroman).*(bold.*(italic|oblique)|(italic|oblique).*bold)/i, FontNames.TimesRomanBoldItalic],
  [/^(times|timesnewroman).*bold/i, FontNames.TimesRomanBold],
  [/^(times|timesnewroman).*(italic|oblique)/i, FontNames.TimesRomanItalic],
  [/^(times|timesnewroman)/i, FontNames.TimesRoman],
  [/^(helvetica|arial).*(bold.*(italic|oblique)|(italic|oblique).*bold)/i, FontNames.HelveticaBoldOblique],
  [/^(helvetica|arial).*bold/i, FontNames.HelveticaBold],
  [/^(helvetica|arial).*(italic|oblique)/i, FontNames.HelveticaOblique],
  [/^(helvetica|arial)/i, FontNames.Helvetica],
  [/^courier/i, FontNames.Courier],
];

let winAnsiNames: (string | undefined)[] | null = null;
function winAnsi(): (string | undefined)[] {
  if (winAnsiNames) return winAnsiNames;
  const table: (string | undefined)[] = new Array(256).fill(undefined);
  for (const cp of Encodings.WinAnsi.supportedCodePoints) {
    try {
      const g = Encodings.WinAnsi.encodeUnicodeCodePoint(cp);
      table[g.code] = g.name;
    } catch {
      /* not encodable */
    }
  }
  winAnsiNames = table;
  return table;
}

/** A simple font without a width table that is one of the standard 14: use the built-in metrics. */
function standardWidths(base: string, plainEncoding: boolean): FontInfo | undefined {
  const name = base.replace(/^[A-Z]{6}\+/, "").replace(/[\s,_-]/g, "");
  const hit = STANDARD.find(([re]) => re.test(name));
  if (!hit) return undefined;
  const font = Font.load(hit[1]);
  const names = winAnsi();
  const cache = new Map<number, number>();
  return {
    bytes: 1,
    exact: plainEncoding,
    width(code) {
      let w = cache.get(code);
      if (w === undefined) {
        const glyph = names[code];
        w = ((glyph && font.getWidthOfGlyph(glyph)) || 500) / 1000;
        cache.set(code, w);
      }
      return w;
    },
  };
}

function simpleFont(ctx: PDFContext, dict: PDFDict): FontInfo {
  const widths = dict.lookupMaybe(N("Widths"), PDFArray);
  const first = numOf(ctx, dict.get(N("FirstChar"))) ?? 0;
  const base = dict.get(N("BaseFont"))?.toString().slice(1) ?? "";
  const encoding = dict.get(N("Encoding")) ? ctx.lookup(dict.get(N("Encoding"))) : undefined;
  const plainEncoding = !encoding || (encoding instanceof PDFName && /WinAnsi|Standard/.test(encoding.toString()));
  if (!widths) return standardWidths(base, plainEncoding) ?? { bytes: 1, exact: false, width: () => 0.5 };
  const type3 = dict.get(N("Subtype"))?.toString() === "/Type3";
  let unit = 0.001;
  if (type3) {
    const fm = dict.lookupMaybe(N("FontMatrix"), PDFArray);
    unit = Math.abs(numOf(ctx, fm?.get(0)) ?? 0.001);
  }
  const desc = dict.lookupMaybe(N("FontDescriptor"), PDFDict);
  const missing = (numOf(ctx, desc?.get(N("MissingWidth"))) ?? 0) * unit;
  const table: number[] = [];
  for (let i = 0; i < widths.size(); i++) table.push((numOf(ctx, widths.get(i)) ?? 0) * unit);
  return { bytes: 1, exact: true, width: (code) => table[code - first] ?? missing };
}

function compositeFont(ctx: PDFContext, dict: PDFDict): FontInfo {
  const encoding = dict.get(N("Encoding")) ? ctx.lookup(dict.get(N("Encoding"))) : undefined;
  const identity = encoding instanceof PDFName && /Identity-[HV]/.test(encoding.toString());
  const kids = dict.lookupMaybe(N("DescendantFonts"), PDFArray);
  const cid = kids && kids.size() ? ctx.lookup(kids.get(0)) : undefined;
  const map = new Map<number, number>();
  let dw = 1;
  if (cid instanceof PDFDict) {
    dw = (numOf(ctx, cid.get(N("DW"))) ?? 1000) / 1000;
    const w = cid.lookupMaybe(N("W"), PDFArray);
    if (w) {
      let i = 0;
      while (i < w.size()) {
        const c = numOf(ctx, w.get(i)) ?? 0;
        const next = i + 1 < w.size() ? ctx.lookup(w.get(i + 1)) : undefined;
        if (next instanceof PDFArray) {
          for (let k = 0; k < next.size(); k++) map.set(c + k, (numOf(ctx, next.get(k)) ?? 0) / 1000);
          i += 2;
        } else {
          const last = numOf(ctx, w.get(i + 1)) ?? c;
          const width = (numOf(ctx, w.get(i + 2)) ?? 0) / 1000;
          if (last - c < 70000) for (let k = c; k <= last; k++) map.set(k, width);
          i += 3;
        }
      }
    }
  }
  return { bytes: 2, exact: identity, width: (code) => map.get(code) ?? dw };
}

/** Font lookup for one resource dictionary (`/Font`), cached per font object. */
export function fontLookup(ctx: PDFContext, resources: PDFDict | undefined, cache = new Map<PDFObject, FontInfo>()): (name: string) => FontInfo | undefined {
  const fonts = resources?.lookupMaybe(N("Font"), PDFDict);
  return (name) => {
    const ref = fonts?.get(N(name));
    if (!ref) return undefined;
    const hit = cache.get(ref);
    if (hit) return hit;
    let info: FontInfo | undefined;
    try {
      const dict = ctx.lookup(ref);
      if (dict instanceof PDFDict) info = dict.get(N("Subtype"))?.toString() === "/Type0" ? compositeFont(ctx, dict) : simpleFont(ctx, dict);
    } catch {
      info = undefined;
    }
    if (info) cache.set(ref, info);
    return info;
  };
}
