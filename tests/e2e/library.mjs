// Library upkeep and list layout:
//  - the same PDF twice is not imported twice
//  - duplicates (same file) merge and keep their highlights
//  - an entry without a PDF folds into the paper that already has the file
//  - an entry with a cloud link (pdfUrl) downloads its PDF by itself
//  - a title that belongs to another paper (old wrong match) is corrected
//  - the list shows two-line titles and authors at 600, 780 and 1440 px
// Needs the fake drive (LINKED is any second PDF):
//   node tests/e2e/fake-drive.mjs new-file-0001=$LINKED same-file-0001=$PDF &
//   FETCH_PDF_DRIVE_BASE=http://localhost:54330 MOCK_STYLE=zh npx next start -p 3100 &
//   PDF=tests/fixtures/two-column.pdf LINKED=tests/fixtures/pps.pdf node tests/e2e/library.mjs
import { chromium } from "playwright";

const BASE = process.env.BASE ?? "http://localhost:3100";
const SHOTS = process.env.SHOTS ?? "/tmp";
const PDF = process.env.PDF ?? "tests/fixtures/two-column.pdf";
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => m.type() === "error" && !/Failed to load resource|net::ERR/.test(m.text()) && errors.push(m.text()));
let failures = 0;
const check = (ok, msg) => {
  console.log(`${ok ? "✓" : "✗"} ${msg}`);
  if (!ok) failures++;
};
const idb = (fn, arg) =>
  page.evaluate(
    ([src, arg]) =>
      new Promise((res, rej) => {
        const open = indexedDB.open("paper-sunshine");
        open.onsuccess = () => {
          const tx = open.result.transaction(["papers", "highlights", "folders", "files"], "readwrite");
          let out;
          // eslint-disable-next-line no-new-func
          new Function("tx", "arg", "done", src)(tx, arg, (v) => (out = v));
          tx.oncomplete = () => res(out);
          tx.onerror = () => rej(tx.error);
        };
        open.onerror = () => rej(open.error);
      }),
    [fn, arg],
  );
const papers = () => idb(`tx.objectStore("papers").getAll().onsuccess = (e) => done(e.target.result)`);
const rows = () => page.locator("tbody tr").count();

await page.goto(`${BASE}/`);
await page.waitForSelector("text=文獻庫");
await page.setInputFiles("input[type=file][multiple]", PDF);
await page.waitForSelector("tbody tr", { timeout: 30000 });
await page.waitForTimeout(1500);

// 1) same file again
await page.setInputFiles("input[type=file][multiple]", PDF);
await page.waitForSelector("text=這篇已在文獻庫", { timeout: 15000 });
check((await rows()) === 1, "same PDF twice: still one row, with a notice");
const original = (await papers())[0];
const printed = original.title;
check(/Recovery, Work Engagement/.test(printed), `title is the one printed in the PDF (${printed})`);

// 2) seed the messy states an older version could leave behind
const now = Date.now();
await idb(
  `const P = tx.objectStore("papers"); const H = tx.objectStore("highlights"); const F = tx.objectStore("folders");
   F.put({ id: "f1", name: "碩士論文文獻", createdAt: arg.now, updatedAt: arg.now });
   // a second row for the same file (as two devices would create), each with highlights
   P.put({ ...arg.p, id: "dup-1", addedAt: arg.now + 1, updatedAt: arg.now });
   const h = (id, paperId) => H.put({ id, paperId, side: "src", ranges: [{ sid: "0.3", start: 0, end: 12 }], color: "yellow", style: "highlight", note: "", text: "x", page: 0, createdAt: arg.now, updatedAt: arg.now });
   h("h-a", arg.p.id); h("h-b", "dup-1"); h("h-c", "dup-1");
   // reading-list entry whose linked PDF is a new file
   P.put({ id: "link-new", title: "Proactive Postsales Service: When and Why Does It Pay Off?", authors: [{ family: "Challagalla", given: "Goutam", display: "Goutam Challagalla" }, { family: "Venkatesh", given: "R.", display: "R. Venkatesh" }, { family: "Kohli", given: "Ajay K.", display: "Ajay K. Kohli" }], year: 2009, journal: "Journal of Marketing", volume: "73", issue: "2", firstPage: "70", lastPage: "87", doi: "10.1509/jmkg.73.2.70", pdfUrl: "https://drive.google.com/file/d/new-file-0001/view?usp=sharing", addedAt: arg.now + 2, updatedAt: arg.now, rating: 0, note: "三足：主動行為", tags: ["01 三足"], folderId: "f1", hasFile: false, metaDone: true });
   // reading-list entry whose link cannot be read (private)
   P.put({ id: "link-bad", title: "Cultivating Service Brand Equity", authors: [{ family: "Berry", given: "Leonard L.", display: "Leonard L. Berry" }], year: 2000, journal: "Journal of the Academy of Marketing Science", doi: "10.1177/0092070300281012", pdfUrl: "https://drive.google.com/file/d/private-file-id/view", addedAt: arg.now + 3, updatedAt: arg.now, rating: 0, note: "", tags: [], folderId: "f1", hasFile: false, metaDone: true });`,
  { p: original, now },
);
await page.reload();
await page.waitForSelector("tbody tr");

