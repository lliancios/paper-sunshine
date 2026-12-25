"use client";
import { useLiveQuery } from "dexie-react-hooks";
import {
  AlertCircle,
  Lightbulb,
  ChevronDown,
  Clock,
  ExternalLink,
  FolderInput,
  Pencil,
  Info,
  Layers,
  LayoutGrid,
  Library,
  List,
  Loader2,
  Moon,
  MoreHorizontal,
  Plus,
  Search,
  Settings,
  SlidersHorizontal,
  Star,
  Sun,
  Trash2,
  Upload,
} from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { type JobRec, type Paper, db, deletePaper, uid } from "@/lib/db";
import { addByDoi, importPdf } from "@/lib/pipeline";
import { saveSettings, useSettings } from "@/lib/settings";
import { useReader } from "@/store/reader";
import { useApp } from "./AppFrame";
import { SunMark } from "./SunMark";
import { Badge, Button, IconButton, Modal, Stars, cx, toast } from "./ui";
import { SavedPanel } from "./WorkPanels";
import { readHref } from "@/lib/routes";
import { useSync } from "@/lib/sync";
import { InstallAppButton } from "./InstallApp";
import { SyncBadge, SyncHint } from "./SyncPanel";
import { ZoteroDialog } from "./ZoteroDialog";
import { conclusionOf } from "@/lib/onepagerText";
import { duplicateGroups, mergeDuplicates } from "@/lib/dupes";
import { fetchLinkedPdfs, tidyLibrary, useLinked } from "@/lib/library";

const PAGE_SIZE = 20;

