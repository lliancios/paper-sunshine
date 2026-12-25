// PDF download from the reader: the translated layout (original page with the
// text replaced), side by side, and the source with marks, plus the notes files.
// Each file is opened again and checked: page count, Chinese text where it
// belongs, no leftover original text, and the dialog's own report.
// Server: MOCK_STYLE=zh npx next start -p 3100
// Run: PDF=tests/fixtures/pps.pdf OUT=/tmp/export node tests/e2e/export.mjs   (EXPECT_COVER=1 for scans and protected files)
import { mkdirSync, readFileSync } from "node:fs";
import { chromium } from "playwright";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

const PDF = process.env.PDF ?? "tests/fixtures/two-column.pdf";
const OUT = process.env.OUT ?? `${process.env.SHOTS ?? "/tmp"}/export`;
const name = PDF.split("/").pop().replace(/\.pdf$/, "");
mkdirSync(OUT, { recursive: true });
let failed = 0;
const check = (label, ok, detail) => {
  if (!ok) failed++;
  console.log(`${ok ? "✓" : "✗"} ${label}${ok || detail === undefined ? "" : ` ${JSON.stringify(detail)}`}`);
};

async function read(path) {
  const doc = await getDocument({ data: new Uint8Array(readFileSync(path)), disableFontFace: true, useSystemFonts: false, verbosity: 0 }).promise;
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const vp = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    pages.push({ w: vp.width, h: vp.height, text: tc.items.map((it) => it.str ?? "").join("") });
  }
  await doc.loadingTask.destroy();
  return pages;
}
const cjk = (s) => (s.match(/[\u4e00-\u9fff]/g) ?? []).length;

const source = await read(PDF);
// The browser renames non-ASCII download names under a C locale.
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined, env: { ...process.env, LANG: "C.UTF-8", LC_ALL: "C.UTF-8" } });
const ctx = await browser.newContext({ viewport: { width: 1500, height: 1000 }, acceptDownloads: true });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));

await page.goto("http://localhost:3100/");
await page.waitForSelector("text=文獻庫");
await page.setInputFiles("input[type=file][multiple]", PDF);
await page.waitForSelector("tbody tr", { timeout: 60000 });
await page.locator("tbody tr td").first().click();
await page.waitForURL(/\/read/);
await page.waitForSelector('[data-side="tgt"] .ps-tblock', { timeout: 90000 });
const paperId = new URL(page.url()).searchParams.get("id");
// wait until every page is translated
for (let t = 0; t < 300; t++) {
  const done = await page.evaluate(async (paperId) => {
    const db = await new Promise((r) => (indexedDB.open("paper-sunshine").onsuccess = (e) => r(e.target.result)));
    const all = await new Promise((r) => (db.transaction("pageStatus").objectStore("pageStatus").getAll().onsuccess = (e) => r(e.target.result)));
    db.close();
    return all.filter((s) => s.paperId === paperId && s.done).length;
  }, paperId);
  if (done >= source.length) break;
  await page.waitForTimeout(1000);
}
await page.waitForTimeout(800);

// one highlight on the translation, so the marks and the notes have something to show
await page.evaluate(() => {
  const seg = [...document.querySelectorAll('[data-side="tgt"] [data-sid][data-start]')].filter((s) => (s.textContent ?? "").length > 30)[2];
  const r = document.createRange();
  r.setStart(seg.firstChild, 3);
  r.setEnd(seg.firstChild, 18);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(r);
});
await page.waitForSelector('[data-popover] button[title^="黃色"]', { timeout: 5000 });
await page.click('[data-popover] button[title^="黃色"]');
await page.waitForTimeout(500);

await page.click('button[title="匯出"]');
await page.locator("[data-export-menu] button", { hasText: "下載 PDF" }).click();
await page.waitForSelector("[data-export-dialog]");
await page.waitForTimeout(300);
await page.screenshot({ path: `${OUT}/${name}-dialog.png` });

const setTick = async (which, on) => {
  const el = page.locator(`[data-include="${which}"]`);
  if (await el.isDisabled()) return;
  if (((await el.getAttribute("aria-checked")) === "true") !== on) await el.click();
};

