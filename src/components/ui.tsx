"use client";
import { Star, X } from "lucide-react";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { create } from "zustand";

/** True when the media query matches (false during server render). */
export function useMedia(query: string): boolean {
  return useSyncExternalStore(
    (cb) => {
      const mq = matchMedia(query);
      mq.addEventListener("change", cb);
      return () => mq.removeEventListener("change", cb);
    },
    () => matchMedia(query).matches,
    () => false,
  );
}
/** Phone-sized screen (the reader and library switch to their compact layout). */
export const usePhone = () => useMedia("(max-width: 639px)");

export function cx(...c: (string | false | null | undefined)[]) {
  return c.filter(Boolean).join(" ");
}

export function IconButton({
  title,
  onClick,
  active,
  children,
  className,
  disabled,
}: {
  title: string;
  onClick?: () => void;
  active?: boolean;
  children: ReactNode;
  className?: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      disabled={disabled}
      onClick={onClick}
      className={cx(
        "ps-key inline-flex h-8 min-w-8 items-center justify-center gap-1 rounded-lg px-1.5 text-ink-soft transition-colors hover:bg-muted hover:text-ink disabled:opacity-40",
        active && "bg-accent-soft text-accent-strong hover:bg-accent-soft hover:text-accent-strong",
        className,
      )}
    >
      {children}
    </button>
  );
}

export function Button({
  children,
  onClick,
  variant = "default",
  className,
  disabled,
  type = "button",
  title,
  ...rest
}: {
  children: ReactNode;
  onClick?: () => void;
  variant?: "default" | "primary" | "ghost" | "danger";
  className?: string;
  disabled?: boolean;
  type?: "button" | "submit";
  title?: string;
  /** data-* attributes (test hooks) are passed on to the button. */
  [data: `data-${string}`]: string | boolean | undefined;
}) {
  return (
    <button
      {...rest}
      type={type}
      title={title}
      disabled={disabled}
      onClick={onClick}
      className={cx(
        "ps-btn inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors disabled:opacity-50",
        variant === "primary" && "is-primary bg-ink text-bg",
        variant === "ghost" && "is-ghost",
        variant === "default" && "border border-line bg-bg text-ink hover:bg-muted",
        variant === "ghost" && "text-ink-soft hover:bg-muted hover:text-ink",
        variant === "danger" && "border border-red-200 text-red-600 hover:bg-red-50 dark:border-red-900 dark:hover:bg-red-950",
        className,
      )}
    >
      {children}
    </button>
  );
}

