// A reading list added on the cloud side (entries with bibliographic data and
// a cloud drive link, no PDF yet) arrives on a device by sync, shows up in its
// folder with tags and notes, and each entry downloads its own PDF:
//   node tests/e2e/fake-supabase.mjs &
//   node tests/e2e/fake-drive.mjs list-file-0001=$LINKED list-file-0002=$PDF &
//   FETCH_PDF_DRIVE_BASE=http://localhost:54330 SUPABASE_URL=http://localhost:54321 SUPABASE_ANON_KEY=fake MOCK_STYLE=zh npx next start -p 3100 &
//   node tests/e2e/reading-list.mjs
// ROWS=<file.json> replaces the built-in rows with real ones ([{tbl,id,paper_id,data,deleted,updated_at}]).
import { readFileSync } from "node:fs";
import { chromium } from "playwright";

const BASE = process.env.BASE ?? "http://localhost:3100";
const SB = process.env.SB ?? "http://localhost:54321";
const SHOTS = process.env.SHOTS ?? "/tmp";
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => m.type() === "error" && !/WebSocket|realtime|websocket|Failed to load resource|net::ERR/i.test(m.text()) && errors.push(m.text().slice(0, 300)));
let failures = 0;
const check = (ok, msg) => {
  console.log(`${ok ? "✓" : "✗"} ${msg}`);
  if (!ok) failures++;
};
const store = (name) =>
  page.evaluate(async (name) => {
    const r = indexedDB.open("paper-sunshine");
    return await new Promise((res) => (r.onsuccess = () => {
      const q = r.result.transaction(name).objectStore(name).getAll();
      q.onsuccess = () => res(q.result);
    }));
  }, name);

const now = Date.now();
const person = (family, given) => ({ display: `${given} ${family}`, family, given });
const entry = (id, i, patch) => ({ tbl: "papers", id, paper_id: id, deleted: false, updated_at: now - i * 1000, data: { id, authors: [], addedAt: now - i * 1000, updatedAt: now - i * 1000, rating: 0, note: "", tags: [], folderId: "list-folder", hasFile: false, metaDone: false, ...patch } });
const rows = process.env.ROWS
  ? JSON.parse(readFileSync(process.env.ROWS, "utf8"))
  : [
      { tbl: "folders", id: "list-folder", paper_id: null, deleted: false, updated_at: now, data: { id: "list-folder", name: "碩士論文文獻", createdAt: now, updatedAt: now } },
      entry("list-1", 0, { title: "Proactive Postsales Service: When and why does it Pay Off?", authors: [person("Challagalla", "Goutam N."), person("Venkatesh", "Rajagopalan"), person("Kohli", "Ajay K.")], year: 2009, journal: "Journal of Marketing", volume: "73", issue: "2", firstPage: "70", lastPage: "87", doi: "10.1509/jmkg.73.2.70", tags: ["01 三足"], note: "三足：主動行為｜重點：主動售後服務的三面向（p. 71）", pdfUrl: "https://drive.google.com/file/d/list-file-0001/view" }),
      entry("list-2", 1, { title: "Recovery, work engagement, and proactive behavior: A new look at the interface between nonwork and work", authors: [person("Sonnentag", "Sabine")], year: 2003, journal: "Journal of Applied Psychology", doi: "10.1037/0021-9010.88.3.518", tags: ["03 主動行為"], note: "延伸參考", pdfUrl: "https://drive.google.com/file/d/list-file-0002/view" }),
      entry("list-3", 2, { title: "Cultivating Service Brand Equity", authors: [person("Berry", "Leonard L.")], year: 2000, journal: "Journal of the Academy of Marketing Science", doi: "10.1177/0092070300281012", tags: ["01 三足"], pdfUrl: "https://drive.google.com/file/d/moved-or-private-file/view" }),
      entry("list-4", 3, { title: "Brand Community", authors: [person("Muñiz", "Albert M."), person("O’Guinn", "Thomas C.")], year: 2001, journal: "Journal of Consumer Research", doi: "10.1086/319618", tags: ["待補"], note: "品牌社群的源頭", metaDone: true }),
    ];
const entries = rows.filter((r) => r.tbl === "papers");
const linked = entries.filter((r) => r.data.pdfUrl);

