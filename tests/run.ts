// Engine tests: `npm test`. Runs pdf.js in Node against a generated fixture and
// any PDFs placed in tests/fixtures/.
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { extractDocModel, type PdfDoc } from "../src/engine/extract";
import { splitSentences } from "../src/engine/sentences";
import { rectsForRange } from "../src/engine/geometry";
import { lineOf } from "../src/engine/lines";
import { buildOutline } from "../src/engine/outline";
import { makeFixture } from "./make-fixture";
import { cleanTranslation, isUntranslatedEcho, looksLikeReference, stripEcho } from "../src/lib/cleanTranslation";
import { layoutBoxes, overlappingBoxes } from "../src/engine/boxes";
import type { DocModel } from "../src/engine/types";
import { bestMatch, dice, fileLikeTitle, pickByTitle } from "../src/lib/titleMatch";
import { duplicateGroups, foldMeta } from "../src/lib/dupGroups";
import { detectedTitle, titleMismatch } from "../src/lib/paperTitle";
import { directUrl } from "../src/lib/server/pdfLink";
import type { Paper } from "../src/lib/db";
import { type FontInfo, stripText } from "../src/export/content";
import { exportPdf } from "../src/export/pdf";
import { createSubsetter } from "../src/export/subset";
import { atomize, breakLines, fitText } from "../src/export/textLayout";
import { findLeftovers } from "../src/export/verify";

let failures = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) console.log(`  ✓ ${name}`);
  else {
    failures++;
    console.log(`  ✗ ${name}`, detail ?? "");
  }
}

async function load(path: string): Promise<DocModel> {
  const data = new Uint8Array(readFileSync(path));
  const pdf = await getDocument({ data, disableFontFace: true, useSystemFonts: false, verbosity: 0 }).promise;
  return extractDocModel(pdf as unknown as PdfDoc);
}

function sentencesTest() {
  console.log("splitSentences");
  const t =
    'Schaufeli et al. (2002) defined it (Maslach et al., 2001, p. 417). Second, it is related (c.f. Edwards & Rothbard, 2000). Figure 1 presents S. Sonnentag\'s model, e.g. the paths. "Quoted." Next one? Yes! 恢復很重要。下一句。';
  const r = splitSentences(t).map(([a, b]) => t.slice(a, b));
  check("keeps et al./p./c.f./e.g./initials inside sentences", r[0].startsWith("Schaufeli et al. (2002)") && r[0].endsWith("p. 417)."), r);
  check("splits normal boundaries", r[1] === "Second, it is related (c.f. Edwards & Rothbard, 2000).", r);
  check("handles quotes, ? and !", r.includes('"Quoted."') && r.includes("Next one?") && r.includes("Yes!"), r);
  check("splits CJK", r.includes("恢復很重要。") && r.includes("下一句。"), r);
  const f = "They build long-term relationships with their customers.1 Yet if the business press is right, it works. See section 3.1 The end.";
  const rf = splitSentences(f).map(([a, b]) => f.slice(a, b));
  check("splits after a footnote marker", rf[0] === "They build long-term relationships with their customers.1" && rf[1].startsWith("Yet if"), rf);
  check("does not split section numbers", rf.some((s) => s.startsWith("See section 3.1 The end")), rf);
  const o = "Firms build relationships with their customers) Yet if the press (Smith 2001) Some say is right, it works.";
  const ro = splitSentences(o).map(([a, b]) => o.slice(a, b));
  check("OCR ')' for '.1' ends a sentence, matched parentheses do not", ro.length === 2 && ro[0].endsWith("customers)") && ro[1].includes("(Smith 2001) Some say"), ro);
}

