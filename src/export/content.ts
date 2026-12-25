// Reads a PDF content stream, follows the text position of every text-showing
// operator, and writes the stream back without the ones the caller wants gone.
// Used by the mirror-translation export: the original sentences of a translated
// block are taken out of the page itself (not painted over), so nothing shows
// through and nothing stays behind for text selection.
//
// Pure: bytes in, bytes out. Fonts are described by the caller (FontInfo).

export type Matrix = [number, number, number, number, number, number];

/** How wide the codes of one font are. */
export interface FontInfo {
  /** Bytes per character code (2 for Type0 fonts). */
  bytes: 1 | 2;
  /** Advance of one code in text-space units at font size 1. */
  width(code: number): number;
  /** False when the widths are an estimate (font without a width table). */
  exact: boolean;
}

/** One shown string, in the page's default user space. */
export interface Shown {
  /** Start of the baseline. */
  x: number;
  y: number;
  /** End of the baseline. */
  ex: number;
  ey: number;
  /** Font height. */
  size: number;
  /** Whether the end point comes from real glyph widths. */
  exact: boolean;
  /** Text rendering mode 3 (invisible, e.g. an OCR layer). */
  invisible: boolean;
}

export interface StripResult {
  bytes: Uint8Array;
  removed: number;
  kept: number;
  /** Strings that should have gone but could not be cut out without moving their neighbours. */
  stuck: number;
  /** Largest share of the unit square an image painted, as [x0, y0, x1, y1] boxes in user space. */
  images: [number, number, number, number][];
  /** Names of form XObjects painted by the stream, with the matrix in effect. */
  forms: { name: string; ctm: Matrix }[];
  /** `q` operators left open at the end. */
  openQ: number;
}

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/** `m` first, then `n`. */
export function mul(m: Matrix, n: Matrix): Matrix {
  return [
    m[0] * n[0] + m[1] * n[2],
    m[0] * n[1] + m[1] * n[3],
    m[2] * n[0] + m[3] * n[2],
    m[2] * n[1] + m[3] * n[3],
    m[4] * n[0] + m[5] * n[2] + n[4],
    m[4] * n[1] + m[5] * n[3] + n[5],
  ];
}

