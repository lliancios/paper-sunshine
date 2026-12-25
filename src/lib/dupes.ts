// Duplicate papers: the same PDF imported on two devices, a DOI entry plus an
// uploaded file, or a reading-list entry for a paper that is already here.
// Grouping is pure (tested in npm test); merging keeps every highlight and note.
import { type Paper, db, deletePaper } from "./db";
import { duplicateGroups, foldMeta, normDoi } from "./dupGroups";

export { duplicateGroups, foldMeta, normDoi } from "./dupGroups";

/** Highlights, handwriting, explanations, chats and notes on a paper. */
export async function userDataCount(paperId: string): Promise<number> {
  const [h, e, c, i, n] = await Promise.all([
    db.highlights.where("paperId").equals(paperId).filter((x) => !x.deleted).count(),
    db.explanations.where("paperId").equals(paperId).filter((x) => !x.deleted).count(),
    db.chats.where("paperId").equals(paperId).filter((x) => !x.deleted).count(),
    db.ink.where("paperId").equals(paperId).filter((x) => !x.deleted).count(),
    db.notes.get(paperId),
  ]);
  return h + e + c + i + (n?.text?.trim() ? 1 : 0);
}

export type MergeResult = "merged" | "kept";

/**
 * Folds `other` into `keep`. Annotations move only when both are the same file
 * (same sentence ids); a different file that has annotations stays untouched.
 */
export async function mergeInto(keep: Paper, other: Paper, opts: { authoritative?: boolean } = {}): Promise<MergeResult> {
  const sameFile = !!keep.hash && keep.hash === other.hash;
  const used = other.hasFile ? await userDataCount(other.id) : 0;
  if (used && !sameFile) return "kept";
  const now = Date.now();
  if (used) {
    await db.transaction("rw", [db.highlights, db.explanations, db.chats, db.ink, db.notes], async () => {
      await db.highlights.where("paperId").equals(other.id).modify({ paperId: keep.id, updatedAt: now });
      await db.explanations.where("paperId").equals(other.id).modify({ paperId: keep.id, updatedAt: now });
      await db.chats.where("paperId").equals(other.id).modify({ paperId: keep.id, updatedAt: now });
      await db.ink.where("paperId").equals(other.id).modify({ paperId: keep.id, updatedAt: now });
      const [mine, theirs] = await Promise.all([db.notes.get(keep.id), db.notes.get(other.id)]);
      if (theirs?.text?.trim()) {
        const text = mine?.text?.trim() ? `${mine.text.trim()}\n\n${theirs.text.trim()}` : theirs.text;
        await db.notes.put({ paperId: keep.id, text, updatedAt: now });
      }
    });
  }
  if (sameFile) await adoptLocalData(other.id, keep.id);
  // Same file but a different identity: the copy whose title was checked against the PDF (metaV 3) is right.
  const verified = sameFile && (other.metaV ?? 1) >= 3 && (keep.metaV ?? 1) < 3 && normDoi(keep.doi) !== normDoi(other.doi);
  const patch = foldMeta(keep, other, opts.authoritative || verified);
  await db.papers.update(keep.id, { ...patch, updatedAt: now });
  await deletePaper(other.id);
  return "merged";
}

/**
 * Same file under two ids: what this device holds for the one being removed
 * (the PDF, its parsed layout, translations, summaries) moves to the kept id
 * wherever the kept one has nothing, so nothing is downloaded or translated twice.
 */
async function adoptLocalData(from: string, to: string) {
  const [toFile, fromFile, toModel, fromModel] = await Promise.all([db.files.get(to), db.files.get(from), db.models.get(to), db.models.get(from)]);
  if (!toFile && fromFile) await db.files.put({ paperId: to, blob: fromFile.blob });
  if (!toModel && fromModel) await db.models.put({ ...fromModel, paperId: to });
  if (!(await db.translations.where("paperId").equals(to).count())) {
    const [tr, ps, hl] = await Promise.all([
      db.translations.where("paperId").equals(from).toArray(),
      db.pageStatus.where("paperId").equals(from).toArray(),
      db.autohl.where("paperId").equals(from).toArray(),
    ]);
    if (tr.length) await db.translations.bulkPut(tr.map((r) => ({ ...r, paperId: to })));
    if (ps.length) await db.pageStatus.bulkPut(ps.map((r) => ({ ...r, paperId: to })));
    if (hl.length && !(await db.autohl.where("paperId").equals(to).count())) await db.autohl.bulkPut(hl.map((r) => ({ ...r, paperId: to })));
  }
  const [ov, op, job] = await Promise.all([db.overviews.get(from), db.onepagers.get(from), db.jobs.get(from)]);
  if (ov && !(await db.overviews.get(to))) await db.overviews.put({ ...ov, paperId: to });
  if (op && !(await db.onepagers.get(to))) await db.onepagers.put({ ...op, paperId: to });
  if (job && !(await db.jobs.get(to))) await db.jobs.put({ ...job, paperId: to });
}

async function pickKeep(group: Paper[]): Promise<Paper> {
  const scored = await Promise.all(group.map(async (p) => ({ p, used: p.hasFile ? await userDataCount(p.id) : 0 })));
  scored.sort((a, b) => Number(b.p.hasFile) - Number(a.p.hasFile) || b.used - a.used || (b.p.metaV ?? 1) - (a.p.metaV ?? 1) || (b.p.lastOpenedAt ?? 0) - (a.p.lastOpenedAt ?? 0) || a.p.addedAt - b.p.addedAt);
  return scored[0].p;
}

/** Merges every duplicate group. Returns how many papers were folded away and how many had to stay. */
export async function mergeDuplicates(): Promise<{ merged: number; kept: number }> {
  const papers = await db.papers.filter((p) => !p.deleted).toArray();
  let merged = 0;
  let kept = 0;
  for (const g of duplicateGroups(papers)) {
    let keep = await pickKeep(g);
    for (const p of g) {
      if (p.id === keep.id) continue;
      const r = await mergeInto(keep, p);
      if (r === "merged") merged++;
      else kept++;
      keep = (await db.papers.get(keep.id)) ?? keep;
    }
  }
  return { merged, kept };
}

/**
 * The safe subset, run automatically: an entry without a PDF (from a DOI, a
 * reading list or Zotero) whose paper is already in the library with its file.
 */
export async function mergePlaceholders(): Promise<number> {
  const papers = await db.papers.filter((p) => !p.deleted).toArray();
  let n = 0;
  for (const g of duplicateGroups(papers)) {
    const withFile = g.filter((p) => p.hasFile);
    const without = g.filter((p) => !p.hasFile);
    if (!without.length) continue;
    let keep = withFile.length ? await pickKeep(withFile) : [...without].sort((a, b) => a.addedAt - b.addedAt)[0];
    for (const p of without) {
      if (p.id === keep.id) continue;
      if ((await mergeInto(keep, p)) === "merged") n++;
      keep = (await db.papers.get(keep.id)) ?? keep;
    }
  }
  return n;
}
