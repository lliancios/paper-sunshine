// Library list: an entry without a PDF (reading list, placeholder) gets a
// translated title under its original title, without opening anything.
// Server: MOCK_STYLE=zh npx next start -p 3100
import { chromium } from "playwright";
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
await page.goto("http://localhost:3100/");
await page.waitForSelector("text=文獻庫");
await page.evaluate(async () => {
  const db = await new Promise((r) => (indexedDB.open("paper-sunshine").onsuccess = (e) => r(e.target.result)));
  const now = Date.now();
  const row = (id, title, extra = {}) => ({ id, title, authors: [{ display: "J. Michael Crant", family: "Crant", given: "J. Michael" }], year: 2000, journal: "Journal of Management", addedAt: now, updatedAt: now, rating: 0, note: "", tags: [], hasFile: false, metaDone: true, ...extra });
  const tx = db.transaction("papers", "readwrite");
  tx.objectStore("papers").put(row("t-en", "Proactive Behavior in Organizations"));
  tx.objectStore("papers").put(row("t-zh", "服務型品牌建構歷程之研究"));
  tx.objectStore("papers").put(row("t-has", "Building Brand Community", { titleZh: "建立品牌社群" }));
  await new Promise((r) => (tx.oncomplete = r));
  db.close();
});
await page.reload();
await page.waitForSelector("tbody tr");
let zh = [];
for (let t = 0; t < 40; t++) {
  zh = await page.locator("tbody [data-title-zh]").allInnerTexts();
  if (zh.length >= 2) break;
  await page.waitForTimeout(500);
}
let failed = 0;
const check = (label, ok, detail) => {
  if (!ok) failed++;
  console.log(`${ok ? "✓" : "✗"} ${label}${ok ? "" : ` ${JSON.stringify(detail)}`}`);
};
check("an entry without a PDF gets a translated title", zh.some((t) => t.includes("Proactive Behavior in Organizations") && t.startsWith("〔示範〕")), zh);
check("an existing translated title is kept", zh.includes("建立品牌社群"), zh);
check("a title already in the reader's language is left alone", zh.length === 2, zh);
check("no page errors", errors.length === 0, errors.slice(0, 2));
await browser.close();
console.log(failed ? `title-zh: ${failed} check(s) failed` : "title-zh: all checks passed");
process.exit(failed ? 1 : 0);
