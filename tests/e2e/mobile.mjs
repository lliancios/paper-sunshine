// Phone layout (390×844, touch): library header, cards, bottom bar; reader
// with the three views (對照 stacks top and bottom when upright), column zoom,
// pinch zoom, the bottom tab bar and panel. Fails on horizontal page scroll.
//   MOCK_STYLE=zh npx next start -p 3100 &
//   PDF=tests/fixtures/two-column.pdf SHOTS=/tmp/shots node tests/e2e/mobile.mjs
import { chromium } from "playwright";

const BASE = process.env.BASE ?? "http://localhost:3100";
const SHOTS = process.env.SHOTS ?? "/tmp";
const PDF = process.env.PDF ?? "tests/fixtures/two-column.pdf";
const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: UA });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => m.type() === "error" && !/Failed to load resource|net::ERR/.test(m.text()) && errors.push(m.text()));
let failures = 0;
const check = (ok, msg) => {
  console.log(`${ok ? "✓" : "✗"} ${msg}`);
  if (!ok) failures++;
};
const overflowX = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
const shot = (name) => page.screenshot({ path: `${SHOTS}/mobile-${name}.png` });

// ---------------------------------------------------------------- library
await page.goto(`${BASE}/`);
await page.waitForSelector("input[type=file][multiple]", { state: "attached" });
await page.waitForTimeout(800);
await page.setInputFiles("input[type=file][multiple]", PDF);
await page.waitForSelector("[data-card]", { timeout: 30000 });
// Bibliographic data as a lookup would fill it in (no lookup service in the test).
await page.evaluate(
  () =>
    new Promise((res, rej) => {
      const open = indexedDB.open("paper-sunshine");
      open.onsuccess = () => {
        const tx = open.result.transaction(["papers", "folders"], "readwrite");
        const st = tx.objectStore("papers");
        const now = Date.now();
        tx.objectStore("folders").put({ id: "f-thesis", name: "碩士論文文獻", createdAt: now, updatedAt: now });
        st.getAll().onsuccess = (e) => {
          const p = e.target.result[0];
          Object.assign(p, {
            authors: [
              { family: "Challagalla", given: "Goutam", display: "Goutam Challagalla" },
              { family: "Venkatesh", given: "R.", display: "R. Venkatesh" },
              { family: "Kohli", given: "Ajay K.", display: "Ajay K. Kohli" },
            ],
            year: 2009,
            journal: "Journal of Marketing",
            note: "三足：主動行為。主動售後服務的三面向：主動預防、主動教育、主動尋求回饋（p. 71）",
            tags: ["01 三足"],
            folderId: "f-thesis",
          });
          st.put(p);
          st.put({ id: "wait-1", title: "Cultivating Service Brand Equity", authors: [{ family: "Berry", given: "Leonard L.", display: "Leonard L. Berry" }], year: 2000, journal: "Journal of the Academy of Marketing Science", doi: "10.1177/0092070300281012", addedAt: now - 5, updatedAt: now, rating: 0, note: "", tags: [], folderId: "f-thesis", hasFile: false });
        };
        tx.oncomplete = () => res(true);
        tx.onerror = () => rej(tx.error);
      };
      open.onerror = () => rej(open.error);
    }),
);
await page.reload();
await page.waitForSelector("[data-card]");
await page.waitForTimeout(600);
await shot("1-library");
check((await overflowX()) <= 0, `library: no horizontal page scroll (${await overflowX()})`);
const up = await page.locator("[data-upload]").boundingBox();
check(up && up.height < 48 && up.width >= 36, `library: upload button is a normal button (${Math.round(up?.width)}×${Math.round(up?.height)})`);
check((await page.locator("[data-bottom-nav] button").count()) === 5, "library: bottom bar with 5 items");
const authors = await page.locator("[data-card] [data-authors]").allTextContents();
check(authors.some((a) => a.includes("Challagalla, Venkatesh & Kohli") && a.includes("2009") && a.includes("Journal of Marketing")), `library: card shows authors, year, journal (${authors[0]})`);
check((await page.locator("[data-folder-chips] a").count()) === 2, "library: folders as chips");
check((await page.getByText("需要 PDF").count()) >= 1, "library: an entry without a PDF says so");
// card menu: move, upload, delete
await page.locator("[data-card]").first().locator('button[title="更多"]').tap();
check(await page.getByText("移到資料夾").isVisible(), "library: card menu opens");
await shot("2-card-menu");
await page.keyboard.press("Escape");
await page.mouse.click(5, 300);

// ----------------------------------------------------------------- reader
await page.getByText("Recovery, Work Engagement").first().tap();
await page.waitForURL(/\/read/);
await page.waitForSelector('[data-side="tgt"] .ps-tblock', { timeout: 60000 });
await page.waitForTimeout(2500);
check((await page.locator("[data-phone-toolbar]").count()) === 1, "reader: phone toolbar");
check((await page.locator('[data-rail="phone"] button').count()) >= 9, "reader: bottom tab bar");
const state = () =>
  page.evaluate(() => {
    const panes = [...document.querySelectorAll("[data-pane]")].map((p) => {
      const r = p.getBoundingClientRect();
      return { side: p.dataset.paneSide, x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), top: p.scrollTop, left: Math.round(p.scrollLeft), sw: p.scrollWidth };
    });
    const row = document.querySelector("[data-row]").getBoundingClientRect();
    return { panes, stacked: !!document.querySelector("[data-stacked]"), pageW: Math.round(row.width) };
  });