export function LibraryView() {
  const router = useRouter();
  const params = useSearchParams();
  const folderId = params.get("folder");
  const settings = useSettings();
  const setApp = useApp((s) => s.set);
  const savedOpen = useReader((s) => s.savedOpen);
  const setReader = useReader((s) => s.set);
  const fileRef = useRef<HTMLInputElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [view, setView] = useState<"list" | "cards">(() => (typeof window !== "undefined" && window.innerWidth < 768 ? "cards" : "list"));
  const [sort, setSort] = useState<"added" | "recent">("added");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<{ minRating: number; tag: string; needsPdf: boolean; unread: boolean }>({ minRating: 0, tag: "", needsPdf: false, unread: false });
  const [zoteroOpen, setZoteroOpen] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [doiOpen, setDoiOpen] = useState(false);
  const [page, setPage] = useState(1);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [newFolder, setNewFolder] = useState<string | null>(null);
  const [merging, setMerging] = useState(false);
  const [dupHidden, setDupHidden] = useState(false);

  const papers = useLiveQuery(() => db.papers.filter((p) => !p.deleted).toArray(), []);
  useLocalFiles();
  linked = useLinked();
  // Upkeep: wrong titles, entries waiting for a PDF that is already here, linked PDFs.
  const waitingKey = useMemo(() => (papers ?? []).filter((p) => !p.hasFile).map((p) => p.id + (p.pdfUrl ? "+" : "")).join(","), [papers]);
  const authorized = useApp((s) => s.health?.authorized);
  const loaded = !!papers;
  useEffect(() => {
    if (!loaded || authorized === false) return;
    const t = setTimeout(() => void tidyLibrary(), 1200);
    return () => clearTimeout(t);
  }, [waitingKey, loaded, authorized]);
  const dupGroups = useMemo(() => duplicateGroups(papers ?? []), [papers]);
  dupIds = useMemo(() => new Set(dupGroups.flat().map((p) => p.id)), [dupGroups]);
  const folders = useLiveQuery(() => db.folders.filter((f) => !f.deleted).toArray(), []);
  const jobs = useLiveQuery(() => db.jobs.toArray(), []);
  const jobMap = useMemo(() => new Map((jobs ?? []).map((j) => [j.paperId, j])), [jobs]);
  const folder = folders?.find((f) => f.id === folderId);

  const list = useMemo(() => {
    let l = papers ?? [];
    if (folderId) l = l.filter((p) => p.folderId === folderId);
    if (query.trim()) {
      const q = query.toLowerCase();
      l = l.filter((p) =>
        [p.title, p.titleZh, p.journal, p.doi, p.note, ...p.tags, ...p.authors.map((a) => a.display)].some((x) => x?.toLowerCase().includes(q)),
      );
    }
    if (filter.minRating) l = l.filter((p) => p.rating >= filter.minRating);
    if (filter.tag) l = l.filter((p) => p.tags.includes(filter.tag));
    if (filter.needsPdf) l = l.filter((p) => !p.hasFile);
    if (filter.unread) l = l.filter((p) => !p.lastOpenedAt);
    return [...l].sort((a, b) => (sort === "recent" ? (b.lastOpenedAt ?? 0) - (a.lastOpenedAt ?? 0) : b.addedAt - a.addedAt));
  }, [papers, folderId, query, filter, sort]);
  const allTags = useMemo(() => [...new Set((papers ?? []).flatMap((p) => p.tags))].sort(), [papers]);
  const unreadCount = useMemo(() => (papers ?? []).filter((p) => !p.lastOpenedAt && (!folderId || p.folderId === folderId)).length, [papers, folderId]);
  // One-line conclusions from the one-page summaries: skim a hoarded library.
  const onepagers = useLiveQuery(() => db.onepagers.toArray(), []);
  conclusions = useMemo(() => new Map((onepagers ?? []).map((o) => [o.paperId, conclusionOf(o.md)])), [onepagers]);
  const pages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
  const shown = list.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const onFiles = async (files: FileList | File[] | null, attachTo?: Paper) => {
    const arr = Array.from(files ?? []).filter((f) => f.type === "application/pdf" || f.name.toLowerCase().endsWith(".pdf"));
    if (!arr.length) return;
    let existing = 0;
    let failed = 0;
    for (const f of arr) {
      setBusy(f.name);
      try {
        await importPdf(f, f.name, { folderId, targetId: attachTo?.id, onExisting: () => existing++ });
      } catch (e) {
        failed++;
        toast(`${f.name} 匯入失敗：${e instanceof Error ? e.message : e}`, "error");
      }
    }
    setBusy(null);
    const added = arr.length - existing - failed;
    if (added > 0) toast(`已匯入 ${added} 篇，背景翻譯中${existing ? `；另有 ${existing} 篇已在文獻庫，沒有重複加入` : ""}`);
    else if (existing) toast(existing === 1 ? "這篇已在文獻庫" : `這 ${existing} 篇都已在文獻庫`);
  };
  const merge = async () => {
    setMerging(true);
    try {
      const r = await mergeDuplicates();
      toast(r.kept ? `已合併 ${r.merged} 篇。另有 ${r.kept} 篇是不同版本的檔案且各自有劃線，保留不動` : `已合併 ${r.merged} 篇重複的論文，劃線與筆記都保留`);
      if (r.kept) setDupHidden(true);
    } catch (e) {
      toast(`合併失敗：${e instanceof Error ? e.message : e}`, "error");
    } finally {
      setMerging(false);
    }
  };

  const dark = typeof document !== "undefined" && document.documentElement.classList.contains("dark");
  const update = (id: string, patch: Partial<Paper>) => db.papers.update(id, { ...patch, updatedAt: Date.now() });

  return (
    <div
      className="flex h-dvh"
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragging(false);
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDragging(false);
        void onFiles(e.dataTransfer.files);
      }}
    >
      {/* left nav */}
      <aside className="relative hidden w-[248px] shrink-0 flex-col border-r border-line bg-bg md:flex">
        <div className="flex items-center gap-2.5 px-5 pb-3 pt-5">
          <SunMark size={34} />
          <span className="text-[17px] font-semibold tracking-tight">Paper Sunshine</span>
        </div>
        <nav className="space-y-1 px-3 text-[15px]">
          <NavBtn icon={<Clock size={17} />} label="最近" active={sort === "recent" && !folderId} onClick={() => (setSort("recent"), router.push("/"))} />
          <NavBtn icon={<Search size={17} />} label="搜尋圖書館" onClick={() => searchRef.current?.focus()} />
          <NavBtn icon={<Star size={17} />} label="已儲存" onClick={() => setReader({ savedOpen: true })} />
          <div className="flex items-center">
            <NavBtn icon={<Library size={17} />} label="文獻庫" active={sort === "added" && !folderId} onClick={() => (setSort("added"), router.push("/"))} />
            <IconButton title="新增資料夾" className="ml-1 text-accent-strong" onClick={() => setNewFolder("")}>
              <Plus size={16} />
            </IconButton>
          </div>
          <div className="ml-4 space-y-0.5 border-l border-line pl-2">
            {(folders ?? []).map((f) => (
              <FolderItem key={f.id} f={f} active={f.id === folderId} count={(papers ?? []).filter((p) => p.folderId === f.id).length} />
            ))}
            {newFolder !== null && (
              <input
                autoFocus
                value={newFolder}
                placeholder="資料夾名稱，Enter 建立"
                onChange={(e) => setNewFolder(e.target.value)}
                onBlur={() => setNewFolder(null)}
                onKeyDown={async (e) => {
                  if (e.key === "Escape") setNewFolder(null);
                  if (e.key === "Enter" && newFolder.trim()) {
                    await createFolder(newFolder);
                    setNewFolder(null);
                  }
                }}
                className="w-full rounded-md border border-accent bg-bg px-2 py-1 text-sm outline-none"
              />
            )}
            {folders && !folders.length && newFolder === null && (
              <button type="button" onClick={() => setNewFolder("")} className="px-2 py-1 text-left text-xs text-ink-faint hover:text-ink">
                ＋ 建立第一個資料夾，例如「論文核心文獻」
              </button>
            )}
          </div>
        </nav>
        <div className="mt-auto space-y-0.5 border-t border-line px-3 py-3 text-sm">
          <SyncBadge />
          <InstallAppButton className="flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left hover:bg-muted" />
          <NavBtn icon={<Settings size={17} />} label="設定" onClick={() => setApp({ settingsOpen: true })} />
          <NavBtn icon={dark ? <Sun size={17} /> : <Moon size={17} />} label={dark ? "淺色模式" : "深色模式"} onClick={() => saveSettings({ theme: dark ? "light" : "dark" })} />
        </div>
        {savedOpen && <SavedPanel />}
      </aside>

      {/* main */}
      <main className="scroll-thin min-w-0 flex-1 overflow-y-auto bg-bg">
        <div className="@container mx-auto max-w-[1200px] px-4 pb-24 pt-5 md:px-8 md:py-6">
          <SyncHint />
          <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2.5">
            <div className="flex items-center gap-2 md:hidden">
              <SunMark size={28} />
            </div>
            <h1 className="text-xl font-bold md:text-2xl">
              {folder ? (
                <>
                  <Link href="/" className="text-ink-faint hover:text-ink">
                    文獻庫
                  </Link>
                  <span className="mx-2 text-ink-faint">/</span>
                  {folder.name}
                </>
              ) : (
                "文獻庫"
              )}
            </h1>
            <span className="text-sm text-ink-faint">{list.length} 篇</span>
            {unreadCount > 0 && (
              <button
                type="button"
                onClick={() => (setFilter((f) => ({ ...f, unread: !f.unread })), setPage(1))}
                className={cx("rounded-full border px-2.5 py-0.5 text-xs", filter.unread ? "border-transparent bg-accent text-white" : "border-line text-ink-soft hover:bg-muted")}
                title="還沒打開過的論文"
              >
                未讀 {unreadCount}
              </button>
            )}
            <span title="文獻存在這台裝置；登入同步帳號後會在各裝置之間同步" className="hidden text-ink-faint sm:inline">
              <Info size={17} />
            </span>
            <div className="flex w-full items-center gap-2 md:ml-auto md:w-auto">
              <div className="hidden rounded-xl bg-muted p-1 sm:inline-flex">
                <IconButton title="清單" active={view === "list"} onClick={() => setView("list")}>
                  <List size={17} />
                </IconButton>
                <IconButton title="卡片" active={view === "cards"} onClick={() => setView("cards")}>
                  <LayoutGrid size={17} />
                </IconButton>
              </div>
              <label className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg border border-line px-2.5 py-1.5 md:flex-none">
                <Search size={16} className="shrink-0 text-ink-faint" />
                <input
                  ref={searchRef}
                  value={query}
                  onChange={(e) => (setQuery(e.target.value), setPage(1))}
                  placeholder="搜尋標題、作者、標籤"
                  className="min-w-0 flex-1 bg-transparent text-sm outline-none md:w-52 md:flex-none"
                />
              </label>
              <div className="relative">
                <IconButton title="篩選" active={filterOpen || !!filter.minRating || !!filter.tag || filter.needsPdf} onClick={() => setFilterOpen((v) => !v)}>
                  <SlidersHorizontal size={17} />
                </IconButton>
                {filterOpen && (
                  <div className="absolute right-0 top-10 z-30 w-60 space-y-3 rounded-xl border border-line bg-bg p-3 text-sm shadow-[var(--shadow)]">
                    <div>
                      <div className="mb-1 text-xs text-ink-faint">最低評分</div>
                      <Stars value={filter.minRating} onChange={(v) => setFilter((f) => ({ ...f, minRating: v }))} />
                    </div>
                    <div>
                      <div className="mb-1 text-xs text-ink-faint">標籤</div>
                      <select className="w-full rounded-md border border-line bg-bg px-2 py-1" value={filter.tag} onChange={(e) => setFilter((f) => ({ ...f, tag: e.target.value }))}>
                        <option value="">全部</option>
                        {allTags.map((t) => (
                          <option key={t}>{t}</option>
                        ))}
                      </select>
                    </div>
                    <label className="flex items-center gap-2">
                      <input type="checkbox" checked={filter.needsPdf} onChange={(e) => setFilter((f) => ({ ...f, needsPdf: e.target.checked }))} />
                      只看缺 PDF 的
                    </label>
                  </div>
                )}
              </div>
              <div className="relative flex shrink-0">
                <button type="button" title="上傳論文" data-upload onClick={() => fileRef.current?.click()} className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-l-lg bg-ink px-3 py-2 text-sm font-medium text-bg hover:opacity-90 md:px-4">
                  {busy ? <Loader2 size={16} className="animate-spin sm:hidden" /> : <Upload size={16} className="sm:hidden" />}
                  <span className="hidden sm:inline">{busy ? "匯入中…" : "上傳論文"}</span>
                </button>
                <button type="button" title="更多" onClick={() => setMenuOpen((v) => !v)} className="rounded-r-lg border-l border-bg/30 bg-ink px-2 text-bg hover:opacity-90">
                  <ChevronDown size={16} />
                </button>
                {menuOpen && (
                  <div className="absolute right-0 top-11 z-30 w-48 overflow-hidden rounded-xl border border-line bg-bg py-1 text-sm shadow-[var(--shadow)]" onMouseLeave={() => setMenuOpen(false)}>
                    <MenuItem onClick={() => (setMenuOpen(false), fileRef.current?.click())}>上傳 PDF</MenuItem>
                    <MenuItem onClick={() => (setMenuOpen(false), setZoteroOpen(true))}>從 Zotero 匯入</MenuItem>
                    <MenuItem onClick={() => (setMenuOpen(false), setDoiOpen(true))}>以 DOI 加入</MenuItem>
                    <MenuItem onClick={() => (setMenuOpen(false), setNewFolder(""))}>新增資料夾</MenuItem>
                  </div>
                )}
              </div>
              <input ref={fileRef} type="file" accept="application/pdf" multiple className="hidden" onChange={(e) => {
                  // Copy first: clearing the value (so the same file can be chosen again) empties the live list.
                  const files = Array.from(e.target.files ?? []);
                  e.target.value = "";
                  void onFiles(files);
                }}
              />
            </div>
          </div>

          {(folders?.length ?? 0) > 0 && (
            <div className="-mx-4 mb-3 flex gap-2 overflow-x-auto px-4 pb-1 md:hidden" data-folder-chips>
              <Link href="/" className={chip(!folderId)}>
                全部
              </Link>
              {folders!.map((f) => (
                <Link key={f.id} href={`/?folder=${f.id}`} className={chip(f.id === folderId)}>
                  {f.name}
                  <span className="ml-1.5 text-xs opacity-60">{(papers ?? []).filter((p) => p.folderId === f.id).length}</span>
                </Link>
              ))}
            </div>
          )}
          {dupGroups.length > 0 && !dupHidden && (
            <div className="mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200" data-dup-banner>
              <Layers size={15} className="shrink-0" />
              <span className="min-w-0 flex-1">有 {dupGroups.length} 組重複的論文（同一份檔案、同一個 DOI，或同標題同年份）。合併後劃線和筆記都會保留。</span>
              <Button onClick={() => void merge()} disabled={merging}>
                {merging ? "合併中…" : `合併重複（${dupGroups.reduce((n, g) => n + g.length - 1, 0)}）`}
              </Button>
            </div>
          )}

          {papers && !papers.length ? (
            <EmptyState onUpload={() => fileRef.current?.click()} />
          ) : view === "list" ? (
            <div>
              <table className="w-full table-fixed text-sm">
                <thead>
                  <tr className="border-y border-line text-left text-ink-soft">
                    <th className="px-3 py-3 font-medium">標題</th>
                    <th className="hidden w-32 px-3 py-3 font-medium @min-[720px]:table-cell">評分</th>
                    <th className="hidden w-48 px-3 py-3 font-medium @min-[1060px]:table-cell">註釋</th>
                    <th className="hidden w-40 px-3 py-3 font-medium @min-[900px]:table-cell">標籤</th>
                    <th className="hidden w-28 px-3 py-3 font-medium @min-[820px]:table-cell">添加時間</th>
                    <th className="w-16" />
                  </tr>
                </thead>
                <tbody>
                  {shown.map((p) => (
                    <Row key={p.id} p={p} job={jobMap.get(p.id)} folders={folders ?? []} update={update} onAttach={(f) => onFiles(f, p)} />
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {shown.map((p) => (
                <Card key={p.id} p={p} job={jobMap.get(p.id)} folders={folders ?? []} update={update} onAttach={(f) => onFiles(f, p)} />
              ))}
            </div>
          )}

          {pages > 1 && (
            <div className="mt-6 flex justify-center gap-2">
              {Array.from({ length: pages }, (_, i) => (
                <button
                  type="button"
                  key={i}
                  onClick={() => setPage(i + 1)}
                  className={cx("h-10 w-10 rounded-xl text-sm", page === i + 1 ? "bg-muted font-semibold" : "text-ink-soft hover:bg-muted")}
                >
                  {i + 1}
                </button>
              ))}
            </div>
          )}
          <p className="mt-8 text-center text-xs text-ink-faint">可以直接把 PDF 拖進這個頁面。從相關論文加入、沒有全文的項目，拖入 PDF 後會依 DOI 自動配對。</p>
        </div>
      </main>

      {dragging && (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-accent/10 backdrop-blur-[1px]">
          <div className="rounded-2xl border-2 border-dashed border-accent bg-bg px-8 py-6 text-lg font-medium">放開以匯入 PDF</div>
        </div>
      )}
      <DoiDialog open={doiOpen} onClose={() => setDoiOpen(false)} />
      <ZoteroDialog open={zoteroOpen} onClose={() => setZoteroOpen(false)} folderId={folderId} />
      {savedOpen && (
        <div className="fixed inset-0 z-50 md:hidden">
          <SavedPanel />
        </div>
      )}
      {/* phone: the left navigation as a bottom bar */}
      <nav className="fixed inset-x-0 bottom-0 z-40 flex border-t border-line bg-bg/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden" data-bottom-nav>
        <TabBtn icon={<Library size={20} />} label="文獻庫" active={sort === "added"} onClick={() => (setSort("added"), setPage(1), router.push("/"))} />
        <TabBtn icon={<Clock size={20} />} label="最近" active={sort === "recent"} onClick={() => (setSort("recent"), setPage(1))} />
        <TabBtn icon={<Plus size={22} />} label="加入" onClick={() => fileRef.current?.click()} />
        <TabBtn icon={<Star size={20} />} label="已儲存" onClick={() => setReader({ savedOpen: true })} />
        <TabBtn icon={<Settings size={20} />} label="設定" onClick={() => setApp({ settingsOpen: true })} />
      </nav>
    </div>
  );
}

const chip = (active: boolean) =>
  cx("inline-flex shrink-0 items-center whitespace-nowrap rounded-full border px-3 py-1.5 text-sm", active ? "border-transparent bg-ink text-bg" : "border-line text-ink-soft");

function TabBtn({ icon, label, onClick, active }: { icon: React.ReactNode; label: string; onClick: () => void; active?: boolean }) {
  return (
    <button type="button" onClick={onClick} className={cx("flex min-w-0 flex-1 flex-col items-center gap-0.5 py-2 text-[11px]", active ? "font-medium text-accent-strong" : "text-ink-soft")}>
      {icon}
      {label}
    </button>
  );
}

async function createFolder(name: string) {
  const now = Date.now();
  await db.folders.put({ id: uid(), name: name.trim(), createdAt: now, updatedAt: now });
}

function FolderItem({ f, active, count }: { f: { id: string; name: string }; active: boolean; count: number }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(f.name);
  const [over, setOver] = useState(false);
  if (editing)
    return (
      <input
        autoFocus
        value={name}
        onChange={(e) => setName(e.target.value)}
        onBlur={async () => {
          setEditing(false);
          if (name.trim() && name !== f.name) await db.folders.update(f.id, { name: name.trim(), updatedAt: Date.now() });
        }}
        onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
        className="w-full rounded-md border border-accent bg-bg px-2 py-1 text-sm outline-none"
      />
    );
  return (
    <div
      className={cx("group/f flex items-center rounded-md", active && "bg-muted font-medium", over && "bg-accent-soft ring-1 ring-accent")}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("text/ps-paper")) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={async (e) => {
        setOver(false);
        const id = e.dataTransfer.getData("text/ps-paper");
        if (!id) return;
        e.preventDefault();
        await db.papers.update(id, { folderId: f.id, updatedAt: Date.now() });
        toast(`已移到「${f.name}」`);
      }}
    >
      <Link href={`/?folder=${f.id}`} className="min-w-0 flex-1 truncate px-2 py-1.5 text-sm hover:underline">
        {f.name}
      </Link>
      <span className="px-1 text-xs text-ink-faint group-hover/f:hidden">{count || ""}</span>
      <div className="hidden pr-1 group-hover/f:flex">
        <button type="button" title="重新命名" onClick={() => setEditing(true)} className="p-1 text-ink-faint hover:text-ink">
          <Pencil size={13} />
        </button>
        <button
          type="button"
          title="刪除資料夾（論文會留在文獻庫）"
          onClick={async () => {
            if (!confirm(`刪除資料夾「${f.name}」？裡面的論文會留在文獻庫。`)) return;
            await db.papers.where("folderId").equals(f.id).modify({ folderId: null });
            await db.folders.update(f.id, { deleted: true, updatedAt: Date.now() });
          }}
          className="p-1 text-ink-faint hover:text-red-600"
        >
          <Trash2 size={13} />
        </button>
      </div>
    </div>
  );
}