export function Modal({
  open,
  onClose,
  title,
  children,
  width = 640,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children: ReactNode;
  width?: number;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="ps-backdrop fixed inset-0 z-[100] flex items-start justify-center bg-black/30 p-4 pt-[6vh]" onMouseDown={onClose}>
      <div
        className="ps-pop flex max-h-[88vh] w-full flex-col overflow-hidden rounded-2xl border border-line bg-bg shadow-[var(--shadow)]"
        style={{ maxWidth: width }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-line px-5 py-3">
          <div className="text-base font-semibold">{title}</div>
          <IconButton title="關閉" onClick={onClose}>
            <X size={18} />
          </IconButton>
        </div>
        <div className="scroll-thin overflow-y-auto p-5">{children}</div>
      </div>
    </div>
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  className,
}: {
  value: T;
  options: { value: T; label: ReactNode }[];
  onChange: (v: T) => void;
  className?: string;
}) {
  // A raised thumb slides under the chosen option. It is measured from the
  // option itself, so labels of any width work; until then the option draws it.
  const ref = useRef<HTMLDivElement>(null);
  const [thumb, setThumb] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const at = options.findIndex((o) => o.value === value);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const b = el.querySelector<HTMLElement>("[aria-pressed='true']");
      setThumb((t) => {
        const n = b && b.offsetWidth ? { x: b.offsetLeft, y: b.offsetTop, w: b.offsetWidth, h: b.offsetHeight } : null;
        return n && t && n.x === t.x && n.y === t.y && n.w === t.w && n.h === t.h ? t : n;
      });
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    for (const c of Array.from(el.children)) ro.observe(c);
    return () => ro.disconnect();
  }, [at, options.length]);
  return (
    <div ref={ref} className={cx("ps-seg-track relative inline-flex rounded-xl bg-muted p-1", className)}>
      {thumb && <span aria-hidden className="ps-seg-thumb" style={{ width: thumb.w, height: thumb.h, transform: `translate(${thumb.x}px, ${thumb.y}px)` }} />}
      {options.map((o) => (
        <button
          type="button"
          key={o.value}
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          className={cx(
            "relative z-[1] flex-1 whitespace-nowrap rounded-lg px-3 py-1 text-sm transition-colors",
            value === o.value ? cx("font-medium text-ink", !thumb && "bg-bg shadow-sm") : "text-ink-soft hover:text-ink",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Stars({ value, onChange, size = 15 }: { value: number; onChange?: (v: number) => void; size?: number }) {
  return (
    <div className="inline-flex" onClick={(e) => e.stopPropagation()}>
      {[1, 2, 3, 4, 5].map((n) => (
        <button type="button" key={n} title={`${n} 星`} onClick={() => onChange?.(n === value ? 0 : n)} className="ps-star p-0.5">
          <Star size={size} className={n <= value ? "fill-amber-400 text-amber-400" : "text-ink-faint"} strokeWidth={1.5} />
        </button>
      ))}
    </div>
  );
}

export function Markdown({ children }: { children: string | null | undefined }) {
  return (
    <div className="ps-md">
      <ReactMarkdown remarkPlugins={[remarkGfm]}>{typeof children === "string" ? children : String(children ?? "")}</ReactMarkdown>
    </div>
  );
}

export function Badge({ children, tone = "gray" }: { children: ReactNode; tone?: "gray" | "amber" | "violet" | "green" | "red" }) {
  const tones = {
    gray: "bg-muted text-ink-soft",
    amber: "bg-accent-soft text-accent-strong",
    violet: "bg-violet-100 text-violet-700 dark:bg-violet-950 dark:text-violet-300",
    green: "bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300",
    red: "bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300",
  };
  return <span className={cx("inline-flex items-center rounded-md px-1.5 py-0.5 text-[11px] font-medium", tones[tone])}>{children}</span>;
}

export function relTime(ts?: number): string {
  if (!ts) return "";
  const d = (Date.now() - ts) / 1000;
  if (d < 60) return "剛剛";
  if (d < 3600) return `${Math.floor(d / 60)} 分鐘前`;
  if (d < 86400) return `${Math.floor(d / 3600)} 小時前`;
  if (d < 86400 * 30) return `${Math.floor(d / 86400)} 天前`;
  return new Date(ts).toLocaleDateString("zh-TW");
}

// ---------------------------------------------------------------- toast ----
interface ToastState {
  items: { id: number; text: string; tone: "info" | "error" }[];
  push: (text: string, tone?: "info" | "error") => void;
}
export const useToast = create<ToastState>((set) => ({
  items: [],
  push: (text, tone = "info") => {
    const id = Date.now() + Math.random();
    set((s) => ({ items: [...s.items, { id, text, tone }] }));
    setTimeout(() => set((s) => ({ items: s.items.filter((i) => i.id !== id) })), tone === "error" ? 6000 : 2600);
  },
}));
export const toast = (text: string, tone: "info" | "error" = "info") => useToast.getState().push(text, tone);

export function Toasts() {
  const items = useToast((s) => s.items);
  return (
    <div className="pointer-events-none fixed bottom-5 left-1/2 z-[200] flex -translate-x-1/2 flex-col items-center gap-2">
      {items.map((t) => (
        <div
          key={t.id}
          className={cx(
            "ps-toast rounded-xl px-4 py-2 text-sm",
            t.tone === "error" ? "bg-red-600 text-white" : "bg-ink text-bg",
          )}
        >
          {t.text}
        </div>
      ))}
    </div>
  );
}

export async function copyText(text: string, label = "已複製") {
  try {
    await navigator.clipboard.writeText(text);
    toast(label);
  } catch {
    toast("無法存取剪貼簿", "error");
  }
}