async function download(layout, opts = {}) {
  await page.click(`[data-layout="${layout}"]`);
  await setTick("mine", true);
  await setTick("auto", !!opts.auto);
  await setTick("notes", !!opts.notes);
  const [dl] = await Promise.all([page.waitForEvent("download", { timeout: 240000 }), page.click('[data-export="pdf"]')]);
  const file = `${OUT}/${name}-${layout}.pdf`;
  await dl.saveAs(file);
  await page.waitForSelector("[data-export-report]", { timeout: 10000 });
  const report = await page.locator("[data-export-report] li").allInnerTexts();
  const warns = await page.locator('[data-export-report] li[data-tone="warn"]').allInnerTexts();
  return { file, suggested: dl.suggestedFilename(), report, warns };
}

// 1) translated layout, with AI highlights and the notes pages
const tgt = await download("tgt", { auto: true, notes: true });
console.log("report (tgt):", tgt.report.join(" | "));
await page.screenshot({ path: `${OUT}/${name}-report.png` });
check("file name ends with _繁體中文原版翻譯.pdf", tgt.suggested.endsWith("_繁體中文原版翻譯.pdf"), tgt.suggested);
const tp = await read(tgt.file);
check("translated file keeps every page (plus notes pages)", tp.length > source.length && tp.slice(0, source.length).every((p, i) => Math.abs(p.w - source[i].w) < 1 && Math.abs(p.h - source[i].h) < 1), { out: tp.length, in: source.length });
const zhPages = tp.slice(0, source.length).filter((p) => cjk(p.text) > 40).length;
check("the pages are in Chinese", zhPages >= Math.max(1, source.length - 2), { zhPages, of: source.length });
check("the check found no leftover original text", tgt.report.some((l) => l.includes("逐頁檢查")) && !tgt.warns.some((l) => l.includes("殘留")), tgt.warns);
check("no block ran out of room", !tgt.warns.some((l) => l.includes("放不下")), tgt.warns);
check("notes pages carry the highlight", /劃線筆記整理/.test(tp[tp.length - 1].text) || tp.slice(source.length).some((p) => /劃線筆記整理/.test(p.text)));
// a protected file is turned into page images first; the report says so instead
const raster = tgt.report.some((l) => l.includes("保護"));
if (process.env.EXPECT_COVER) check("scan or protected file: the original text was painted over", raster || tgt.report.some((l) => l.includes("紙色")), tgt.report);
else check("born-digital: the text was removed, not painted over", !tgt.report.some((l) => l.includes("紙色")), tgt.report);

// 2) side by side
const both = await download("both");
const bp = await read(both.file);
check("side by side: same page count, each page twice as wide", bp.length === source.length && bp.every((p, i) => Math.abs(p.w - (source[i].w * 2 + 8)) < 2 && Math.abs(p.h - source[i].h) < 1), { w: bp[0]?.w, src: source[0].w });
check("side by side: both languages on a page", bp.some((p) => cjk(p.text) > 40 && (raster || /[A-Za-z]{4,}/.test(p.text))));
check("side by side: file name", both.suggested.endsWith("_中英對照.pdf"), both.suggested);

// 3) the source with marks
const src = await download("src");
const sp = await read(src.file);
check("source with marks: pages unchanged", sp.length === source.length && sp.every((p, i) => Math.abs(p.w - source[i].w) < 1));
check("source with marks: file name", src.suggested.endsWith("_原文劃線.pdf"), src.suggested);

// 4) notes on their own
const [n1] = await Promise.all([page.waitForEvent("download", { timeout: 60000 }), page.click('[data-export="notes-pdf"]')]);
await n1.saveAs(`${OUT}/${name}-notes.pdf`);
const np = await read(`${OUT}/${name}-notes.pdf`);
check("notes PDF lists the highlight", np.length >= 1 && /劃線筆記整理/.test(np[0].text) && /p\.\s*\d+/.test(np[0].text), np[0]?.text.slice(0, 80));
const [n2] = await Promise.all([page.waitForEvent("download", { timeout: 60000 }), page.click('[data-export="md"]')]);
await n2.saveAs(`${OUT}/${name}-notes.md`);
const md = readFileSync(`${OUT}/${name}-notes.md`, "utf8");
check("notes Markdown has a group and an item", /^## /m.test(md) && /^- /m.test(md), md.slice(0, 120));

check("no page errors", errors.length === 0, errors.slice(0, 3));
await browser.close();
console.log(failed ? `export: ${failed} check(s) failed` : "export: all checks passed");
process.exit(failed ? 1 : 0);
