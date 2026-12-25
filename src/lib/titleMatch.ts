// Title comparison shared by the metadata lookup (server), the title check
// that guards against a wrong bibliographic match, and duplicate detection.

export function normTitle(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9一-鿿]+/g, " ")
    .trim();
}

/** Dice coefficient on character bigrams of the normalised strings (0 to 1). */
export function dice(a: string, b: string): number {
  const bi = (s: string) => {
    const m = new Map<string, number>();
    for (let i = 0; i < s.length - 1; i++) m.set(s.slice(i, i + 2), (m.get(s.slice(i, i + 2)) ?? 0) + 1);
    return m;
  };
  const A = bi(normTitle(a));
  const B = bi(normTitle(b));
  let inter = 0;
  let total = 0;
  for (const [k, v] of A) (inter += Math.min(v, B.get(k) ?? 0)), (total += v);
  for (const v of B.values()) total += v;
  return total ? (2 * inter) / total : 0;
}

/** Best similarity between a title and any of the candidates. */
export function bestMatch(title: string, candidates: (string | undefined | null)[]): number {
  let best = 0;
  for (const c of candidates) if (c) best = Math.max(best, dice(title, c));
  // A candidate that contains the whole title (or the reverse) is a match even
  // when one side carries a subtitle the other lacks.
  const t = normTitle(title);
  if (t.length >= 16) for (const c of candidates) if (c && (normTitle(c).includes(t) || (normTitle(c).length >= 16 && t.includes(normTitle(c))))) best = Math.max(best, 0.9);
  return best;
}

/** Looks like a file name or tool output rather than a paper title. */
export function fileLikeTitle(title: string, fileName?: string): boolean {
  const t = title.trim();
  if (t.length < 8) return true;
  if (/\.(pdf|docx?|tex|indd|dvi|ps)$/i.test(t)) return true;
  if (/^(microsoft word|untitled|doi[: ]|10\.\d{4,}\/|sci-hub|scan|document\d*$|full ?text)/i.test(t)) return true;
  if (fileName && normTitle(t) === normTitle(fileName.replace(/\.pdf$/i, ""))) return /[_\d]{3,}|^\S+$/.test(t) || !/\s/.test(t);
  if (!/\s/.test(t) && /[_\-.]/.test(t)) return true; // one token with separators: a file name
  return false;
}

/**
 * Same journal, year and first page is not proof of the same paper: two issues
 * of one volume can both start on page 70. With titles read from the PDF, the
 * candidate must look like one of them; without any, only a lone candidate is
 * trusted.
 */
export function pickByTitle<T>(items: T[], titleOf: (x: T) => string | undefined | null, titles: string[]): T | null {
  if (!items.length) return null;
  if (!titles.length) return items.length === 1 ? items[0] : null;
  let best: T | null = null;
  let bs = 0;
  for (const w of items) {
    const s = bestMatch(titleOf(w) ?? "", titles);
    if (s > bs) (best = w), (bs = s);
  }
  return bs >= 0.6 ? best : null;
}