// sign up on an empty device
await page.goto(`${BASE}/`);
await page.waitForSelector("text=文獻庫");
await page.getByRole("button", { name: "設定" }).first().click();
await page.click("text=跨裝置同步");
await page.fill("input[type=email]", "list@test.dev");
await page.fill('input[placeholder^="密碼"]', "secret123");
await page.click('button:has-text("建立帳號")');
await page.waitForSelector("text=登出", { timeout: 20000 });
await page.keyboard.press("Escape");

// the rows arrive in the cloud from outside (not from this device)
const token = await page.evaluate(() => JSON.parse(localStorage.getItem("ps-auth")).access_token);
const pushed = await fetch(`${SB}/rest/v1/rpc/ps_push`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ rows }) });
check(pushed.ok, `rows written to the cloud (${rows.length})`);

await page.reload();
await page.waitForSelector("tbody tr", { timeout: 30000 });
await page.waitForFunction((n) => document.querySelectorAll("tbody tr").length >= Math.min(n, 20), entries.length, { timeout: 30000 });
await page.screenshot({ path: `${SHOTS}/reading-list-1.png`, fullPage: true });
const folders = (await store("folders")).filter((f) => !f.deleted);
check(folders.length === 1 && (await page.getByText(folders[0].name).count()) >= 1, `the folder arrives (${folders[0]?.name})`);
check((await store("papers")).filter((p) => !p.deleted).length === entries.length, `all ${entries.length} entries arrive`);

// each linked entry fetches its PDF (or says why not)
const settled = async () => {
  const ps = await store("papers");
  const text = await page.evaluate(() => document.body.innerText);
  const busy = /從雲端連結下載中|排隊下載/.test(text);
  return { ps, busy, got: ps.filter((p) => !p.deleted && p.hasFile).length, failed: (text.match(/下載失敗/g) ?? []).length };
};
let s = await settled();
for (let i = 0; i < 240 && (s.busy || s.got + s.failed < linked.length); i++) {
  await page.waitForTimeout(1000);
  s = await settled();
}
console.log(`  linked ${linked.length}: downloaded ${s.got}, failed ${s.failed}`);
const want = process.env.EXPECT_FILES ? Number(process.env.EXPECT_FILES) : 2;
check(s.got === want && s.got + s.failed === linked.length, `linked PDFs: ${s.got} downloaded, ${s.failed} reported as failed`);
const withFile = s.ps.filter((p) => !p.deleted && p.hasFile);
check(withFile.every((p) => p.folderId === folders[0].id && p.tags.length && p.triage === true && p.pageCount > 0), "downloaded papers keep folder and tags, and wait for their summary first (triage)");
check(withFile.every((p) => entries.some((e) => e.id === p.id && e.data.doi === p.doi)), "each PDF is attached to its own entry (same id and DOI)");
check(s.ps.filter((p) => !p.deleted).length === entries.length, "no extra rows were created");
await page.waitForTimeout(1500);
await page.screenshot({ path: `${SHOTS}/reading-list-2.png`, fullPage: true });

// the files go up to the cloud under the entry ids, for the other devices
let pdfs = [];
for (let i = 0; i < 120; i++) {
  const cloud = await (await fetch(`${SB}/__debug`)).json();
  pdfs = cloud.files.filter((f) => f.endsWith("paper.pdf"));
  if (withFile.every((p) => pdfs.some((f) => f.includes(`/${p.id}/`)))) break;
  await page.waitForTimeout(1000);
}
check(withFile.every((p) => pdfs.some((f) => f.includes(`/${p.id}/`))), `PDFs uploaded for the other devices (${pdfs.length})`);

// opening one shows the paper
await page.locator("tbody tr", { hasText: withFile[0].title.slice(0, 20) }).first().locator("td").first().click();
await page.waitForURL(/\/read/);
await page.waitForSelector("[data-pane] canvas", { timeout: 60000 });
check((await page.locator("[data-row]").count()) > 0, "a downloaded paper opens in the reader");

check(!errors.length, `no page errors${errors.length ? `: ${errors.slice(0, 3).join(" | ")}` : ""}`);
await browser.close();
console.log(failures ? `\n${failures} check(s) failed` : "\nreading-list: all checks passed");
process.exit(failures ? 1 : 0);