function FolderMenu({ p, folders, update }: { p: Paper; folders: { id: string; name: string }[]; update: (id: string, patch: Partial<Paper>) => void }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  return (
    <div className="relative">
      <button type="button" title="移到資料夾" onClick={() => setOpen((v) => !v)} className="p-1 text-ink-faint hover:text-ink">
        <FolderInput size={15} />
      </button>
      {open && (
        <div className="absolute right-0 top-7 z-30 w-52 rounded-xl border border-line bg-bg py-1 text-sm shadow-[var(--shadow)]" onMouseLeave={() => setOpen(false)}>
          <div className="px-3 py-1 text-xs text-ink-faint">移到資料夾</div>
          <button type="button" onClick={() => (update(p.id, { folderId: null }), setOpen(false))} className={cx("block w-full px-3 py-1.5 text-left hover:bg-muted", !p.folderId && "font-medium")}>
            （不放資料夾）
          </button>
          {folders.map((f) => (
            <button key={f.id} type="button" onClick={() => (update(p.id, { folderId: f.id }), setOpen(false))} className={cx("block w-full truncate px-3 py-1.5 text-left hover:bg-muted", p.folderId === f.id && "font-medium text-accent-strong")}>
              {f.name}
            </button>
          ))}
          <div className="border-t border-line px-2 pt-1.5">
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={async (e) => {
                if (e.key !== "Enter" || !name.trim()) return;
                const id = uid();
                const now = Date.now();
                await db.folders.put({ id, name: name.trim(), createdAt: now, updatedAt: now });
                update(p.id, { folderId: id });
                setOpen(false);
              }}
              placeholder="＋ 新資料夾，Enter"
              className="mb-1 w-full rounded-md border border-line bg-bg px-2 py-1 text-xs outline-none focus:border-accent"
            />
          </div>
        </div>
      )}
    </div>
  );
}