function cleanTest() {
  console.log("cleanTranslation");
  check(
    "reference entries are recognised (they stay in the original language)",
    looksLikeReference("Aaker, David A. (1996), Building Strong Brands. New York: The Free Press.") &&
      looksLikeReference("Crant, J. M. (2000). Proactive behavior in organizations. Journal of Management, 26(3), 435–462.") &&
      looksLikeReference("Van der Beek, A. J., & Frings-Dresen, M. H. W. (1999). Work and rest. Ergonomics, 42, 573.") &&
      !looksLikeReference("In addition, we draw on the study interviews with managers (see Table 4).") &&
      !looksLikeReference("Recovery, work engagement, and proactive behavior were assessed daily."),
  );
  const zh = "繁體中文（台灣）";
  const src = "In addition, we draw on the study interviews with managers to develop guidelines for averting the problems identified and note examples of effective implementation (see Table 4).";
  const echo = `${src} 此外，我們藉由本研究對經理人的訪談，發展出用以避免所識別問題的指導原則（參見 Table 4）。`;
  check("strips an echoed English sentence", cleanTranslation(src, echo, zh) === "此外，我們藉由本研究對經理人的訪談，發展出用以避免所識別問題的指導原則（參見 Table 4）。", cleanTranslation(src, echo, zh));
  const near = src.replace("study interviews", "interviews").replace("(see Table 4).", "(Table 4)") + " 此外，我們藉由訪談發展指導原則。";
  check("strips a slightly different echo", cleanTranslation(src, near, zh) === "此外，我們藉由訪談發展指導原則。", cleanTranslation(src, near, zh));
  check("keeps the English（中文） glossary format", cleanTranslation("Motive uncertainty", "Motive uncertainty（動機不確定性）", zh) === "Motive uncertainty（動機不確定性）");
  check("strips an echoed label", cleanTranslation("Motive uncertainty", "Motive uncertainty 動機不確定性", zh) === "動機不確定性");
  check("takes the translated field of id/EN/ZH output", cleanTranslation("Health care", "Health care\t醫療保健", zh) === "醫療保健");
  check("dedupes a repeated caption", cleanTranslation("TABLE 4", "TABLE 4 TABLE 4", zh) === "TABLE 4");
  check("leaves a normal translation alone", cleanTranslation(src, "此外，我們也藉由訪談。", zh) === "此外，我們也藉由訪談。");
  check("leaves a translation that starts with a name alone", cleanTranslation("Bhattacharya and Sen (2003) argue that identification matters.", "Bhattacharya 與 Sen（2003）主張認同很重要。", zh).startsWith("Bhattacharya"));
  const cut = stripEcho("Motive uncertainty", "Motive uncertainty 動機不確定性");
  check("reports how much was cut", cut.cut === "Motive uncertainty ".length && cut.t === "動機不確定性", cut);
  check("flags an untranslated echo", isUntranslatedEcho(src, src, zh) && !isUntranslatedEcho("H1", "H1", zh) && !isUntranslatedEcho(src, "此外", zh));
}

