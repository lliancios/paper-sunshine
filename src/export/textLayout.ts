// Line breaking for the exported PDF: mixed Chinese and Latin text set into a
// box of a given width. Works in em units, so one pass over the text serves
// every font size the fitting loop tries. Pure (the caller supplies advances).

/** Advance of one character (a code point as a string) in em. */
export type Advance = (ch: string) => number;

export interface Atom {
  /** Characters that must stay on one line. */
  text: string;
  /** Width in em. */
  w: number;
  space: boolean;
  /** Offset of the first character in the paragraph string (UTF-16). */
  i: number;
  /** A Chinese character (or other full-width glyph): the gap after it may stretch. */
  wide: boolean;
}

export interface Line {
  atoms: Atom[];
  /** Left edge of each atom in em, after indent and justification. */
  xs: number[];
  /** Natural width of the line in em (without the indent). */
  width: number;
  /** Last line of the paragraph (never justified). */
  last: boolean;
}

// may not start a line
const NO_START = new Set("、。，．：；？！）〕］｝〉》」』】…‥·・％‰’”)]},.:;?!%~～");
// may not end a line
const NO_END = new Set("（〔［｛〈《「『【‘“([{");

export function isWide(cp: number) {
  return (
    (cp >= 0x2e80 && cp <= 0x9fff) || // radicals, kana, CJK symbols and punctuation, Han
    (cp >= 0xac00 && cp <= 0xd7af) || // Hangul
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe4f) ||
    (cp >= 0xff00 && cp <= 0xff60) || // full-width forms
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x20000 && cp <= 0x3ffff)
  );
}

/** True when the text holds at least one Han, kana or Hangul character. */
export function hasCjk(text: string) {
  return /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\uf900-\ufaff]/.test(text);
}

/** Splits a paragraph into the smallest pieces a line may be made of. */
export function atomize(text: string, adv: Advance): Atom[] {
  const raw: Atom[] = [];
  let word: Atom | null = null;
  let i = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (ch === " " || ch === "\u00a0" || ch === "\t" || ch === "\n" || ch === "\r") {
      word = null;
      if (raw.length && !raw[raw.length - 1].space) raw.push({ text: " ", w: adv(" "), space: true, i, wide: false });
    } else if (isWide(cp)) {
      word = null;
      raw.push({ text: ch, w: adv(ch), space: false, i, wide: true });
    } else if (word) {
      word.text += ch;
      word.w += adv(ch);
    } else {
      word = { text: ch, w: adv(ch), space: false, i, wide: false };
      raw.push(word);
    }
    i += ch.length;
  }
  while (raw.length && raw[raw.length - 1].space) raw.pop();
  // Kinsoku: closing marks stay with what precedes them, opening marks with what follows.
  const out: Atom[] = [];
  let carry: Atom | null = null; // an opening mark waiting for the next atom
  for (const a of raw) {
    if (a.space) {
      if (carry) {
        out.push(carry);
        carry = null;
      }
      out.push(a);
      continue;
    }
    let cur: Atom = a;
    if (carry) {
      cur = { text: carry.text + a.text, w: carry.w + a.w, space: false, i: carry.i, wide: a.wide };
      carry = null;
    }
    const prev = out[out.length - 1];
    if (prev && !prev.space && NO_START.has(Array.from(cur.text)[0])) {
      // peel the leading closing marks off and hang them on the previous atom
      const all = Array.from(cur.text);
      let k = 0;
      let w = 0;
      while (k < all.length && NO_START.has(all[k])) w += adv(all[k++]);
      const head = all.slice(0, k).join("");
      prev.text += head;
      prev.w += w;
      if (k === all.length) continue;
      cur = { text: all.slice(k).join(""), w: cur.w - w, space: false, i: cur.i + head.length, wide: cur.wide };
    }
    const chars = Array.from(cur.text);
    if (chars.length === 1 && NO_END.has(chars[0])) {
      carry = cur;
      continue;
    }
    out.push(cur);
  }
  if (carry) out.push(carry);
  return out;
}

/**
 * Greedy line breaking. `maxEm` is the box width, `indentEm` the indent of the
 * first line. With `justify`, every line but the last is stretched to the full
 * width (only between Chinese characters and at spaces, and only when the line
 * is nearly full).
 */