function NavBtn({ icon, label, onClick, active }: { icon: React.ReactNode; label: string; onClick: () => void; active?: boolean }) {
  return (
    <button type="button" onClick={onClick} className={cx("flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left hover:bg-muted", active && "bg-muted font-medium")}>
      <span className="text-ink-soft">{icon}</span>
      {label}
    </button>
  );
}

function MenuItem({ children, onClick }: { children: React.ReactNode; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="block w-full px-3 py-2 text-left hover:bg-muted">
      {children}
    </button>
  );
}

/** One-line conclusions per paper id, refreshed by LibraryView on each render. */
let conclusions = new Map<string, string>();

/** Paper ids whose PDF is stored on this device (others may be waiting in the cloud). */
let localIds: Set<string> | null = null;

/** Entries downloading their linked PDF, and papers that look like duplicates (both refreshed on each render). */
let linked: { state: Record<string, string>; error: Record<string, string> } = { state: {}, error: {} };
let dupIds = new Set<string>();
function useLocalFiles() {
  const configured = useSync((s) => s.configured);
  const ids = useLiveQuery(async () => (configured ? ((await db.files.toCollection().primaryKeys()) as string[]) : null), [configured]);
  localIds = ids ? new Set(ids) : null;
}

function statusOf(p: Paper, job?: JobRec) {
  if (!p.hasFile) {
    const st = linked.state[p.id];
    if (st === "downloading")
      return (
        <Badge tone="violet">
          <Loader2 size={11} className="mr-1 animate-spin" /> 從雲端連結下載中
        </Badge>
      );
    if (st === "waiting") return <Badge>排隊下載</Badge>;
    if (st === "error")
      return (
        <button
          type="button"
          title={linked.error[p.id]}
          onClick={(e) => {
            e.stopPropagation();
            void fetchLinkedPdfs(p.id);
          }}
        >
          <Badge tone="red">
            <AlertCircle size={11} className="mr-1" /> 下載失敗，點此重試
          </Badge>
        </button>
      );
    return <Badge tone="amber">{p.pdfUrl ? "PDF 待下載" : "需要 PDF"}</Badge>;
  }
  if (localIds && !localIds.has(p.id)) return <Badge>在雲端，打開時下載</Badge>;
  if (!job) return null;
  if (job.stage === "done") return null;
  if (job.stage === "error")
    return (
      <span title={job.error}>
        <Badge tone="red">
          <AlertCircle size={11} className="mr-1" /> 部分失敗
        </Badge>
      </span>
    );
  const label =
    job.stage === "translating" ? `翻譯中 ${job.pagesDone}/${job.pagesTotal}` : job.stage === "parsing" ? "解析中" : job.stage === "meta" ? "查詢書目" : job.stage === "overview" ? "建立術語表" : job.stage === "related" ? "找相關論文" : "排隊中";
  return (
    <Badge tone="violet">
      <Loader2 size={11} className="mr-1 animate-spin" /> {label}
    </Badge>
  );
}

