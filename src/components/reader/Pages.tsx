"use client";
// Split view: the original and the translation live in two independent
// scroll panes. Both panes lay pages out with identical geometry, so keeping
// them aligned is just copying scrollTop/scrollLeft from the pane you are
// touching to the other one. Zoom in and the right pane still shows the same
// corner of the same page as the left pane.
import { ChevronLeft, ChevronRight, MapPin, Undo2, X } from "lucide-react";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { DocModel, Side } from "@/engine/types";
import { fitPageToInk } from "@/lib/inkFit";
import { type InkSpan, acquireRender, blit, inkSpans, samplePaperColors } from "@/lib/pdf";
import { setFocus } from "@/lib/pipeline";
import { useReader } from "@/store/reader";
import { cx, useMedia } from "../ui";
import { clearFocus, scrollToSentences, useReaderData } from "./ReaderData";
import { SourceLayer } from "./SourceLayer";
import { TranslatedLayer } from "./TranslatedLayer";
import { InkLayer } from "./InkLayer";

const PANE_PAD = 20;
const PHONE_PAD = 8;
const MIN_SCALE = 0.3;
const MAX_SCALE = 4;

/** The usual text column: its width and left edge in page units (the whole text block for one-column papers). */
export function textColumn(model: DocModel): { w: number; x: number } {
  const cols: { w: number; x: number }[] = [];
  for (const pg of model.pages) for (const b of pg.blocks) if (b.kind === "para" && b.nl >= 3) cols.push({ w: b.r[2] - b.r[0], x: b.r[0] });
  if (cols.length < 3) return { w: 0, x: 0 };
  cols.sort((a, b) => a.w - b.w);
  const w = cols[Math.floor(cols.length / 2)].w;
  const x = Math.min(...cols.filter((c) => Math.abs(c.w - w) < w * 0.15).map((c) => c.x));
  return { w, x };
}

/** Where the fingers were when a pinch ended, so the same spot stays under them after the pages are laid out again. */
interface PinchAnchor {
  row: number;
  fx: number;
  fy: number;
  ox: number;
  oy: number;
}