// 3) duplicates banner → merge
await page.waitForSelector("[data-dup-banner]", { timeout: 8000 });
await page.screenshot({ path: `${SHOTS}/library-dups-1440.png` });
await page.locator("[data-dup-banner] button").click();
await page.waitForSelector("text=/已合併 1 篇/", { timeout: 10000 });
let all = await papers();
const keptId = all.find((p) => /Recovery/.test(p.title) && !p.deleted).id;
const goneId = keptId === "dup-1" ? original.id : "dup-1";
const state = await idb(
  `const out = {}; tx.objectStore("highlights").getAll().onsuccess = (e) => { out.hl = e.target.result.filter((h) => !h.deleted).map((h) => h.paperId); tx.objectStore("files").getAllKeys().onsuccess = (k) => { out.files = k.target.result; done(out); }; };`,
);
check(keptId === "dup-1" && all.find((p) => p.id === goneId)?.deleted === true, "duplicates merge into the copy with more highlights");
check(state.hl.length === 3 && state.hl.every((id) => id === keptId), `all highlights end up on the kept paper (${state.hl.join(",")})`);
check(state.files.includes(keptId) && !state.files.includes(goneId), "the PDF stays on this device under the kept paper");

// 4) linked PDFs download by themselves
const waitPaper = async (id, test, what) => {
  for (let i = 0; i < 180; i++) {
    const p = (await papers()).find((x) => x.id === id);
    if (p && test(p)) return;
    await page.waitForTimeout(500);
  }
  throw new Error(`timed out waiting for ${what}`);
};
await waitPaper("link-new", (p) => p.hasFile === true, "the linked PDF to download");
await page.waitForSelector("text=下載失敗，點此重試", { timeout: 30000 });
all = await papers();
const fetched = all.find((p) => p.id === "link-new");
check(fetched?.hasFile === true && fetched.folderId === "f1" && fetched.tags.includes("01 三足") && fetched.doi === "10.1509/jmkg.73.2.70" && fetched.triage === true, `linked entry downloaded its PDF and kept its folder, tag and DOI (hasFile ${fetched?.hasFile}, pages ${fetched?.pageCount})`);
check(/Proactive Postsales/.test(fetched?.title ?? ""), "linked entry keeps the checked title");
const bad = all.find((p) => p.id === "link-bad");
check(bad && !bad.hasFile && (await page.getByText("下載失敗，點此重試").count()) === 1, "a link that is not public says so and can be retried");
await page.screenshot({ path: `${SHOTS}/library-linked-1440.png` });