/** "Challagalla, Venkatesh & Kohli · 2009 · Journal of Marketing" */
function authorLine(p: Paper) {
  const f = p.authors.map((x) => x.family || x.display).filter(Boolean);
  const a = f.length <= 1 ? (f[0] ?? "") : f.length <= 3 ? `${f.slice(0, -1).join(", ")} & ${f[f.length - 1]}` : `${f[0]} 等 ${f.length} 人`;
  return [a, p.year, p.journal].filter(Boolean).join(" · ");
}

function TagList({ tags }: { tags: string[] }) {
  return (
    <>
      {tags.map((t) => (
        <Badge key={t}>{t}</Badge>
      ))}
    </>
  );
}

function Row({
  p,
  job,
  folders,
  update,
  onAttach,
}: {
  p: Paper;
  job?: JobRec;
  folders: { id: string; name: string }[];
  update: (id: string, patch: Partial<Paper>) => void;
  onAttach: (f: File[]) => void;
}) {
  const router = useRouter();
  const attachRef = useRef<HTMLInputElement>(null);
  const open = () => (p.hasFile ? router.push(readHref(p.id)) : p.pdfUrl ? void fetchLinkedPdfs(p.id) : p.doi ? window.open(`https://doi.org/${p.doi}`, "_blank") : attachRef.current?.click());
  return (
    <tr
      className="ps-row group cursor-pointer border-b border-line"
      onClick={open}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData("text/ps-paper", p.id);
        e.dataTransfer.effectAllowed = "move";
      }}
    >
      <td className="px-3 py-3">
        <div className="line-clamp-2 font-medium leading-snug" title={p.title} data-title>
          {p.title}
        </div>
        {p.titleZh && (
          <div className="mt-0.5 line-clamp-2 text-[13px] leading-snug text-ink-soft" title={p.titleZh} data-title-zh>
            {p.titleZh}
          </div>
        )}
        <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs">
          {statusOf(p, job)}
          {dupIds.has(p.id) && <Badge tone="amber">可能重複</Badge>}
          <span className="min-w-0 truncate text-ink-soft" data-authors>
            {authorLine(p)}
          </span>
          {!p.hasFile && (
            <button
              type="button"
              className="shrink-0 text-accent-strong hover:underline"
              onClick={(e) => {
                e.stopPropagation();
                attachRef.current?.click();
              }}
            >
              上傳 PDF
            </button>
          )}
          <input ref={attachRef} type="file" accept="application/pdf" className="hidden" onClick={(e) => e.stopPropagation()} onChange={(e) => (onAttach(Array.from(e.target.files ?? [])), (e.target.value = ""))} />
        </div>
        {conclusions.get(p.id) && (
          <div className="mt-1 line-clamp-2 whitespace-normal text-xs text-ink-soft" title="一頁速覽的一句話結論">
            <Lightbulb size={11} className="mr-1 inline text-accent-strong" />
            {conclusions.get(p.id)}
          </div>
        )}
        {/* note and tags move under the title when their columns do not fit */}
        {p.note && <div className="mt-1 line-clamp-2 text-xs text-ink-soft @min-[1060px]:hidden">{p.note}</div>}
        {!!p.tags.length && (
          <div className="mt-1 flex flex-wrap gap-1 @min-[900px]:hidden">
            <TagList tags={p.tags} />
          </div>
        )}
      </td>
      <td className="hidden px-3 py-3 @min-[720px]:table-cell">
        <Stars value={p.rating} onChange={(v) => update(p.id, { rating: v })} />
      </td>
      <td className="hidden px-3 py-3 @min-[1060px]:table-cell" onClick={(e) => e.stopPropagation()}>
        <InlineEdit value={p.note} placeholder="" onSave={(v) => update(p.id, { note: v })} wrap />
      </td>
      <td className="hidden px-3 py-3 @min-[900px]:table-cell" onClick={(e) => e.stopPropagation()}>
        <InlineEdit
          value={p.tags.join(", ")}
          placeholder=""
          render={p.tags.length ? <div className="flex flex-wrap gap-1"><TagList tags={p.tags} /></div> : undefined}
          onSave={(v) => update(p.id, { tags: v.split(/[,，]/).map((t) => t.trim()).filter(Boolean) })}
        />
      </td>
      <td className="hidden px-3 py-3 text-ink-soft @min-[820px]:table-cell">{new Date(p.addedAt).toLocaleDateString("zh-TW")}</td>
      <td className="px-1 py-3" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-end gap-1 opacity-0 transition-opacity group-hover:opacity-100 [@media(hover:none)]:opacity-100">
          <FolderMenu p={p} folders={folders} update={update} />
          <button
            type="button"
            title="刪除"
            className="p-1 text-ink-faint hover:text-red-600"
            onClick={async () => {
              if (confirm(`刪除「${p.title}」？劃線與筆記也會一併刪除。`)) await deletePaper(p.id);
            }}
          >
            <Trash2 size={15} />
          </button>
        </div>
      </td>
    </tr>
  );
}