let st = await state();
check(st.panes.length === 1 && st.panes[0].side === "tgt", "reader: opens on the translation");
check(st.pageW > 390 * 1.3, `reader: one text column fills the screen (page drawn ${st.pageW}px wide)`);
check(st.panes[0].left > 20, `reader: starts at the first column, not the margin (scrollLeft ${st.panes[0].left})`);
await shot("3-reader-tgt");
check((await overflowX()) <= 0, "reader: no horizontal page scroll");

// read down the page, then switch view: the place is kept
await page.evaluate(() => {
  const p = document.querySelector('[data-pane="0"]');
  p.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  p.scrollTop = 640;
});
await page.waitForTimeout(300);
const leftBefore = (await state()).panes[0].left;
await page.locator("[data-phone-toolbar]").getByText("原文", { exact: true }).tap();
await page.waitForTimeout(700);
st = await state();
check(st.panes.length === 1 && st.panes[0].side === "src", "reader: 原文 view");
check(Math.abs(st.panes[0].top - 640) < 4 && Math.abs(st.panes[0].left - leftBefore) < 4, `reader: switching view keeps the place (top ${st.panes[0].top}, left ${st.panes[0].left} vs ${leftBefore})`);
await shot("4-reader-src");

await page.locator("[data-phone-toolbar]").getByText("對照", { exact: true }).tap();
await page.waitForTimeout(900);
st = await state();
check(st.panes.length === 2 && st.stacked && st.panes[0].w === 390 && st.panes[1].y > st.panes[0].y + 100, `reader: 對照 stacks original over translation (${JSON.stringify(st.panes.map((p) => [p.side, p.y, p.h]))})`);
check(Math.abs(st.panes[0].top - 640) < 4 && Math.abs(st.panes[1].top - 640) < 4 && Math.abs(st.panes[1].left - leftBefore) < 4, `reader: the new pane opens at the same place (${st.panes.map((p) => `${p.top}/${p.left}`).join(" ")})`);
// scrolling one pane moves the other
await page.evaluate(() => {
  const p = document.querySelector('[data-pane="0"]');
  p.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  p.scrollTop = 420;
});
await page.waitForTimeout(400);
st = await state();
check(Math.abs(st.panes[1].top - 420) < 3, `reader: panes scroll together (${st.panes[0].top} / ${st.panes[1].top})`);
await shot("5-reader-both");

// whole page ↔ column
const before = st.pageW;
await page.locator('[data-phone-toolbar] button[title="顯示整頁"]').tap();
await page.waitForTimeout(700);
st = await state();
check(st.pageW <= 390 && st.pageW < before, `reader: whole-page zoom (${before} → ${st.pageW}px)`);
await shot("6-reader-both-fit");

// pinch out with two fingers
const cdp = await ctx.newCDPSession(page);
const pane = st.panes[1];
const cx = pane.x + pane.w / 2;
const cy = pane.y + pane.h / 2;
const pts = (d) => [
  { x: cx - d, y: cy, id: 1 },
  { x: cx + d, y: cy, id: 2 },
];
await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: pts(30) });
for (const d of [40, 55, 70, 85]) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: pts(d) });
await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
await page.waitForTimeout(800);
const zoomed = await state();
check(zoomed.pageW > st.pageW * 2.2 && zoomed.pageW < st.pageW * 3.4, `reader: pinch zooms (${st.pageW} → ${zoomed.pageW}px)`);
check(!(await page.evaluate(() => [...document.querySelectorAll("[data-pane] > div")].some((d) => d.style.transform))), "reader: pinch leaves no leftover transform");
check(Math.abs(zoomed.panes[0].left - zoomed.panes[1].left) < 3 && Math.abs(zoomed.panes[0].top - zoomed.panes[1].top) < 3, "reader: both panes land on the same spot after the pinch");
await shot("7-reader-pinched");

// bottom tab bar → panel
await page.locator('[data-rail="phone"] button[title="一頁速覽"]').tap();
await page.waitForSelector("[data-right-panel]");
await page.waitForTimeout(500);
const panel = await page.locator("[data-right-panel]").boundingBox();
check(panel.width === 390 && panel.height > 300 && panel.y > 150, `reader: panel opens from the bottom (${Math.round(panel.height)}px tall, pages stay visible above)`);
await shot("8-reader-panel");
await page.locator('[data-right-panel] button[title="關閉"]').tap();

// overflow menu
await page.locator('[data-phone-toolbar] button[title="更多"]').tap();
check(await page.locator("[data-phone-menu]").getByText("下載與匯出…").isVisible(), "reader: more menu");
await shot("9-reader-menu");
await page.locator("[data-phone-menu]").getByText("論文資訊").tap();
await page.waitForTimeout(400);
check((await overflowX()) <= 0, "reader: info panel fits the screen");
await shot("10-reader-info");

// landscape: side by side again
await page.setViewportSize({ width: 844, height: 390 });
await page.waitForTimeout(900);
st = await state();
check(st.panes.length === 2 && !st.stacked && Math.abs(st.panes[0].y - st.panes[1].y) < 2, "reader: landscape shows the two panes side by side");
await shot("11-reader-landscape");

check(!errors.length, `no page errors${errors.length ? `: ${errors.slice(0, 3).join(" | ")}` : ""}`);
await browser.close();
console.log(failures ? `\n${failures} check(s) failed` : "\nmobile: all checks passed");
process.exit(failures ? 1 : 0);