// 5) entry without PDF for a paper already here + an entry whose own PDF is already here under a wrong title
await idb(
  `const P = tx.objectStore("papers");
   P.get(arg.id).onsuccess = (e) => {
     const p = e.target.result;
     // an old lookup matched another paper that starts on the same page
     P.put({ ...p, title: "Managing Dynamics in a Customer Portfolio", authors: [{ family: "Homburg", given: "Christian", display: "Christian Homburg" }], year: 2009, journal: "Journal of Marketing", doi: "10.1509/jmkg.73.5.70", openalexId: "W-wrong", metaDone: true, metaV: 2, updatedAt: arg.now });
   };
   P.put({ id: "link-same", title: "Recovery, Work Engagement, and Proactive Behavior: A New Look at the Interface Between Nonwork and Work", authors: [{ family: "Sonnentag", given: "Sabine", display: "Sabine Sonnentag" }], year: 2003, journal: "Journal of Applied Psychology", volume: "88", issue: "3", firstPage: "518", lastPage: "528", doi: "10.1037/0021-9010.88.3.518", pdfUrl: "https://drive.google.com/uc?export=download&id=same-file-0001", addedAt: arg.now + 9, updatedAt: arg.now, rating: 0, note: "延伸參考", tags: ["03 主動行為"], folderId: "f1", hasFile: false, metaDone: false });`,
  { id: keptId, now: Date.now() },
);
// forget that the wrong-title check already ran in this tab
await page.reload();
await page.waitForSelector("tbody tr");
await waitPaper("link-same", (p) => p.deleted === true, "the entry to fold into its paper");
all = await papers();
const fixed = all.find((p) => p.id === keptId);
check(/Recovery, Work Engagement/.test(fixed.title) && fixed.doi === "10.1037/0021-9010.88.3.518" && fixed.authors[0]?.family === "Sonnentag" && fixed.folderId === "f1" && fixed.tags.includes("03 主動行為") && fixed.note === "延伸參考", `a paper under a wrong title is corrected from its reading-list entry (${fixed.title.slice(0, 40)}… / ${fixed.doi} / ${fixed.authors[0]?.family})`);
check(fixed.openalexId !== "W-wrong", "the wrong match is dropped");
check(all.filter((p) => !p.deleted).length === 3, `library ends with 3 papers, no duplicates (${all.filter((p) => !p.deleted).length})`);

// 6) list layout at three widths
await page.reload();
await page.waitForSelector("tbody tr");
await page.waitForTimeout(800);
for (const w of [1440, 780, 600]) {
  await page.setViewportSize({ width: w, height: 900 });
  await page.waitForTimeout(400);
  // the list view is the default on wide screens; ask for it explicitly below that
  if ((await page.locator("tbody tr").count()) === 0) await page.locator('button[title="清單"]').click();
  await page.waitForSelector("tbody tr");
  const m = await page.evaluate(() => {
    const table = document.querySelector("table").getBoundingClientRect();
    const cell = document.querySelector("tbody tr td").getBoundingClientRect();
    const title = document.querySelector("tbody [data-title]");
    const lh = parseFloat(getComputedStyle(title).lineHeight);
    return {
      overflow: document.documentElement.scrollWidth - innerWidth,
      main: document.querySelector("main").scrollWidth - document.querySelector("main").clientWidth,
      share: cell.width / table.width,
      titleLines: Math.round(title.getBoundingClientRect().height / lh),
      authors: [...document.querySelectorAll("tbody [data-authors]")].map((a) => a.textContent.trim()).filter(Boolean),
      authorsVisible: [...document.querySelectorAll("tbody [data-authors]")].filter((a) => a.textContent.trim()).every((a) => a.getBoundingClientRect().width > 60),
    };
  });
  check(m.overflow <= 0 && m.main <= 1, `${w}px: no sideways scrolling (${m.overflow}/${m.main})`);
  check(m.share >= (w >= 1200 ? 0.38 : 0.55), `${w}px: the title column gets ${Math.round(m.share * 100)}% of the table`);
  check(m.titleLines <= 2 && m.authors.length >= 2 && m.authorsVisible, `${w}px: titles up to 2 lines, authors shown (${m.authors[0]})`);
  await page.screenshot({ path: `${SHOTS}/library-list-${w}.png` });
}

check(!errors.length, `no page errors${errors.length ? `: ${errors.slice(0, 3).join(" | ")}` : ""}`);
await browser.close();
console.log(failures ? `\n${failures} check(s) failed` : "\nlibrary: all checks passed");
process.exit(failures ? 1 : 0);