export function apply(m: Matrix, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

// ------------------------------------------------------------ tokens ----

type Tok =
  | { t: "num"; v: number; a: number; b: number }
  | { t: "name"; v: string; a: number; b: number }
  | { t: "str"; v: Uint8Array; a: number; b: number }
  | { t: "arr"; v: Tok[]; a: number; b: number }
  | { t: "dict"; a: number; b: number }
  | { t: "op"; v: string; a: number; b: number };

const WS = new Uint8Array(256);
for (const c of [0, 9, 10, 12, 13, 32]) WS[c] = 1;
const DELIM = new Uint8Array(256);
for (const c of "()<>[]{}/%") DELIM[c.charCodeAt(0)] = 1;

const hexVal = (c: number) => (c >= 48 && c <= 57 ? c - 48 : c >= 65 && c <= 70 ? c - 55 : c >= 97 && c <= 102 ? c - 87 : -1);

class Lexer {
  i = 0;
  constructor(readonly s: Uint8Array) {}

  private skip() {
    const s = this.s;
    for (;;) {
      while (this.i < s.length && WS[s[this.i]]) this.i++;
      if (s[this.i] !== 37 /* % */) return;
      while (this.i < s.length && s[this.i] !== 10 && s[this.i] !== 13) this.i++;
    }
  }

  next(): Tok | null {
    this.skip();
    const s = this.s;
    const a = this.i;
    if (a >= s.length) return null;
    const c = s[a];
    if (c === 40 /* ( */) return this.literal();
    if (c === 60 /* < */) return s[a + 1] === 60 ? this.dict() : this.hex();
    if (c === 91 /* [ */) {
      this.i++;
      const v: Tok[] = [];
      for (;;) {
        this.skip();
        if (this.i >= s.length) break;
        if (s[this.i] === 93 /* ] */) {
          this.i++;
          break;
        }
        const t = this.next();
        if (!t) break;
        v.push(t);
      }
      return { t: "arr", v, a, b: this.i };
    }
    if (c === 47 /* / */) {
      this.i++;
      while (this.i < s.length && !WS[s[this.i]] && !DELIM[s[this.i]]) this.i++;
      return { t: "name", v: latin(s, a + 1, this.i), a, b: this.i };
    }
    if (c === 93 || c === 62 || c === 41 || c === 123 || c === 125) {
      // stray closer: pass it through as an operator so the bytes are kept
      this.i++;
      return { t: "op", v: String.fromCharCode(c), a, b: this.i };
    }
    while (this.i < s.length && !WS[s[this.i]] && !DELIM[s[this.i]]) this.i++;
    if (this.i === a) this.i++; // never stall
    const word = latin(s, a, this.i);
    if ((c >= 48 && c <= 57) || c === 43 || c === 45 || c === 46) {
      const v = Number.parseFloat(word);
      if (!Number.isNaN(v)) return { t: "num", v, a, b: this.i };
    }
    return { t: "op", v: word, a, b: this.i };
  }

  private literal(): Tok {
    const s = this.s;
    const a = this.i++;
    const out: number[] = [];
    let depth = 1;
    while (this.i < s.length) {
      let c = s[this.i++];
      if (c === 92 /* \ */) {
        c = s[this.i++];
        if (c === 110) out.push(10);
        else if (c === 114) out.push(13);
        else if (c === 116) out.push(9);
        else if (c === 98) out.push(8);
        else if (c === 102) out.push(12);
        else if (c >= 48 && c <= 55) {
          let v = c - 48;
          for (let k = 0; k < 2 && s[this.i] >= 48 && s[this.i] <= 55; k++) v = v * 8 + (s[this.i++] - 48);
          out.push(v & 255);
        } else if (c === 13) {
          if (s[this.i] === 10) this.i++; // line continuation
        } else if (c !== 10 && c !== undefined) out.push(c);
      } else if (c === 40) {
        depth++;
        out.push(c);
      } else if (c === 41) {
        if (--depth === 0) break;
        out.push(c);
      } else out.push(c);
    }
    return { t: "str", v: Uint8Array.from(out), a, b: this.i };
  }

  private hex(): Tok {
    const s = this.s;
    const a = this.i++;
    const out: number[] = [];
    let hi = -1;
    while (this.i < s.length && s[this.i] !== 62) {
      const v = hexVal(s[this.i++]);
      if (v < 0) continue;
      if (hi < 0) hi = v;
      else {
        out.push(hi * 16 + v);
        hi = -1;
      }
    }
    if (hi >= 0) out.push(hi * 16);
    this.i++; // >
    return { t: "str", v: Uint8Array.from(out), a, b: this.i };
  }

  private dict(): Tok {
    const s = this.s;
    const a = this.i;
    this.i += 2;
    for (;;) {
      this.skip();
      if (this.i >= s.length) break;
      if (s[this.i] === 62 && s[this.i + 1] === 62) {
        this.i += 2;
        break;
      }
      if (!this.next()) break;
    }
    return { t: "dict", a, b: this.i };
  }

  /** After `BI`: jump past the image data to just after `EI`. */
  skipInlineImage() {
    const s = this.s;
    // key/value pairs up to ID
    for (;;) {
      this.skip();
      if (this.i >= s.length) return;
      if (s[this.i] === 73 && s[this.i + 1] === 68 && (WS[s[this.i + 2]] || this.i + 2 >= s.length)) {
        this.i += 3;
        break;
      }
      if (!this.next()) return;
    }
    // data up to a whitespace-delimited EI that is followed by something that can start an operator
    for (let k = this.i; k < s.length - 1; k++) {
      if (s[k] !== 69 || s[k + 1] !== 73) continue;
      if (k > 0 && !WS[s[k - 1]]) continue;
      const after = s[k + 2];
      if (after !== undefined && !WS[after]) continue;
      this.i = k + 2;
      return;
    }
    this.i = s.length;
  }
}

function latin(s: Uint8Array, a: number, b: number) {
  let out = "";
  for (let i = a; i < b; i++) out += String.fromCharCode(s[i]);
  return out;
}

// ------------------------------------------------------------- state ----

interface GState {
  ctm: Matrix;
  font: FontInfo | undefined;
  fs: number;
  tc: number;
  tw: number;
  th: number; // horizontal scaling as a factor
  tl: number;
  rise: number;
  mode: number;
}

const enc = (s: string) => {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 255;
  return out;
};

const num = (v: number) => {
  if (!Number.isFinite(v)) return "0";
  const s = v.toFixed(4);
  return s.includes(".") ? s.replace(/0+$/, "").replace(/\.$/, "") : s;
};

interface Part {
  /** A string of the operator (a/b: its bytes in the stream), or a kerning number. */
  str?: { a: number; b: number; w: number; exact: boolean; remove: boolean; fresh: boolean };
  num?: number;
}
interface Show {
  a: number;
  b: number;
  /** Operators to keep in front when the strings go (`'` and `"` also move to the next line). */
  prefix: string;
  parts: Part[];
  fs: number;
  th: number;
}

/**
 * Walks the stream once. `decide` is asked about every shown string (for `TJ`,
 * every string of the array) and returns true when it must go.
 *
 * A removed string is replaced by the same advance, so whatever follows on the
 * line keeps its place. When the advance is only an estimate and text that
 * stays depends on it, the string is left in and counted as `stuck`.
 */
export function stripText(src: Uint8Array, fontOf: (name: string) => FontInfo | undefined, decide: (s: Shown) => boolean, base: Matrix = IDENTITY): StripResult {
  const lex = new Lexer(src);
  const stack: GState[] = [];
  let g: GState = { ctm: base, font: undefined, fs: 0, tc: 0, tw: 0, th: 1, tl: 0, rise: 0, mode: 0 };
  let tm: Matrix = IDENTITY;
  let tlm: Matrix = IDENTITY;
  let fresh = true; // the next string starts at a position set explicitly
  const shows: Show[] = [];
  const res: StripResult = { bytes: src, removed: 0, kept: 0, stuck: 0, images: [], forms: [], openQ: 0 };

  const advance = (bytes: Uint8Array): { w: number; exact: boolean } => {
    const f = g.font;
    const step = f?.bytes ?? 1;
    let w = 0;
    for (let i = 0; i + step <= bytes.length; i += step) {
      const code = step === 2 ? (bytes[i] << 8) | bytes[i + 1] : bytes[i];
      w += (f ? f.width(code) : 0.5) * g.fs + g.tc + (step === 1 && code === 32 ? g.tw : 0);
    }
    return { w: w * g.th, exact: !!f?.exact };
  };
  const shown = (w: number, exact: boolean): Shown => {
    const m = mul(tm, g.ctm);
    const [x, y] = apply(m, 0, g.rise);
    const [ex, ey] = apply(m, w, g.rise);
    return { x, y, ex, ey, size: Math.hypot(m[2] * g.fs, m[3] * g.fs), exact, invisible: g.mode === 3 };
  };
  const move = (w: number) => {
    tm = mul([1, 0, 0, 1, w, 0], tm);
  };
  const newLine = (tx: number, ty: number) => {
    tlm = mul([1, 0, 0, 1, tx, ty], tlm);
    tm = tlm;
    fresh = true;
  };
  const string = (t: Tok & { t: "str" }): Part => {
    const { w, exact } = advance(t.v);
    const part: Part = { str: { a: t.a, b: t.b, w, exact, remove: decide(shown(w, exact)), fresh } };
    fresh = false;
    move(w);
    return part;
  };

  const operands: Tok[] = [];
  for (;;) {
    const t = lex.next();
    if (!t) break;
    if (t.t !== "op") {
      operands.push(t);
      continue;
    }
    const a = operands.length ? operands[0].a : t.a;
    const n = (k: number) => {
      const o = operands[operands.length - k];
      return o && o.t === "num" ? o.v : 0;
    };
    switch (t.v) {
      case "q":
        stack.push({ ...g });
        break;
      case "Q":
        if (stack.length) g = stack.pop()!;
        break;
      case "cm":
        g.ctm = mul([n(6), n(5), n(4), n(3), n(2), n(1)], g.ctm);
        break;
      case "BT":
        tm = tlm = IDENTITY;
        fresh = true;
        break;
      case "Tf": {
        const name = operands[operands.length - 2];
        g.font = name && name.t === "name" ? fontOf(name.v) : undefined;
        g.fs = n(1);
        break;
      }
      case "Tc":
        g.tc = n(1);
        break;
      case "Tw":
        g.tw = n(1);
        break;
      case "Tz":
        g.th = n(1) / 100 || 1;
        break;
      case "TL":
        g.tl = n(1);
        break;
      case "Ts":
        g.rise = n(1);
        break;
      case "Tr":
        g.mode = n(1);
        break;
      case "Td":
        newLine(n(2), n(1));
        break;
      case "TD":
        g.tl = -n(1);
        newLine(n(2), n(1));
        break;
      case "Tm":
        tm = tlm = [n(6), n(5), n(4), n(3), n(2), n(1)];
        fresh = true;
        break;
      case "T*":
        newLine(0, -g.tl);
        break;
      case "Tj":
      case "'":
      case '"': {
        let prefix = "";
        if (t.v === '"') {
          g.tw = n(3);
          g.tc = n(2);
          prefix = `${num(g.tw)} Tw ${num(g.tc)} Tc T* `;
        } else if (t.v === "'") prefix = "T* ";
        if (t.v !== "Tj") newLine(0, -g.tl);
        const s = operands[operands.length - 1];
        if (s && s.t === "str") shows.push({ a, b: t.b, prefix, parts: [string(s)], fs: g.fs, th: g.th });
        break;
      }
      case "TJ": {
        const arr = operands[operands.length - 1];
        if (!arr || arr.t !== "arr") break;
        const parts: Part[] = [];
        for (const el of arr.v) {
          if (el.t === "num") {
            move((-el.v / 1000) * g.fs * g.th);
            parts.push({ num: el.v });
          } else if (el.t === "str") parts.push(string(el));
        }
        shows.push({ a, b: t.b, prefix: "", parts, fs: g.fs, th: g.th });
        break;
      }
      case "Do": {
        const name = operands[operands.length - 1];
        if (name && name.t === "name") res.forms.push({ name: name.v, ctm: g.ctm });
        break;
      }
      case "BI":
        lex.skipInlineImage();
        break;
      default:
        break;
    }
    operands.length = 0;
  }
  res.openQ = stack.length;

  // An estimated advance cannot stand in for a removed string when text that
  // stays follows it on the same line: that text would move. Leave those in.
  let keptAfter = false;
  for (let i = shows.length - 1; i >= 0; i--) {
    const parts = shows[i].parts;
    for (let k = parts.length - 1; k >= 0; k--) {
      const s = parts[k].str;
      if (!s) continue;
      if (s.remove && !s.exact && keptAfter) {
        s.remove = false;
        res.stuck++;
      }
      if (!s.remove) keptAfter = true;
      if (s.fresh) keptAfter = false;
    }
  }

  const out: Uint8Array[] = [];
  let cursor = 0;
  for (const sh of shows) {
    const strs = sh.parts.filter((p) => p.str).map((p) => p.str!);
    const gone = strs.filter((s) => s.remove).length;
    res.removed += gone;
    res.kept += strs.length - gone;
    if (!gone) continue;
    out.push(src.subarray(cursor, sh.a));
    cursor = sh.b;
    const body: Uint8Array[] = [];
    let any = false;
    for (const p of sh.parts) {
      if (p.num !== undefined) body.push(enc(`${num(p.num)} `));
      else if (p.str && !p.str.remove) {
        body.push(src.subarray(p.str.a, p.str.b));
        any = true;
      } else if (p.str && p.str.exact && p.str.w !== 0 && sh.fs !== 0) {
        body.push(enc(`${num((-p.str.w / sh.th / sh.fs) * 1000)} `));
        any = true;
      }
    }
    out.push(enc(sh.prefix));
    if (any) {
      out.push(enc("["));
      out.push(...body);
      out.push(enc("]TJ"));
    }
  }
  if (!out.length) return res;
  out.push(src.subarray(cursor));
  let len = 0;
  for (const p of out) len += p.length;
  const bytes = new Uint8Array(len);
  let o = 0;
  for (const p of out) {
    bytes.set(p, o);
    o += p.length;
  }
  res.bytes = bytes;
  return res;
}