function Card({
  p,
  job,
  folders,
  update,
  onAttach,
}: {
  p: Paper;
  job?: JobRec;
  folders: { id: string; name: string }[];
  update: (id: string, patch: Partial<Paper>) => void;
  onAttach: (f: File[]) => void;
}) {
  const router = useRouter();
  const attachRef = useRef<HTMLInputElement>(null);
  const [menu, setMenu] = useState(false);
  const open = () => (p.hasFile ? router.push(readHref(p.id)) : p.pdfUrl ? void fetchLinkedPdfs(p.id) : p.doi ? window.open(`https://doi.org/${p.doi}`, "_blank") : attachRef.current?.click());
  return (
    <div className="ps-card relative cursor-pointer rounded-2xl border border-line bg-bg p-4" onClick={open} data-card>
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {statusOf(p, job)}
          {dupIds.has(p.id) && <Badge tone="amber">可能重複</Badge>}
        </div>
        <div className="flex shrink-0 items-center gap-1" onClick={(e) => e.stopPropagation()}>
          <Stars value={p.rating} onChange={(v) => update(p.id, { rating: v })} size={13} />
          <button type="button" title="更多" className="-mr-1.5 rounded-lg p-1.5 text-ink-faint hover:bg-muted hover:text-ink" onClick={() => setMenu((v) => !v)}>
            <MoreHorizontal size={17} />
          </button>
        </div>
      </div>
      <div className="line-clamp-3 font-semibold leading-snug" data-title>
        {p.title}
      </div>
      {p.titleZh && (
        <div className="mt-1 line-clamp-2 text-sm text-ink-soft" data-title-zh>
          {p.titleZh}
        </div>
      )}
      <div className="mt-1.5 line-clamp-2 text-xs text-ink-soft" data-authors>
        {authorLine(p)}
      </div>
      {conclusions.get(p.id) && (
        <div className="mt-1.5 line-clamp-3 text-xs text-ink-soft">
          <Lightbulb size={11} className="mr-1 inline text-accent-strong" />
          {conclusions.get(p.id)}
        </div>
      )}
      {p.note && <div className="mt-1.5 line-clamp-3 rounded-lg bg-soft px-2 py-1.5 text-xs text-ink-soft">{p.note}</div>}
      {!!p.tags.length && (
        <div className="mt-2 flex flex-wrap gap-1">
          <TagList tags={p.tags} />
        </div>
      )}
      {!p.hasFile && !p.pdfUrl && p.doi && (
        <a href={`https://doi.org/${p.doi}`} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} className="mt-2 inline-flex items-center gap-1 text-xs text-accent-strong">
          <ExternalLink size={12} /> 用 VPN 下載
        </a>
      )}
      <input ref={attachRef} type="file" accept="application/pdf" className="hidden" onClick={(e) => e.stopPropagation()} onChange={(e) => (onAttach(Array.from(e.target.files ?? [])), (e.target.value = ""))} />
      {menu && (
        <div className="absolute right-3 top-11 z-30 w-52 overflow-hidden rounded-xl border border-line bg-bg py-1 text-sm shadow-[var(--shadow)]" onClick={(e) => e.stopPropagation()} onMouseLeave={() => setMenu(false)}>
          {!p.hasFile && <MenuItem onClick={() => (setMenu(false), attachRef.current?.click())}>上傳這篇的 PDF</MenuItem>}
          <div className="px-3 pb-0.5 pt-1.5 text-xs text-ink-faint">移到資料夾</div>
          <MenuItem onClick={() => (update(p.id, { folderId: null }), setMenu(false))}>
            <span className={cx(!p.folderId && "font-medium")}>（不放資料夾）</span>
          </MenuItem>
          {folders.map((f) => (
            <MenuItem key={f.id} onClick={() => (update(p.id, { folderId: f.id }), setMenu(false))}>
              <span className={cx("block truncate", p.folderId === f.id && "font-medium text-accent-strong")}>{f.name}</span>
            </MenuItem>
          ))}
          <div className="my-1 border-t border-line" />
          <MenuItem
            onClick={async () => {
              setMenu(false);
              if (confirm(`刪除「${p.title}」？劃線與筆記也會一併刪除。`)) await deletePaper(p.id);
            }}
          >
            <span className="text-red-600">刪除</span>
          </MenuItem>
        </div>
      )}
    </div>
  );
}

