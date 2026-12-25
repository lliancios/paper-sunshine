"use client";
// Download dialog of the reader: which layout, what to include, which pages.
// After the file is made it shows what the check found (pages, blocks that
// were translated, kept or painted over, leftovers).
import { useLiveQuery } from "dexie-react-hooks";
import { Check, Columns2, Download, FileText, Languages, Loader2, Share2 } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { download } from "@/lib/citation";
import { db } from "@/lib/db";
import { friendlyError } from "@/lib/api";
import { type ExportRequest, type ExportResult, canShareFiles, exportFileName, exportNotesMarkdown, exportNotesPdf, exportPaperPdf, saveBlob, shareBlob, warmExport } from "@/lib/exportPdf";
import type { ExportLayout } from "@/export/pdf";
import { useReader } from "@/store/reader";
import { Button, Modal, cx, toast } from "../ui";
import { useReaderData } from "./ReaderData";

/** "1-3, 7" (1-based) to page indices; null when the text is not a valid range. Empty means all pages. */
export function parseRange(text: string, pageCount: number): number[] | null | undefined {
  const t = text.trim();
  if (!t) return undefined;
  const out = new Set<number>();
  for (const part of t.split(/[,，、\s]+/).filter(Boolean)) {
    const m = /^(\d+)(?:\s*[-~–至到]\s*(\d+))?$/.exec(part);
    if (!m) return null;
    const a = Number(m[1]);
    const b = m[2] ? Number(m[2]) : a;
    if (a < 1 || b < a || b > pageCount) return null;
    for (let p = a; p <= b; p++) out.add(p - 1);
  }
  return [...out].sort((x, y) => x - y);
}

const LAYOUTS: { value: ExportLayout; title: string; text: string; icon: ReactNode }[] = [
  { value: "tgt", title: "譯文", text: "版面和原檔一樣，原文換成譯文。圖表、公式、參考文獻保持原樣。", icon: <Languages size={18} /> },
  { value: "both", title: "左右對照", text: "每頁左邊原文、右邊譯文，並排成一張。", icon: <Columns2 size={18} /> },
  { value: "src", title: "原文", text: "原檔不動，加上你的劃線與手寫。", icon: <FileText size={18} /> },
];

export function ExportDialog() {
  const open = useReader((s) => s.exportOpen);
  const set = useReader((s) => s.set);
  if (!open) return null;
  return <Inner onClose={() => set({ exportOpen: false })} />;
}