async function fixtureTest() {
  console.log("two-column fixture");
  const path = "tests/fixtures/two-column.pdf";
  await makeFixture(path);
  const m = await load(path);
  const all = m.order.map((id) => m.sentences[id]);
  const texts = all.map((s) => s.text);
  check("has 3+ pages", m.pages.length >= 3, m.pages.length);
  await exportTest(path, "two-column.pdf", m);
  check("finds DOI from metadata", m.info.doi === "10.1037/0021-9010.88.3.518", m.info.doi);
  check("guesses title", (m.info.title ?? "").startsWith("Recovery, Work Engagement"), m.info.title);
  check("detects page offset 518", m.info.pageOffset === 518, m.info.pageNumbers);
  const footer = texts.some((t) => t.includes("This content downloaded"));
  check("drops JSTOR boilerplate", !footer);
  check("drops running header", !texts.some((t) => t.startsWith("RECOVERY AND WORK ENGAGEMENT")));
  check("de-hyphenates increas-/ing", texts.some((t) => t.includes("There is increasing empirical evidence")), texts.find((t) => t.includes("increas")));
  const h1 = all.find((s) => s.text === "Effects of Recovery");
  const h2 = all.find((s) => s.text === "Work Engagement");
  check("centred heading is its own unit", h1?.kind === "heading", h1);
  check("italic subheading is its own unit", h2?.kind === "heading", h2);
  const cap = all.find((s) => s.text.startsWith("Figure 1."));
  check("caption detected", cap?.kind === "caption", cap);
  const label = all.find((s) => s.text === "Day-Level Work Engagement");
  check("figure labels kept as units", !!label && label.kind !== "para", label);
  const spec = all.find((s) => s.text.startsWith("Specifically, the study investigates"));
  check("c.f. does not split", !!spec && spec.text.endsWith("(c.f. Edwards & Rothbard, 2000)."), spec?.text);
  const multiPage = all.filter((s) => new Set(s.pieces.map((p) => p.p)).size > 1);
  const multiCol = all.filter((s) => {
    const xs = s.pieces.map((p) => p.r[0]);
    return Math.max(...xs) - Math.min(...xs) > 250 && new Set(s.pieces.map((p) => p.p)).size === 1;
  });
  check("some sentence continues across pages", multiPage.length > 0);
  check("some sentence continues across columns", multiCol.length > 0);
  const abs = all.find((s) => s.text.startsWith("A total of 147 employees"));
  check("abstract sentence intact", !!abs && abs.text.endsWith("5 consecutive work days."), abs?.text);
  // offsets are consistent with pieces
  let bad = 0;
  for (const s of all) for (const pc of s.pieces) if (pc.s < 0 || pc.e > s.text.length || pc.s >= pc.e) bad++;
  check("piece offsets valid", bad === 0, bad);
  // geometry: a sub-range yields rects inside the sentence box
  const r = abs ? rectsForRange(abs, 0, 11, abs.p) : [];
  check("rectsForRange returns a rect", r.length === 1 && r[0][2] > r[0][0], r);
  // every block's sids point to sentences on that page
  let orphan = 0;
  for (const pg of m.pages) for (const b of pg.blocks) for (const sid of b.sids) if (m.sentences[sid]?.b !== b.id) orphan++;
  check("block.sids consistent", orphan === 0, orphan);
  // table page: every cell is its own unit, read row by row after the caption
  const idx = (pre: string) => m.order.findIndex((id) => m.sentences[id].text.startsWith(pre));
  check("table: header cell is its own unit", texts.includes("Insights from the Literature"), texts.filter((t) => t.includes("Insights")));
  check("table: title not merged with headers", texts.includes("Implementation Issues and Related Guidelines"));
  check("table: spanning subheader is its own unit", texts.includes("Implementation Issues: In Both B2B and B2C Contexts"));
  check("table: cell text starts its own sentence", idx("Customers may attribute a supplier") >= 0, texts.find((t) => t.includes("Customers may attribute")));
  check("table: bullet item is its own sentence", idx("•When American Express calls") >= 0, texts.find((t) => t.includes("American Express")));
  check("table: row label spans two lines", texts.includes("Contact frequency and timing"), texts.filter((t) => t.includes("Contact frequency")));
  check("table: cells follow the caption", idx("TABLE 1") >= 0 && idx("Motive uncertainty") > idx("TABLE 1") && idx("Contact frequency") > idx("Customers may attribute"));
  const size = JSON.stringify(m).length;
  const firstSid = m.order[0];
  check("sentence ids are page.n", /^\d+\.\d+$/.test(firstSid), firstSid);
  boxesTest("two-column fixture", m);
  console.log(`  model: ${all.length} sentences, ${(size / 1024).toFixed(0)} KB`);
}