function InlineEdit({ value, onSave, placeholder, render, wrap }: { value: string; onSave: (v: string) => void; placeholder: string; render?: React.ReactNode; wrap?: boolean }) {
  const [editing, setEditing] = useState(false);
  const [v, setV] = useState(value);
  if (editing)
    return (
      <input
        autoFocus
        className="w-full rounded-md border border-accent bg-bg px-2 py-1 text-sm outline-none"
        value={v}
        onChange={(e) => setV(e.target.value)}
        onBlur={() => (setEditing(false), v !== value && onSave(v))}
        onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
      />
    );
  return (
    <button type="button" title={wrap ? value : undefined} className={cx("min-h-7 w-full rounded-md px-1 text-left text-ink-soft hover:bg-muted", wrap ? "line-clamp-3 text-xs leading-snug" : "truncate")} onClick={() => (setV(value), setEditing(true))}>
      {render ?? (value || placeholder)}
    </button>
  );
}

function EmptyState({ onUpload }: { onUpload: () => void }) {
  return (
    <div className="flex flex-col items-center rounded-2xl border border-dashed border-line py-20 text-center">
      <SunMark size={56} />
      <div className="mt-4 text-lg font-semibold">把第一篇論文拖進來</div>
      <p className="mt-1 max-w-md text-sm text-ink-soft">上傳後會在背景整篇翻譯、標出創新性、方法與結果，並找出相關論文。關掉網頁也沒關係，下次打開會從斷點續跑。</p>
      <Button variant="primary" className="mt-5" onClick={onUpload}>
        上傳 PDF
      </Button>
    </div>
  );
}

function DoiDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [doi, setDoi] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <Modal open={open} onClose={onClose} title="以 DOI 加入" width={480}>
      <p className="mb-3 text-sm text-ink-soft">先建立書目。之後用 VPN 下載 PDF 拖進文獻庫，會自動配對到這一筆。</p>
      <input
        className="w-full rounded-lg border border-line bg-bg px-3 py-2 text-sm outline-none focus:border-accent"
        placeholder="10.1509/jmkg.73.2.70"
        value={doi}
        onChange={(e) => setDoi(e.target.value)}
      />
      <div className="mt-4 flex justify-end">
        <Button
          variant="primary"
          disabled={!doi.trim() || busy}
          onClick={async () => {
            setBusy(true);
            try {
              await addByDoi(doi);
              toast("已加入");
              setDoi("");
              onClose();
            } catch (e) {
              toast(`失敗：${e instanceof Error ? e.message : e}`, "error");
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? "查詢中…" : "加入"}
        </Button>
      </div>
    </Modal>
  );
}
