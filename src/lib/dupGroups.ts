// The pure half of duplicate handling (no database): which papers are the same
// work, and what the kept one takes over. Tested in `npm test`.
import type { Paper } from "./db";
import { normTitle } from "./titleMatch";

export const normDoi = (d?: string | null) =>
  d
    ?.trim()
    .toLowerCase()
    .replace(/^https?:\/\/(dx\.)?doi\.org\//, "")
    .replace(/^doi:\s*/, "") || undefined;

function sameTitle(a: Paper, b: Paper): boolean {
  const ta = normTitle(a.title);
  const tb = normTitle(b.title);
  if (ta !== tb || ta.length < 8) return false;
  // A short title ("Brand community") needs the year too; a long one only must not disagree.
  if (ta.length < 20) return !!a.year && a.year === b.year;
  return !a.year || !b.year || a.year === b.year;
}

/** Groups (of two or more) that are the same work: same file, same DOI, or same title and year. */
export function duplicateGroups(papers: Paper[]): Paper[][] {
  const live = papers.filter((p) => !p.deleted);
  const parent = new Map<string, string>(live.map((p) => [p.id, p.id]));
  const find = (x: string): string => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    parent.set(x, r);
    return r;
  };
  const union = (a: string, b: string) => parent.set(find(a), find(b));
  const first = new Map<string, string>();
  const byTitle = new Map<string, Paper[]>();
  for (const p of live) {
    const keys: string[] = [];
    if (p.hash) keys.push(`h:${p.hash}`);
    const doi = normDoi(p.doi);
    if (doi) keys.push(`d:${doi}`);
    for (const k of keys) {
      const f = first.get(k);
      if (f) union(p.id, f);
      else first.set(k, p.id);
    }
    const t = normTitle(p.title);
    if (t.length >= 8) byTitle.set(t, [...(byTitle.get(t) ?? []), p]);
  }
  for (const list of byTitle.values()) {
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) if (sameTitle(list[i], list[j])) union(list[i].id, list[j].id);
  }
  const groups = new Map<string, Paper[]>();
  for (const p of live) {
    const r = find(p.id);
    groups.set(r, [...(groups.get(r) ?? []), p]);
  }
  return [...groups.values()].filter((g) => g.length > 1);
}

/** What the kept paper takes over from the one being removed (only where it has nothing itself). */
export function foldMeta(keep: Paper, other: Paper, authoritative = false): Partial<Paper> {
  const patch: Partial<Paper> = {};
  const take = <K extends keyof Paper>(k: K) => {
    const cur = keep[k];
    const empty = cur === undefined || cur === null || cur === "" || (Array.isArray(cur) && !cur.length);
    if (empty && other[k] !== undefined && other[k] !== null && other[k] !== "") patch[k] = other[k];
  };
  for (const k of ["doi", "authors", "year", "journal", "issn", "volume", "issue", "firstPage", "lastPage", "openalexId", "abstract", "oaPdf", "landing", "zotero", "folderId", "note", "titleZh", "pdfUrl"] as const) take(k);
  const tags = [...new Set([...keep.tags, ...other.tags])];
  if (tags.length !== keep.tags.length) patch.tags = tags;
  if (other.rating > keep.rating) patch.rating = other.rating;
  if ((other.lastOpenedAt ?? 0) > (keep.lastOpenedAt ?? 0)) patch.lastOpenedAt = other.lastOpenedAt;
  if (other.addedAt < keep.addedAt) patch.addedAt = other.addedAt;
  // An entry made from a reading list or a DOI carries checked bibliographic data.
  // It wins when the kept paper was never matched, or when the entry is known
  // to be this very file (authoritative: its own linked PDF turned out to be here).
  const checked = other.authors.length > 0 && !!other.title && (!other.hasFile || authoritative);
  if (checked && (authoritative || !keep.openalexId)) {
    const o = patch as Record<string, unknown>;
    for (const k of ["title", "authors", "year", "journal", "volume", "issue", "firstPage", "lastPage", "doi"] as const) if (other[k] !== undefined) o[k] = other[k];
    if (authoritative && normDoi(keep.doi) !== normDoi(other.doi)) {
      // The old match was another paper: drop what came with it and look this one up again by DOI.
      o.openalexId = other.openalexId;
      o.abstract = other.abstract;
      o.metaDone = !!other.openalexId;
    } else if (!keep.metaDone) o.metaDone = other.metaDone ?? false;
    o.metaV = 3;
  }
  return patch;
}