// Regression checks for real papers (local only; PDFs are gitignored).
const REAL: Record<string, (m: DocModel) => void> = {
  "pps.pdf": (m) => {
    check("pps: printed page offset 70", m.info.pageOffset === 70, m.info.pageOffset);
    const all = m.order.map((id) => m.sentences[id].text);
    check("pps: footnote not merged into body sentence", all.some((t) => t.startsWith("Thus, a key question of interest to managers")));
    check("pps: author bio is its own sentence", all.some((t) => t.startsWith("Goutam Challagalla is Brady Family Professor")));
    // Checked by hand against the printed page 70.
    const at = (prefix: string) => {
      const id = m.order.find((i) => m.sentences[i].text.startsWith(prefix));
      const p = id ? lineOf(m, id) : null;
      return p ? `${p.col}${p.line}` : "none";
    };
    check("pps: 'Thus, a key question' is left column line 22", at("Thus, a key question of interest") === "L22", at("Thus, a key question of interest"));
    check("pps: 'We argue that the locus' is right column line 3", at("We argue that the locus") === "R3", at("We argue that the locus"));
    check("pps: 'For example, suppliers such as IBM' is left column line 8", at("For example, suppliers such as IBM") === "L8", at("For example, suppliers such as IBM"));
    const toc = buildOutline(m).map((o) => m.sentences[o.sid].text);
    check("pps outline: real sections", ["Research Approach", "PPS Versus RPS", "Literature Review", "Implementing PPS", "Conclusion"].every((h) => toc.includes(h)), toc);
    check("pps outline: no table rows or keywords", !toc.some((t) => /^(Job title|Function|Characteristic|Mid-Atlantic|Keywords|Supplier Level|B2B|Defining)/.test(t)), toc);
    check("pps Table 4: cell not merged with the headers", all.some((t) => t.startsWith("Customers may attribute a supplier’s initiation")), all.find((t) => t.includes("Customers may attribute")));
    check("pps Table 4: bullets are separate items", all.some((t) => t.startsWith("•When American Express")) && all.some((t) => t === "Have customer service or research and development rather than sales function contact customers"));
    check("pps Table 1: one sentence per data row", all.includes("Health care") && all.includes("Nonprofit"), all.filter((t) => t.includes("Health care")));
  },
  "cc.pdf": (m) => {
    check("cc: printed page offset 75 (JSTOR cover page)", m.info.pageOffset === 75, m.info.pageOffset);
    const all = m.order.map((id) => m.sentences[id].text);
    check("cc: running headers skipped", !all.some((t) => /Journal of Marketing, April 2003/.test(t) && t.length < 60));
    check("cc: JSTOR boilerplate skipped", !all.some((t) => /collaborating with JSTOR|Accessibility support/.test(t)));
  },
  "sonnentag.pdf": (m) => {
    check("sonnentag: printed page offset 518", m.info.pageOffset === 518, m.info.pageOffset);
    const toc = buildOutline(m).map((o) => m.sentences[o.sid].text);
    check("sonnentag outline: starts at the first section, no author block", toc[0] === "Recovery Concept" && !toc.some((t) => /Sonnentag|Braunschweig/.test(t)), toc.slice(0, 3));
    check("sonnentag outline: has Discussion and References", toc.includes("Discussion") && toc.includes("References"), toc);
  },
};

/** Line numbers never go backwards inside one column of one page, and two-column pages report both columns. */
function linesTest(name: string, m: DocModel) {
  let back = 0;
  const cols = new Set<string>();
  let prev: { b: string; page: number; col: string | null; line: number } | null = null;
  for (const id of m.order) {
    const s = m.sentences[id];
    if (s.kind !== "para") continue;
    const pos = lineOf(m, id);
    if (!pos) continue;
    cols.add(String(pos.col));
    // Within one paragraph block on one page, sentence starts only move down the column
    // (a sentence starting at the bottom of the previous column or page belongs to the next block).
    if (prev && prev.b === s.b && prev.page === pos.page && prev.col === pos.col && pos.line < prev.line) back++;
    prev = { b: s.b, page: pos.page, col: pos.col, line: pos.line };
  }
  check(`${name}: line numbers increase within each paragraph`, back === 0, back);
  check(`${name}: left and right columns detected`, cols.has("L") && cols.has("R"), [...cols]);
}