function Inner({ onClose }: { onClose: () => void }) {
  const data = useReaderData();
  const pageCount = data.model.pages.length;
  const inkCount = useLiveQuery(() => db.ink.where("paperId").equals(data.paperId).filter((s) => !s.deleted).count(), [data.paperId], 0);
  const mineCount = data.highlights.length + data.explanations.filter((e) => e.kind === "text").length;
  const [layout, setLayout] = useState<ExportLayout>("tgt");
  const [mine, setMine] = useState(mineCount > 0);
  const [auto, setAuto] = useState(false);
  const [ink, setInk] = useState(true);
  const [notes, setNotes] = useState(false);
  const [range, setRange] = useState("");
  const [busy, setBusy] = useState<{ label: string; done?: number; total?: number } | null>(null);
  const [result, setResult] = useState<ExportResult | null>(null);
  const [share, setShare] = useState(false);
  useEffect(() => {
    warmExport();
    setShare(canShareFiles());
  }, []);
  // a new choice makes the finished file stale
  useEffect(() => setResult(null), [layout, mine, auto, ink, notes, range]);

  const pages = useMemo(() => parseRange(range, pageCount), [range, pageCount]);
  const waiting = useMemo(() => {
    if (layout === "src") return 0;
    const wanted = pages ?? data.model.pages.map((p) => p.i);
    return wanted.filter((i) => !data.pagesDone.has(i) && data.model.pages[i].blocks.some((b) => b.kind !== "skip" && b.sids.length)).length;
  }, [layout, pages, data.model, data.pagesDone]);
  const request: ExportRequest = { paperId: data.paperId, layout, mine, auto, ink: ink && inkCount > 0, notes, pages: pages ?? undefined };

  const run = async () => {
    if (pages === null) return toast("頁碼範圍看不懂，請用「1-5, 8」這種寫法", "error");
    setResult(null);
    setBusy({ label: "準備資料" });
    try {
      const r = await exportPaperPdf(request, (label, done, total) => setBusy({ label, done, total }));
      setResult(r);
      saveBlob(r.blob, r.fileName);
    } catch (e) {
      toast(friendlyError(e), "error");
    } finally {
      setBusy(null);
    }
  };
  const notesOnly = async (kind: "pdf" | "md") => {
    setBusy({ label: "整理劃線筆記" });
    try {
      if (kind === "pdf") {
        const r = await exportNotesPdf(data.paperId);
        saveBlob(r.blob, r.fileName);
      } else {
        const r = await exportNotesMarkdown(data.paperId);
        download(r.fileName, r.text, "text/markdown");
      }
    } catch (e) {
      toast(friendlyError(e), "error");
    } finally {
      setBusy(null);
    }
  };

  return (
    <Modal open onClose={busy ? () => {} : onClose} title="下載 PDF" width={560}>
      <div data-export-dialog className="space-y-5">
        <div>
          <div className="mb-2 text-sm font-medium">版面</div>
          <div className="grid gap-2 sm:grid-cols-3">
            {LAYOUTS.map((l) => (
              <button
                key={l.value}
                type="button"
                data-layout={l.value}
                aria-pressed={layout === l.value}
                onClick={() => setLayout(l.value)}
                className={cx("rounded-xl border p-3 text-left", layout === l.value ? "border-accent bg-accent-soft" : "border-line bg-bg hover:bg-soft")}
              >
                <div className={cx("mb-1 flex items-center gap-1.5 font-medium", layout === l.value && "text-accent-strong")}>
                  {l.icon}
                  {l.title}
                </div>
                <div className="text-xs leading-relaxed text-ink-soft">{l.text}</div>
              </button>
            ))}
          </div>
        </div>

        <div>
          <div className="mb-2 text-sm font-medium">一起放進去</div>
          <div className="grid gap-x-4 gap-y-1 sm:grid-cols-2">
            <Tick label="我的劃線與評論" hint={mineCount ? `${mineCount} 筆` : "還沒有"} value={mine} onChange={setMine} name="mine" />
            <Tick label="AI 自動高亮" hint={data.cats.size ? `${data.cats.size} 句` : "還沒有"} value={auto} onChange={setAuto} name="auto" />
            <Tick label="手寫" hint={inkCount ? `${inkCount} 筆` : "還沒有"} value={ink && inkCount > 0} onChange={setInk} disabled={!inkCount} name="ink" />
            <Tick label="最後附上劃線筆記整理" hint="依分類列出劃線、譯文與筆記" value={notes} onChange={setNotes} name="notes" />
          </div>
        </div>

        <label className="block">
          <div className="mb-1 text-sm font-medium">頁碼範圍</div>
          <input
            value={range}
            onChange={(e) => setRange(e.target.value)}
            placeholder={`全部 ${pageCount} 頁（可填 1-5, 8）`}
            data-export-range
            className={cx("w-full rounded-lg border bg-bg px-3 py-1.5 text-sm outline-none focus:border-accent", pages === null ? "border-red-400" : "border-line")}
          />
        </label>

        {waiting > 0 && !result && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
            還有 {waiting} 頁沒翻完，這些頁會先維持原文。等閱讀器上方的翻譯進度跑完再下載，才會是完整的譯本。
          </div>
        )}

        {busy && (
          <div data-export-busy>
            <div className="mb-1 flex items-center gap-2 text-sm text-ink-soft">
              <Loader2 size={14} className="animate-spin" />
              {busy.label}
              {busy.total ? `（${Math.min(busy.done ?? 0, busy.total)} / ${busy.total}）` : ""}
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-muted">
              <div className="h-full rounded-full bg-accent transition-[width] duration-200" style={{ width: busy.total ? `${Math.round(((busy.done ?? 0) / busy.total) * 100)}%` : "35%" }} />
            </div>
          </div>
        )}

        {result && <Report result={result} layout={layout} />}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4">
          <div className="flex items-center gap-1 text-xs text-ink-soft">
            只要劃線筆記：
            <button type="button" data-export="notes-pdf" disabled={!!busy} onClick={() => void notesOnly("pdf")} className="rounded-md px-1.5 py-0.5 text-accent-strong hover:bg-accent-soft disabled:opacity-50">
              PDF
            </button>
            <button type="button" data-export="md" disabled={!!busy} onClick={() => void notesOnly("md")} className="rounded-md px-1.5 py-0.5 text-accent-strong hover:bg-accent-soft disabled:opacity-50">
              Markdown
            </button>
          </div>
          <div className="flex items-center gap-2">
            {result && share && (
              <Button onClick={() => void shareBlob(result.blob, result.fileName).then((ok) => !ok && toast("這台裝置無法直接分享檔案", "error"))}>
                <Share2 size={15} />
                分享
              </Button>
            )}
            {result ? (
              <Button variant="primary" onClick={() => saveBlob(result.blob, result.fileName)}>
                <Download size={15} />
                再存一次
              </Button>
            ) : (
              <Button variant="primary" disabled={!!busy || pages === null} onClick={() => void run()}>
                <span data-export="pdf" className="inline-flex items-center gap-1.5">
                  {busy ? <Loader2 size={15} className="animate-spin" /> : <Download size={15} />}
                  下載 PDF
                </span>
              </Button>
            )}
          </div>
        </div>
        {!result && <div className="-mt-2 text-right text-[11px] text-ink-faint">檔名：{exportFileName(data.paper, request)}</div>}
      </div>
    </Modal>
  );
}