export function PagesViewport() {
  const { model, paperId } = useReaderData();
  const viewMode = useReader((s) => s.viewMode);
  const zoom = useReader((s) => s.zoom);
  const regionMode = useReader((s) => s.regionMode);
  const set = useReader((s) => s.set);
  const outer = useRef<HTMLDivElement>(null);
  const panes = useRef<(HTMLDivElement | null)[]>([]);
  const leader = useRef(0);
  const anchor = useRef<PinchAnchor | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const width = size.w;
  const sides: Side[] = viewMode === "both" ? ["src", "tgt"] : [viewMode];

  useEffect(() => {
    const el = outer.current;
    if (!el) return;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    return () => ro.disconnect();
  }, []);

  // A phone held upright: side by side would halve an already small page, so
  // the panes stack (original on top, translation below) and still scroll together.
  // (Decided by how the device is held, not by the space left over, so opening a
  // panel below the pages does not flip the layout.)
  const upright = useMedia("(orientation: portrait)");
  const narrow = width > 0 && width < 700;
  const stacked = sides.length > 1 && narrow && upright;
  const pad = narrow ? PHONE_PAD : PANE_PAD;
  const maxW = Math.max(...model.pages.map((p) => p.w));
  const paneW = stacked ? width : width / sides.length;
  const fit = width ? Math.max(MIN_SCALE, (paneW - 2 * pad - (narrow ? 0 : 10)) / maxW) : 1;
  const col = useMemo(() => textColumn(model), [model]);
  const colFit = width && col.w ? Math.min(MAX_SCALE, Math.max(fit, (paneW - 2 * pad) / (col.w + 12))) : fit;
  const scale = zoom === "fit" ? fit : zoom === "col" ? colFit : zoom;

  const clearPinch = useCallback(() => {
    for (const p of panes.current) {
      const inner = p?.firstElementChild as HTMLElement | null;
      if (inner) inner.style.transform = inner.style.transformOrigin = inner.style.willChange = "";
    }
  }, []);

  // Where the reader is, as "this far into that page": survives a change of
  // scale, of view (a pane that appears starts where the other one was) and of
  // orientation.
  const where = useRef<{ row: number; fy: number; fx: number } | null>(null);
  const remember = useCallback((el: HTMLElement) => {
    let row: HTMLElement | null = null;
    for (const r of el.querySelectorAll<HTMLElement>("[data-row]")) {
      if (r.offsetTop <= el.scrollTop + 1 || !row) row = r;
      else break;
    }
    if (row) where.current = { row: Number(row.dataset.row), fy: (el.scrollTop - row.offsetTop) / Math.max(1, row.offsetHeight), fx: (el.scrollLeft - row.offsetLeft) / Math.max(1, row.offsetWidth) };
  }, []);

  const layoutKey = `${sides.join("+")}|${stacked}`;
  const prev = useRef({ scale, zoom, layoutKey });
  useLayoutEffect(() => {
    const a = anchor.current;
    anchor.current = null;
    if (a) clearPinch();
    if (prev.current.scale !== scale || prev.current.layoutKey !== layoutKey) {
      const w = where.current;
      // Column zoom starts at the first column instead of the page margin.
      const colStart = Math.max(0, pad + col.x * scale - 6);
      const toColumn = zoom === "col" && (prev.current.zoom !== "col" || !w || w.fx <= 0.02);
      for (const p of panes.current) {
        if (!p) continue;
        const t = a ?? w;
        const row = t ? p.querySelector<HTMLElement>(`[data-row="${t.row}"]`) : null;
        if (a && row) {
          // Pinch: the point between the fingers stays where it was.
          p.scrollLeft = row.offsetLeft + a.fx * row.offsetWidth - a.ox;
          p.scrollTop = row.offsetTop + a.fy * row.offsetHeight - a.oy;
        } else if (w && row) {
          p.scrollTop = row.offsetTop + w.fy * row.offsetHeight;
          p.scrollLeft = toColumn ? colStart : row.offsetLeft + w.fx * row.offsetWidth;
        } else if (zoom === "col") p.scrollLeft = colStart;
      }
      const lead = panes.current[leader.current] ?? panes.current[0];
      if (lead) remember(lead);
    }
    prev.current = { scale, zoom, layoutKey };
    set({ scale });
  }, [scale, set, zoom, pad, col.x, clearPinch, layoutKey, remember]);

  // Two-finger pinch zoom (phone, iPad). The pages follow the fingers through a
  // CSS transform and are laid out at the new scale once when the fingers lift.
  useEffect(() => {
    const el = outer.current;
    if (!el) return;
    let g: (PinchAnchor & { d0: number; s0: number; k: number }) | null = null;
    const dist = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    const start = (e: TouchEvent) => {
      if (e.touches.length !== 2) return;
      const pane = (e.target as HTMLElement).closest<HTMLElement>("[data-pane]");
      if (!pane) return;
      leader.current = Number(pane.dataset.pane);
      const rect = pane.getBoundingClientRect();
      const ox = (e.touches[0].clientX + e.touches[1].clientX) / 2 - rect.left;
      const oy = (e.touches[0].clientY + e.touches[1].clientY) / 2 - rect.top;
      const px = pane.scrollLeft + ox;
      const py = pane.scrollTop + oy;
      const rows = [...pane.querySelectorAll<HTMLElement>("[data-row]")];
      let row = rows[0];
      for (const r of rows) {
        if (r.offsetTop <= py) row = r;
        else break;
      }
      if (!row) return;
      g = { d0: Math.max(1, dist(e.touches)), s0: useReader.getState().scale, k: 1, row: Number(row.dataset.row), fx: (px - row.offsetLeft) / row.offsetWidth, fy: (py - row.offsetTop) / row.offsetHeight, ox, oy };
      for (const p of panes.current) {
        const inner = p?.firstElementChild as HTMLElement | null;
        if (inner) (inner.style.transformOrigin = `${px}px ${py}px`), (inner.style.willChange = "transform");
      }
    };
    const move = (e: TouchEvent) => {
      if (!g || e.touches.length !== 2) return;
      e.preventDefault();
      g.k = Math.min(MAX_SCALE / g.s0, Math.max(MIN_SCALE / g.s0, dist(e.touches) / g.d0));
      for (const p of panes.current) {
        const inner = p?.firstElementChild as HTMLElement | null;
        if (inner) inner.style.transform = `scale(${g.k})`;
      }
    };
    const end = (e: TouchEvent) => {
      if (!g || e.touches.length >= 2) return;
      const done = g;
      g = null;
      const next = Math.round(done.s0 * done.k * 100) / 100;
      if (Math.abs(next - done.s0) < 0.02) return clearPinch();
      anchor.current = done;
      set({ zoom: next });
    };
    el.addEventListener("touchstart", start, { passive: true });
    el.addEventListener("touchmove", move, { passive: false });
    el.addEventListener("touchend", end);
    el.addEventListener("touchcancel", end);
    return () => {
      el.removeEventListener("touchstart", start);
      el.removeEventListener("touchmove", move);
      el.removeEventListener("touchend", end);
      el.removeEventListener("touchcancel", end);
    };
  }, [set, clearPinch]);

  // Mirror scroll from the pane being touched to the others.
  const noting = useRef(0);
  const onScroll = useCallback((i: number) => {
    if (!panes.current[leader.current]) leader.current = 0; // the leading pane went away with a view change
    if (i !== leader.current) return;
    const src = panes.current[i];
    if (!src) return;
    if (!noting.current)
      noting.current = requestAnimationFrame(() => {
        noting.current = 0;
        const el = panes.current[leader.current] ?? panes.current[0];
        if (el) remember(el);
      });
    panes.current.forEach((p, j) => {
      if (!p || j === i) return;
      if (p.scrollTop !== src.scrollTop) p.scrollTop = src.scrollTop;
      if (p.scrollLeft !== src.scrollLeft) p.scrollLeft = src.scrollLeft;
    });
  }, [remember]);

  // Current page tracking on the first pane.
  useEffect(() => {
    const root = panes.current[0];
    if (!root) return;
    const ratios = new Map<number, number>();
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) ratios.set(Number((e.target as HTMLElement).dataset.row), e.intersectionRatio);
        let best = 0;
        let br = -1;
        for (const [p, r] of ratios) if (r > br || (r === br && p < best)) (best = p), (br = r);
        if (br > 0) {
          set({ currentPage: best });
          setFocus(paperId, best);
        }
      },
      { root, threshold: [0, 0.1, 0.25, 0.5, 0.75, 1] },
    );
    root.querySelectorAll("[data-row]").forEach((r) => io.observe(r));
    return () => io.disconnect();
  }, [paperId, set, model.pages.length, viewMode]);

  // Scroll API used by panels, outline, search and highlights.
  useEffect(() => {
    set({
      scrollToPage: (page: number, y?: number, x?: number) => {
        const i = panes.current[leader.current] ? leader.current : 0;
        const el = panes.current[i];
        const row = el?.querySelector<HTMLElement>(`[data-row="${page}"]`);
        if (!el || !row) return;
        leader.current = i;
        const s = useReader.getState().scale;
        const top = row.offsetTop + (y !== undefined ? y * s - el.clientHeight * 0.3 : -12);
        // When zoomed in, also bring the right column into view.
        const left = x !== undefined && el.scrollWidth > el.clientWidth ? row.offsetLeft + x * s - el.clientWidth * 0.2 : el.scrollLeft;
        el.scrollTo({ top: Math.max(0, top), left: Math.max(0, left), behavior: "smooth" });
      },
      getScrollPos: () => {
        const el = panes.current[leader.current] ?? panes.current[0];
        return { top: el?.scrollTop ?? 0, left: el?.scrollLeft ?? 0 };
      },
      setScrollPos: (pos) => {
        const i = panes.current[leader.current] ? leader.current : 0;
        leader.current = i;
        panes.current[i]?.scrollTo({ top: pos.top, left: pos.left, behavior: "smooth" });
      },
    });
    return () => set({ scrollToPage: null, getScrollPos: null, setScrollPos: null });
  }, [set]);

  // Ctrl/⌘ + wheel zoom on desktop.
  useEffect(() => {
    const el = outer.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const s = useReader.getState().scale;
      set({ zoom: Math.round(Math.min(MAX_SCALE, Math.max(MIN_SCALE, s * (e.deltaY < 0 ? 1.08 : 1 / 1.08))) * 100) / 100 });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [set]);

  return (
    <div ref={outer} className={cx("flex h-full bg-reader", stacked && "flex-col", regionMode && "ps-region-mode")} data-reader-root data-stacked={stacked || undefined}>
      {sides.map((side, i) => (
        <div
          key={side}
          ref={(el) => {
            panes.current[i] = el;
          }}
          data-pane={i}
          data-pane-side={side}
          onScroll={() => onScroll(i)}
          onPointerEnter={() => (leader.current = i)}
          onPointerDown={() => (leader.current = i)}
          onTouchStart={() => (leader.current = i)}
          onWheel={() => (leader.current = i)}
          className={cx("scroll-thin relative min-h-0 min-w-0 flex-1 overflow-auto", !stacked && "h-full", i > 0 && (stacked ? "border-t-2 border-line" : "border-l border-line"))}
          style={{ overscrollBehavior: "contain", touchAction: "pan-x pan-y" }}
        >
          <div className="flex flex-col items-center" style={{ padding: pad, gap: narrow ? 10 : 16, minWidth: "fit-content" }}>
            {model.pages.map((p) => (
              <PageBox key={p.i} index={p.i} scale={scale} side={side} />
            ))}
          </div>
          {stacked && <div className="pointer-events-none sticky bottom-1.5 left-1.5 z-10 -mt-6 ml-1.5 inline-block rounded-full bg-black/55 px-2 py-0.5 text-[10px] font-medium text-white">{side === "src" ? "原文" : "譯文"}</div>}
        </div>
      ))}
    </div>
  );
}