/** Translated boxes never overlap on any page (an overlapping box hides its neighbour's text). */
function boxesTest(name: string, m: DocModel) {
  let bad = 0;
  let raw = 0;
  const where: string[] = [];
  for (const pg of m.pages) {
    const blocks = pg.blocks.filter((b) => b.kind !== "skip");
    const boxes = layoutBoxes(blocks, undefined, pg.w, pg.h);
    const left = overlappingBoxes(boxes);
    raw += overlappingBoxes(new Map(blocks.map((b) => [b.id, b.r]))).length;
    if (left.length) {
      bad += left.length;
      where.push(`p${pg.i + 1}: ${left.slice(0, 2).map((x) => x.join("×")).join(", ")}`);
    }
  }
  check(`${name}: translated boxes never overlap on any page (${raw} raw overlaps resolved)`, bad === 0, where.slice(0, 4));
}

async function extraFixtures() {
  const dir = "tests/fixtures";
  if (!existsSync(dir)) return;
  for (const f of readdirSync(dir)) {
    if (!f.endsWith(".pdf") || f === "two-column.pdf") continue;
    const t0 = Date.now();
    const m = await load(`${dir}/${f}`);
    const cjkSpace = m.order.filter((id) => m.sentences[id].kind === "para" && /[\u4e00-\u9fff] [\u4e00-\u9fff]/.test(m.sentences[id].text)).length;
    check(`${f}: no spaces between CJK characters`, cjkSpace === 0, cjkSpace);
    REAL[f]?.(m);
    boxesTest(f, m);
    titleTest(f, m);
    if (f !== "zh-note.pdf") linesTest(f, m);
    // born-digital papers: the original text must really leave the page (scans are checked in the browser, where the bitmap is)
    if (f === "pps.pdf" || f === "sonnentag.pdf") await exportTest(`${dir}/${f}`, f, m);
    const kinds: Record<string, number> = {};
    for (const id of m.order) kinds[m.sentences[id].kind] = (kinds[m.sentences[id].kind] ?? 0) + 1;
    console.log(`  ${f}: ${m.pages.length} pages, ${m.order.length} sentences ${JSON.stringify(kinds)} in ${Date.now() - t0} ms`);
    if (process.env.DUMP) for (const id of m.order.slice(0, Number(process.env.DUMP))) console.log(`    [${id}|${m.sentences[id].kind}] ${m.sentences[id].text.slice(0, 110)}`);
  }
}