function Tick({ label, hint, value, onChange, disabled, name }: { label: string; hint?: string; value: boolean; onChange: (v: boolean) => void; disabled?: boolean; name: string }) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={value}
      data-include={name}
      disabled={disabled}
      onClick={() => onChange(!value)}
      className="flex items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-soft disabled:opacity-50"
    >
      <span className={cx("flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-md border", value ? "border-accent-strong bg-accent text-white" : "border-line bg-bg")}>{value && <Check size={13} strokeWidth={3} />}</span>
      <span className="min-w-0">
        <span className="block">{label}</span>
        {hint && <span className="block text-[11px] text-ink-faint">{hint}</span>}
      </span>
    </button>
  );
}

function Report({ result, layout }: { result: ExportResult; layout: ExportLayout }) {
  const s = result.summary;
  const lines: { tone: "ok" | "warn"; text: string }[] = [];
  lines.push({ tone: s.pagesIn === s.pagesOut || s.notePages ? "ok" : "warn", text: `原始 ${s.pagesIn} 頁，輸出 ${s.pagesOut} 頁${s.notePages ? "，另加劃線筆記頁" : ""}` });
  if (layout !== "src") {
    lines.push({ tone: "ok", text: `已換成譯文的區塊 ${s.translated} 個${s.kept ? `；維持原樣 ${s.kept} 個（參考文獻、人名、公式等譯文與原文相同的內容）` : ""}` });
    if (s.untranslated) lines.push({ tone: "warn", text: `還沒翻譯的區塊 ${s.untranslated} 個，維持原文` });
    if (s.missingSentences) lines.push({ tone: "warn", text: `有 ${s.missingSentences} 句還沒有譯文，先放原文` });
    if (s.raster) lines.push({ tone: "warn", text: "這份 PDF 有保護，頁面先轉成圖片再排上譯文（圖表不再是向量）" });
    else if (s.covered) lines.push({ tone: "ok", text: `掃描頁或無法直接移除文字的區塊 ${s.covered} 個，以紙色蓋掉原文後排上譯文` });
    if (s.shrunk) lines.push({ tone: "ok", text: `字級縮到原本八成以下才放得進去的區塊 ${s.shrunk} 個` });
    if (s.overflow) lines.push({ tone: "warn", text: `縮到最小仍放不下的區塊 ${s.overflow} 個，請看一下那幾處` });
    if (s.leftovers) lines.push({ tone: "warn", text: `逐頁檢查：仍有 ${s.leftovers} 處殘留原文（${s.leftoverSamples.join("、")}）` });
    else lines.push({ tone: "ok", text: s.repaired ? `逐頁檢查：發現 ${s.repaired} 處殘留原文，已修正並重新輸出` : "逐頁檢查：沒有殘留原文，譯文與原文沒有疊在一起" });
    if (s.missingGlyphs.length) lines.push({ tone: "warn", text: `字型沒有的字元（以 □ 代替）：${s.missingGlyphs.slice(0, 12).join(" ")}` });
  }
  return (
    <div data-export-report className="rounded-xl border border-line bg-soft px-3 py-2.5 text-xs leading-relaxed">
      <div className="mb-1 font-medium text-ink">已存成 {result.fileName}</div>
      <ul className="space-y-0.5">
        {lines.map((l) => (
          <li key={l.text} data-tone={l.tone} className={cx("flex gap-1.5", l.tone === "warn" ? "text-amber-700 dark:text-amber-300" : "text-ink-soft")}>
            <span className="shrink-0">{l.tone === "warn" ? "！" : "✓"}</span>
            <span>{l.text}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