const PageBox = memo(function PageBox({ index, scale, side }: { index: number; scale: number; side: Side }) {
  const { model, paperId } = useReaderData();
  const page = model.pages[index];
  const w = Math.round(page.w * scale);
  const h = Math.round(page.h * scale);
  const boxRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [near, setNear] = useState(false);
  const [colors, setColors] = useState<Map<string, string>>(() => new Map());
  const [ink, setInk] = useState<Map<string, InkSpan>>(() => new Map());

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const root = el.closest<HTMLElement>(".overflow-auto");
    const io = new IntersectionObserver(([e]) => setNear(e.isIntersecting), { root, rootMargin: "900px 400px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    const c = canvasRef.current;
    if (!near) {
      if (c) c.width = c.height = 0; // free memory (iPad)
      return;
    }
    const r = acquireRender(paperId, index, scale);
    let alive = true;
    void r.promise.then((off) => {
      if (!off || !alive) return r.release();
      blit(off, canvasRef.current);
      if (!page.inkFit) void fitPageToInk(paperId, index, off).catch(() => {});
      if (side === "tgt") {
        const blocks = page.blocks.filter((b) => b.kind !== "skip").map((b) => ({ id: b.id, r: b.r }));
        setColors(samplePaperColors(off, blocks, off.width / page.w));
        // Not labels: those sit inside figures, next to lines the translation must not paint over.
        const text = page.blocks.filter((b) => (b.kind === "para" && b.nl >= 2) || b.kind === "heading" || b.kind === "caption").map((b) => ({ id: b.id, r: b.r, fs: b.fs }));
        setInk(inkSpans(off, text, off.width / page.w));
      }
      r.release();
    });
    return () => {
      alive = false;
      r.release();
    };
  }, [near, scale, paperId, index, page, side]);

  return (
    <div ref={boxRef} data-row={index} className="relative shrink-0 bg-white shadow-sm ring-1 ring-black/5" style={{ width: w, height: h }}>
      <canvas ref={canvasRef} className="absolute inset-0" style={{ width: w, height: h }} />
      {near && (side === "src" ? <SourceLayer index={index} scale={scale} /> : <TranslatedLayer index={index} scale={scale} colors={colors} ink={ink} />)}
      {near && <InkLayer index={index} side={side} />}
      {near && <FocusTag index={index} scale={scale} side={side} />}
    </div>
  );
});