/** Titles, wrong bibliographic matches, duplicates, cloud links. */
function libraryTest() {
  console.log("library");
  const pps = "Proactive Postsales Service: When and Why Does It Pay Off?";
  check("same title with different punctuation and case matches", dice(pps, "PROACTIVE POSTSALES SERVICE - when and why does it pay off") > 0.9);
  check("a title with its subtitle matches the short form", bestMatch("Recovery, Work Engagement, and Proactive Behavior", ["Recovery, work engagement, and proactive behavior: A new look at the interface between nonwork and work"]) >= 0.9);
  // Journal of Marketing 2009, volume 73: two papers start on page 70 (issues 2 and 5).
  const samePage = [{ t: "Managing Dynamics in a Customer Portfolio" }, { t: pps }];
  check("two papers on the same first page: the one whose title is printed wins", pickByTitle(samePage, (x) => x.t, [pps])?.t === pps);
  check("same first page and no title resembles: no match", pickByTitle([samePage[0]], (x) => x.t, [pps]) === null);
  check("several candidates and nothing to compare: no match", pickByTitle(samePage, (x) => x.t, []) === null);
  check("a lone candidate without a printed title is accepted", pickByTitle([samePage[1]], (x) => x.t, [])?.t === pps);
  for (const [t, f, want] of [
    ["a9330642-Sci-Hub._Proactive_Postsales", "a9330642-Sci-Hub._Proactive_Postsales.pdf", true],
    ["Microsoft Word - draft3.docx", undefined, true],
    ["10.1509/jmkg.73.2.70", undefined, true],
    ["paper.pdf", undefined, true],
    [pps, "whatever.pdf", false],
    ["Brand Community", "x.pdf", false],
  ] as const) check(`file-like title: ${t.slice(0, 30)} → ${want}`, fileLikeTitle(t, f) === want);

  const base: Paper = { id: "", title: "", authors: [], addedAt: 1, updatedAt: 1, rating: 0, note: "", tags: [], hasFile: true };
  const P = (id: string, patch: Partial<Paper>): Paper => ({ ...base, id, ...patch });
  const groups = duplicateGroups([
    P("a", { title: pps, hash: "h1" }),
    P("b", { title: "Managing Dynamics in a Customer Portfolio", hash: "h1" }), // same file, wrong title
    P("c", { title: "Brand Community", year: 2001, doi: "10.1086/319618" }),
    P("d", { title: "Brand community", year: 2001, hasFile: false }), // entry waiting for its PDF
    P("e", { title: "Building Brand Community", year: 2002 }),
    P("f", { title: "Brand Community" }), // short title without a year: not enough to call it the same
    P("g", { title: "Something else entirely about markets", doi: "https://doi.org/10.1086/319618" }), // same DOI written as a link
    P("x", { title: pps, hash: "h1", deleted: true }),
  ]).map((g) => g.map((p) => p.id).sort().join(""));
  check("duplicates: same file, same DOI, same title and year", groups.sort().join(" ") === "ab cdg", groups);
  const kept = P("k", { title: "Managing Dynamics in a Customer Portfolio", doi: "10.1509/jmkg.73.5.70", openalexId: "W1", metaDone: true, tags: ["a"] });
  const entry = P("n", { title: pps, doi: "10.1509/jmkg.73.2.70", authors: [{ family: "Challagalla", display: "G. Challagalla" }], year: 2009, hasFile: false, folderId: "f", note: "三足", tags: ["01 三足"], pdfUrl: "u" });
  const gentle = foldMeta(kept, entry);
  check("merge keeps a matched paper's title unless the entry is known to be this file", gentle.title === undefined && gentle.folderId === "f" && gentle.note === "三足" && String(gentle.tags) === "a,01 三足");
  const sure = foldMeta(kept, entry, true);
  check("merge of an entry's own file corrects a wrong match", sure.title === pps && sure.doi === "10.1509/jmkg.73.2.70" && sure.metaDone === false && "openalexId" in sure && sure.openalexId === undefined);

  const d = (u: string) => directUrl(new URL(u)).toString();
  const id = "14HYRgdt8srtgeQ-dCQKh8zAASACHy2h6";
  const want = `https://drive.usercontent.google.com/download?id=${id}&export=download&confirm=t`;
  check("drive share link → direct download", d(`https://drive.google.com/file/d/${id}/view?usp=sharing`) === want && d(`https://drive.google.com/open?id=${id}`) === want && d(`https://drive.google.com/uc?export=download&id=${id}`) === want);
  check("other links are left alone", d("https://example.org/a.pdf?x=1") === "https://example.org/a.pdf?x=1" && d("https://www.dropbox.com/s/abc/p.pdf?dl=0").endsWith("dl=1"));
}

/** The true titles of the local fixtures (only checked when the PDF is present). */
const TITLES: Record<string, string> = {
  "pps.pdf": "Proactive Postsales Service: When and Why Does It Pay Off?",
  "cc.pdf": "Consumer-Company Identification: A Framework for Understanding Consumers' Relationships with Companies",
  "sonnentag.pdf": "Recovery, Work Engagement, and Proactive Behavior: A New Look at the Interface Between Nonwork and Work",
};
function titleTest(name: string, m: DocModel) {
  const printed = detectedTitle(m, name);
  const truth = TITLES[name];
  // A document without a recognisable title (lecture notes, essays) may fall back to its file name.
  if (!truth) return;
  check(`${name}: a title is read from the PDF, not the file name (${printed.slice(0, 48)})`, !!printed && !fileLikeTitle(printed, name));
  check(`${name}: its real title is never judged a wrong match`, !titleMismatch({ title: truth }, m));
  check(`${name}: the title printed in it resembles the real one`, bestMatch(truth, [printed]) >= 0.6, printed);
  check(`${name}: another paper's title is caught`, titleMismatch({ title: "Managing Dynamics in a Customer Portfolio" }, m));
}

