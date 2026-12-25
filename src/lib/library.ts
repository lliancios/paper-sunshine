"use client";
// Library upkeep that runs by itself when the library is open:
// 1. titles matched to the wrong paper by an older lookup are checked again;
// 2. entries without a PDF fold into the same paper that already has its file;
// 3. entries that carry a link to their PDF (`pdfUrl`, e.g. a cloud drive
//    share link) download it and go through the normal import.
import { create } from "zustand";
import { ApiError, fetchPdfBlob } from "./api";
import { db } from "./db";
import { mergePlaceholders } from "./dupes";
import { importPdf, verifyTitles } from "./pipeline";

export type LinkedState = "waiting" | "downloading" | "error";
interface Linked {
  state: Record<string, LinkedState>;
  error: Record<string, string>;
  set: (id: string, st: LinkedState | null, error?: string) => void;
}
export const useLinked = create<Linked>((set) => ({
  state: {},
  error: {},
  set: (id, st, error) =>
    set((cur) => {
      const state = { ...cur.state };
      const err = { ...cur.error };
      if (st) state[id] = st;
      else delete state[id];
      if (error) err[id] = error;
      else delete err[id];
      return { state, error: err };
    }),
}));

const FAILED = "ps-pdfurl-failed";
const RETRY_AFTER = 6 * 3600_000;
function failures(): Record<string, number> {
  try {
    return JSON.parse(localStorage.getItem(FAILED) ?? "{}") as Record<string, number>;
  } catch {
    return {};
  }
}
function setFailure(id: string, at: number | null) {
  try {
    const f = failures();
    if (at) f[id] = at;
    else delete f[id];
    localStorage.setItem(FAILED, JSON.stringify(f));
  } catch {
    /* private mode */
  }
}

let fetching = false;

/** Downloads the PDFs of entries that link to one. `only` retries a single entry right away. */
export async function fetchLinkedPdfs(only?: string): Promise<number> {
  if (fetching) return 0;
  fetching = true;
  let done = 0;
  try {
    const failed = failures();
    const list = (await db.papers.filter((p) => !p.deleted && !p.hasFile && !!p.pdfUrl).toArray())
      .filter((p) => (only ? p.id === only : !failed[p.id] || Date.now() - failed[p.id] > RETRY_AFTER))
      .sort((a, b) => a.addedAt - b.addedAt);
    const link = useLinked.getState();
    for (const p of list) link.set(p.id, "waiting");
    // Entries that failed a short while ago are not retried on every visit, but still say what happened.
    if (!only) for (const id of Object.keys(failed)) if (!list.some((p) => p.id === id) && !link.state[id]) link.set(id, "error", "上次下載失敗");
    for (const p of list) {
      const cur = await db.papers.get(p.id);
      if (!cur || cur.deleted || cur.hasFile || !cur.pdfUrl) {
        link.set(p.id, null);
        continue;
      }
      link.set(p.id, "downloading");
      try {
        const blob = await fetchPdfBlob(cur.pdfUrl, true);
        const name = `${cur.title.replace(/[\\/:*?"<>|]+/g, " ").slice(0, 80).trim() || "paper"}.pdf`;
        // Reading-list entries arrive many at once: summary first, translate when opened.
        await importPdf(blob, name, { targetId: cur.id, folderId: cur.folderId, extra: { triage: true } });
        setFailure(p.id, null);
        link.set(p.id, null);
        done++;
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) {
          for (const q of list) link.set(q.id, null);
          break; // passcode needed: try again after sign-in
        }
        setFailure(p.id, Date.now());
        link.set(p.id, "error", e instanceof Error ? e.message : String(e));
      }
    }
  } finally {
    fetching = false;
  }
  return done;
}

let tidying: Promise<void> | null = null;

/** Runs the three upkeep steps once; calls made while it runs share the same pass. */
export function tidyLibrary(): Promise<void> {
  tidying ??= (async () => {
    try {
      if (navigator.onLine) await verifyTitles().catch(() => 0);
      await mergePlaceholders().catch(() => 0);
      if (navigator.onLine) await fetchLinkedPdfs().catch(() => 0);
    } finally {
      tidying = null;
    }
  })();
  return tidying;
}