export function breakLines(atoms: Atom[], adv: Advance, maxEm: number, indentEm = 0, justify = false): Line[] {
  const lines: Line[] = [];
  let cur: Atom[] = [];
  let width = 0;
  let space: Atom | null = null;
  const limit = () => Math.max(1, maxEm - (lines.length === 0 ? indentEm : 0));
  const flush = (last: boolean) => {
    if (!cur.length) return;
    lines.push(place(cur, width, lines.length === 0 ? indentEm : 0, limit(), justify && !last, last));
    cur = [];
    width = 0;
    space = null;
  };
  for (const atom of atoms) {
    if (atom.space) {
      if (cur.length) space = atom;
      continue;
    }
    let a = atom;
    const lead = space ? space.w : 0;
    if (cur.length && width + lead + a.w > limit() + 1e-6) flush(false);
    // an atom wider than a whole line is cut character by character
    while (a.w > limit() + 1e-6 && Array.from(a.text).length > 1) {
      const chars = Array.from(a.text);
      let take = 0;
      let w = 0;
      const room = limit() - width - (cur.length && space ? space.w : 0);
      while (take < chars.length - 1 && w + adv(chars[take]) <= room + 1e-6) w += adv(chars[take++]);
      if (!take) {
        if (cur.length) {
          flush(false);
          continue;
        }
        take = 1;
        w = adv(chars[0]);
      }
      const head = chars.slice(0, take).join("");
      if (cur.length && space) {
        cur.push(space);
        width += space.w;
      }
      cur.push({ text: head, w, space: false, i: a.i, wide: a.wide });
      width += w;
      flush(false);
      a = { text: chars.slice(take).join(""), w: a.w - w, space: false, i: a.i + head.length, wide: a.wide };
    }
    if (cur.length && space) {
      cur.push(space);
      width += space.w;
    }
    space = null;
    cur.push(a);
    width += a.w;
  }
  flush(true);
  if (lines.length) lines[lines.length - 1].last = true;
  return lines;
}

function place(atoms: Atom[], width: number, indent: number, limit: number, justify: boolean, last: boolean): Line {
  const xs: number[] = [];
  let extra = 0;
  if (justify) {
    const slack = limit - width;
    // stretch points: a space, or the gap after a wide character / before one
    let points = 0;
    for (let k = 0; k < atoms.length - 1; k++) if (stretches(atoms[k], atoms[k + 1])) points++;
    if (points && slack > 0 && slack / points <= 0.13 && width >= limit * 0.85) extra = slack / points;
  }
  let x = indent;
  for (let k = 0; k < atoms.length; k++) {
    xs.push(x);
    x += atoms[k].w;
    if (extra && k < atoms.length - 1 && stretches(atoms[k], atoms[k + 1])) x += extra;
  }
  return { atoms, xs, width, last };
}

function stretches(a: Atom, b: Atom) {
  if (a.space) return true;
  if (b.space) return false; // the space itself takes the stretch
  return a.wide || b.wide;
}

/** x (em) of a paragraph offset on a line, or null when the offset is not on it. */
export function xAt(line: Line, offset: number, adv: Advance): number | null {
  const first = line.atoms[0];
  const lastAtom = line.atoms[line.atoms.length - 1];
  if (offset < first.i || offset > lastAtom.i + lastAtom.text.length) return null;
  for (let k = line.atoms.length - 1; k >= 0; k--) {
    const a = line.atoms[k];
    if (offset < a.i) continue;
    let x = line.xs[k];
    let i = a.i;
    for (const ch of a.text) {
      if (i >= offset) break;
      x += adv(ch);
      i += ch.length;
    }
    return x;
  }
  return line.xs[0];
}

/** End offset (exclusive) of a line in the paragraph string. */
export function lineEnd(line: Line) {
  const a = line.atoms[line.atoms.length - 1];
  return a.i + a.text.length;
}

export interface Fit {
  size: number;
  lines: Line[];
  /** The text did not fit even at the smallest size. */
  overflow: boolean;
}

/**
 * Largest font size (at most `maxSize`) at which the paragraph fits a box of
 * `width` x `height`; `lineFactor` is the line height as a multiple of the size.
 */
export function fitText(atoms: Atom[], adv: Advance, width: number, height: number, maxSize: number, lineFactor: number, opts: { indent?: number; justify?: boolean; minSize?: number } = {}): Fit {
  const minSize = Math.min(maxSize, opts.minSize ?? 3);
  const at = (size: number) => breakLines(atoms, adv, width / size, (opts.indent ?? 0) / size, opts.justify);
  const fits = (size: number, lines: Line[]) => lines.length * lineFactor * size <= height + 0.5;
  let lines = at(maxSize);
  if (fits(maxSize, lines)) return { size: maxSize, lines, overflow: false };
  let lo = minSize;
  let hi = maxSize;
  let best: Fit | null = null;
  for (let k = 0; k < 9; k++) {
    const mid = (lo + hi) / 2;
    lines = at(mid);
    if (fits(mid, lines)) {
      best = { size: mid, lines, overflow: false };
      lo = mid;
    } else hi = mid;
  }
  if (best) return best;
  lines = at(minSize);
  return { size: minSize, lines, overflow: !fits(minSize, lines) };
}