// ------------------------------------------------------------- export ----

const latin1 = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 255);
const text1 = (b: Uint8Array) => Array.from(b, (c) => String.fromCharCode(c)).join("");

function stripTest() {
  console.log("export: taking text out of a page");
  const exact: FontInfo = { bytes: 1, exact: true, width: () => 0.5 };
  const rough: FontInfo = { bytes: 1, exact: false, width: () => 0.5 };
  const left = (s: { x: number }) => s.x < 100; // remove what starts in the left column
  // one row drawn with a single TJ across two columns: the left cell goes, the number keeps its place
  const row = latin1("BT /F1 10 Tf 1 0 0 1 50 700 Tm [(Label)-9000(42)] TJ ET");
  const a = stripText(row, () => exact, left);
  const outA = text1(a.bytes);
  check("a removed string leaves its advance behind", a.removed === 1 && a.kept === 1 && outA.includes("(42)") && !outA.includes("Label") && /\[-2500 -9000 \(42\)\]TJ/.test(outA), outA);
  // the same with estimated widths: cutting would move the number, so nothing is cut
  const b = stripText(row, () => rough, left);
  check("with estimated widths, text that stays is never moved", b.removed === 0 && b.stuck === 1 && text1(b.bytes) === text1(row), text1(b.bytes));
  // estimated widths are fine when the next string is positioned afresh
  const lines = latin1("BT /F1 10 Tf 12 TL 1 0 0 1 50 700 Tm (first line) Tj T* (second) ' 1 0 0 1 300 700 Tm (stays) Tj ET");
  const c = stripText(lines, () => rough, left);
  const outC = text1(c.bytes);
  check("lines positioned one by one are removed cleanly", c.removed === 2 && c.kept === 1 && c.stuck === 0 && !outC.includes("first") && !outC.includes("second") && outC.includes("(stays)") && outC.includes("T*"), outC);
  // an inline image is passed over untouched, even when its data looks like operators
  const img = latin1("q BI /W 2 /H 2 /BPC 8 /CS /G ID (Tj) EI Q BT /F1 10 Tf 1 0 0 1 50 700 Tm (gone) Tj ET");
  const d = stripText(img, () => exact, left);
  check("inline image data is not read as text", d.removed === 1 && text1(d.bytes).includes("ID (Tj) EI"), text1(d.bytes));
  // q/Q and cm move the text; escapes and hex strings are read
  const moved = latin1("q 1 0 0 1 200 0 cm BT /F1 10 Tf 1 0 0 1 50 700 Tm (a\\)b) Tj <4142> Tj ET Q");
  const e = stripText(moved, () => exact, left);
  check("the current matrix is followed", e.removed === 0 && e.kept === 2);
}

function layoutTextTest() {
  console.log("export: setting Chinese text");
  const adv = (ch: string) => (/[\u2e80-\uffef]/.test(ch) ? 1 : 0.5);
  const text = "本研究探討主動行為（Proactive Behavior）的角色，結果顯示：恢復與投入有關。";
  const atoms = atomize(text, adv);
  const lines = breakLines(atoms, adv, 8);
  const starts = lines.map((l) => l.atoms[0].text[0]);
  const ends = lines.map((l) => l.atoms[l.atoms.length - 1].text.slice(-1));
  check("no line starts with a closing mark", !starts.some((c) => "，。：）、；".includes(c)), starts);
  check("no line ends with an opening mark", !ends.some((c) => "（「『".includes(c)), ends);
  check("every character is placed once", lines.flatMap((l) => l.atoms.map((x) => x.text)).join("").replace(/ /g, "") === text.replace(/ /g, ""));
  check("lines fit the measure (a single long word may stand alone)", lines.every((l) => l.width <= 8 + 1e-6 || l.atoms.length === 1), lines.map((l) => l.width));
  const fit = fitText(atoms, adv, 80, 30, 10, 1.4);
  check("type shrinks until the text fits its box", !fit.overflow && fit.size < 10 && fit.lines.length * 1.4 * fit.size <= 30.5, { size: fit.size, lines: fit.lines.length });
}

