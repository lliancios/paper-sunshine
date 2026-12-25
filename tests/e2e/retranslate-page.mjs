// 「重新翻譯這一頁」: only the page being read is translated again; the others keep their translation.
// Server: MOCK_STYLE=zh npx next start -p 3100
import { chromium } from "playwright";
const PDF = process.env.PDF ?? "tests/fixtures/two-column.pdf";
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
page.on("dialog", (d) => d.accept());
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
const state = () =>
  page.evaluate(async (paperId) => {
    const db = await new Promise((r) => (indexedDB.open("paper-sunshine").onsuccess = (e) => r(e.target.result)));
    const all = (store) => new Promise((r) => (db.transaction(store).objectStore(store).getAll().onsuccess = (e) => r(e.target.result)));
    const st = (await all("pageStatus")).filter((s) => s.paperId === paperId);
    const tr = (await all("translations")).filter((s) => s.paperId === paperId);
    db.close();
    return { done: st.filter((s) => s.done).map((s) => s.page).sort(), at: Object.fromEntries(st.map((s) => [s.page, s.at])), perPage: tr.reduce((m, r) => ((m[r.page] = (m[r.page] ?? 0) + 1), m), {}) };
  }, paperId);
let before;
for (let t = 0; t < 120; t++) {
  before = await state();
  if (before.done.length >= 3) break;
  await page.waitForTimeout(1000);
}
await page.waitForTimeout(1200);
before = await state();
await page.click('button[title="論文資訊"]');
await page.click("[data-retranslate-page]");
let after;
for (let t = 0; t < 60; t++) {
  await page.waitForTimeout(1000);
  after = await state();
  if (after.done.includes(0) && after.at[0] > before.at[0]) break;
}
let failed = 0;
const check = (label, ok, detail) => {
  if (!ok) failed++;
  console.log(`${ok ? "✓" : "✗"} ${label}${ok ? "" : ` ${JSON.stringify(detail)}`}`);
};
check("the page was translated again", after.done.includes(0) && after.at[0] > before.at[0] && after.perPage[0] === before.perPage[0], { before: before.at[0], after: after.at[0], n: after.perPage[0] });
check("the other pages were left alone", before.done.filter((p) => p !== 0).every((p) => after.at[p] === before.at[p] && after.perPage[p] === before.perPage[p]), { before: before.at, after: after.at });
check("no page errors", errors.length === 0, errors.slice(0, 2));
await browser.close();
console.log(failed ? `retranslate-page: ${failed} check(s) failed` : "retranslate-page: all checks passed");
process.exit(failed ? 1 : 0);