/** "p.71 左欄第 12 行" tag above the first cited line, with a way back. Shown in the first pane only. */
function FocusTag({ index, scale, side }: { index: number; scale: number; side: Side }) {
  const { model, paper } = useReaderData();
  const focus = useReader((s) => (s.focus && s.focus.page === index ? s.focus : null));
  const firstPane = useReader((s) => s.viewMode !== "both" || side === "src");
  if (!focus || !firstPane) return null;
  const pc = model.sentences[focus.sids[0]]?.pieces.find((p) => p.p === index);
  if (!pc) return null;
  const top = Math.max(4, pc.r[1] * scale - 30);
  const left = Math.max(4, pc.r[0] * scale - 4);
  return (
    <div className="ps-focus-tag" style={{ top, left }} data-popover>
      <MapPin size={12} />
      <span className="px-1 font-medium">{focus.label}</span>
      {focus.trail && focus.trail.list.length > 1 && (
        <>
          <button
            type="button"
            title="上一個出處"
            disabled={focus.trail.index === 0}
            className="disabled:opacity-40"
            onClick={() => {
              const t = focus.trail!;
              scrollToSentences(model, t.list[t.index - 1], paper, { list: t.list, index: t.index - 1 });
            }}
          >
            <ChevronLeft size={13} />
          </button>
          <span className="tabular-nums text-[11px] opacity-90">
            {focus.trail.index + 1}/{focus.trail.list.length}
          </span>
          <button
            type="button"
            title="下一個出處"
            disabled={focus.trail.index >= focus.trail.list.length - 1}
            className="disabled:opacity-40"
            onClick={() => {
              const t = focus.trail!;
              scrollToSentences(model, t.list[t.index + 1], paper, { list: t.list, index: t.index + 1 });
            }}
          >
            <ChevronRight size={13} />
          </button>
        </>
      )}
      {focus.back && (
        <button type="button" title="回到跳轉前閱讀的位置" onClick={() => clearFocus(true)}>
          <Undo2 size={12} /> 回原處
        </button>
      )}
      <button type="button" title="取消標示（Esc）" onClick={() => clearFocus(false)}>
        <X size={12} />
      </button>
    </div>
  );
}