const ZH = "本研究探討主動行為在服務型品牌建構歷程中所扮演的角色，並以多層次分析檢驗每日資料。結果顯示，恢復與隔日的工作投入及主動行為之間存在顯著的正向關係。";
function standIn(model: DocModel): Map<string, string> {
  const out = new Map<string, string>();
  model.order.forEach((sid, i) => {
    const s = model.sentences[sid];
    const n = Math.max(3, Math.round(s.text.length * 0.5));
    let t = "";
    while (t.length < n) t += ZH.slice((i * 13) % ZH.length) + ZH;
    out.set(sid, t.slice(0, n).replace(/[，。]$/, "") + (s.text.length > 40 ? "。" : ""));
  });
  return out;
}

async function exportTest(path: string, name: string, model: DocModel) {
  const fontDir = "public/fonts";
  if (!existsSync(`${fontDir}/NotoSansTC-Regular.ttf`)) return console.log("  (fonts missing, export test skipped)");
  const pdf = new Uint8Array(readFileSync(path));
  const subsetter = await createSubsetter(readFileSync("node_modules/harfbuzzjs/dist/harfbuzz-subset.wasm"));
  const base = {
    pdf,
    model,
    translations: standIn(model),
    highlights: [],
    cats: new Map<string, string>(),
    catColor: () => "#f59e0b",
    hlColor: () => "#facc15",
    ink: [],
    fonts: { regular: new Uint8Array(readFileSync(`${fontDir}/NotoSansTC-Regular.ttf`)), bold: new Uint8Array(readFileSync(`${fontDir}/NotoSansTC-Bold.ttf`)) },
    subsetter,
  };
  const reopen = async (bytes: Uint8Array) => (await getDocument({ data: bytes.slice(), disableFontFace: true, useSystemFonts: false, verbosity: 0 }).promise) as unknown as PdfDoc & { getPage(n: number): Promise<{ getViewport(o: { scale: number }): { width: number; height: number } }> };
  const tgt = await exportPdf({ ...base, options: { layout: "tgt", mine: false, auto: false, ink: false } });
  const doc = await reopen(tgt.bytes);
  const left = await findLeftovers(doc, tgt.report);
  check(`${name}: mirror export keeps the page count (${tgt.report.translated} blocks set in Chinese)`, doc.numPages === model.pages.length && tgt.report.translated > 0);
  check(`${name}: no original text is left where a translation was set`, left.length === 0, left.slice(0, 4));
  check(`${name}: nothing runs out of its box`, tgt.report.overflow === 0, tgt.report.overflow);
  check(`${name}: every character has a glyph`, tgt.report.missingGlyphs.length === 0, tgt.report.missingGlyphs);
  const both = await exportPdf({ ...base, options: { layout: "both", mine: false, auto: false, ink: false, pages: [0] } });
  const bdoc = await reopen(both.bytes);
  const vp = (await bdoc.getPage(1)).getViewport({ scale: 1 });
  check(`${name}: side by side page is two pages wide`, bdoc.numPages === 1 && Math.abs(vp.width - (model.pages[0].w * 2 + 8)) < 1.5 && Math.abs(vp.height - model.pages[0].h) < 1.5, vp);
}

async function main() {
  sentencesTest();
  cleanTest();
  libraryTest();
  stripTest();
  layoutTextTest();
  await fixtureTest();
  await extraFixtures();
  if (failures) {
    console.log(`\n${failures} failure(s)`);
    process.exit(1);
  }
  console.log("\nall engine tests passed");
}
main();
