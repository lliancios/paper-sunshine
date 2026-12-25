# Handoff: continuing Paper Sunshine in Claude Code

Last updated 2026-12-26 (v0.8.2). Read `CLAUDE.md` first; it holds the invariants.

## Where things stand

Deployed on Vercel from `main` (every push deploys; bumping `package.json` version makes CI tag a release).

| Version | What shipped |
|---|---|
| v0.1.0 | Reader, layout engine, sentence-ID two-way highlights, layout translation, sidebar, related papers |
| v0.2.0 | Quota-proof pipeline (guide pass + streamed batch translation), multi-provider models, one-page summary, synced split view |
| v0.3.0 | PWA (offline shell, `/read?id=`), Apple Pencil ink, one-pager in sidebar, error boundaries, chat answers anything |
| v0.4.0 | Supabase cross-device sync, line-precise citation chips with focus outline, Install App button |
| v0.4.1 | Clean table of contents (right sidebar), sync diagnostics + repair buttons, library sign-in banner, e2e scripts in repo |
| v0.5.0 | Double-click quick highlight, unified highlights panel (auto + mine, zh/en/both, categories), lookup menu |
| v0.5.1 | Resume reading position across devices (`papers.readPage`), step through summary citations |
| v0.6.0 | Zotero: import collections via Web API (`/api/zotero` proxy, key in localStorage only), triage mode (summary first, translate on open), conclusions in library rows, save highlights + summary back as a child note |
| v0.6.1 | "New version" banner works without Vercel system env vars (build timestamp); production sync wired to Supabase |
| v0.6.2 | Scanned PDFs render (pdf.js wasm decoders), echoed English stripped from translations (and repaired in stored ones), table cells parsed as separate units (ENGINE_VERSION 3), translated layer covers the real ink on scans, 「補翻」 for missing sentences |
| v0.6.3 | Translated boxes never overlap (`src/engine/boxes.ts`), scanned pages re-fitted to their ink on first view (`src/lib/inkFit.ts`), drop caps and footnote markers split sentences correctly (ENGINE_VERSION 4), all-pages overlap check |
| v0.7.0 | Phone layout (reader: 對照/原文/譯文 with stacked panes, column zoom, pinch, bottom tab bar; library: cards, folder chips, bottom nav), responsive library list, title check on bibliographic matches (`titleMatch.ts`, `paperTitle.ts`), duplicate merge (`dupes.ts`), entries that download their own PDF from a link (`Paper.pdfUrl`, `library.ts`) |
| v0.7.1 | Motion and relief pass: one light-from-above system in `globals.css` (`--lift-*`, `--sink`, `--groove`, `--ease-*`); sentence hover is a raised strip on both sides (tinted with the highlight colour, with a short trail), new highlights sweep in, buttons/cards/rows lift and press, `Segmented` has a sliding thumb, popovers/dialogs/toasts/sheets ease in; `settings.motion` (auto / full / calm) and `prefers-reduced-motion`. |
| v0.8.0 | PDF download (`ExportDialog`, `src/lib/exportPdf.ts`, `src/export/*`): translated layout edits the original page (text operators of translated sentences are removed from the content stream, the translation is set in place with a HarfBuzz-subset Noto Sans TC), side by side, source with marks; highlights, AI highlights, ink, notes appendix, notes-only PDF/Markdown, page ranges; scans and failed removals are painted over with the sampled paper colour; the output is re-read for leftovers and repaired; protected files are rasterised first. Translate prompts keep citations and reference entries untouched (`looksLikeReference` stops the echo retry for them). |
| v0.8.1 | Library list shows a translated title for every entry: `translateTitles` in `src/lib/library.ts` (task `titles` of `/api/ai/json`, up to 30 per pass, once per session) fills `Paper.titleZh` for entries the guide never reached; `lookupMeta` clears `titleZh` when it corrects a title. |
| v0.8.2 | Engine v5 (found on Humphreys & Carpenter 2018, Figure 1): `refineKinds` in `layout.ts` turns a short heading that is neither at a column's left edge nor centred into a centred `label` (figure node names, legends) and makes the title under a bare "FIGURE 1" a caption; a numbered caption in the top margin is no longer a running header; two single lines more than 1.6 em apart only join when they line up. Translate prompt: short figure/table labels are translated only (no "English（中文）"). `resetPageTranslation` + 「重新翻譯這一頁」. |

## Open items, in priority order

0. **Owner's requests from 2026-10-22 and 2026-12-25 not shipped yet** (the October work was lost with the cloud workspace before it was pushed; push after every verified piece): mirror-translation PDF download (same pages and layout, English removed from the page, Chinese font embedded; original / translation / side by side, with or without highlights and handwriting, plus a 劃線筆記整理 download); folder ↔ app ↔ Zotero sync tool; GoodNotes-style ink (two-finger tap undo, hold to straighten, marker snaps to text); whiteboard; reading path map (PaperRead-style); Anthropic provider. The owner's thesis reading list (22 papers, folder 碩士論文文獻) was added to the cloud database as entries with `pdfUrl` pointing at their own Drive share links.

1. **Sync is configured in production** (Supabase project `paper-sunshine`, ref `sjrgmvccubhtcakgscbc`, region Asia-Pacific; schema verified; "Confirm email" off; `SUPABASE_URL` and `SUPABASE_ANON_KEY` set in Vercel for Production). Still confirm on the owner's devices: create the account on the computer (設定 → 跨裝置同步 → 建立帳號), then sign in with the same account on iPad and iPhone. If the owner reports an error, ask for the text from 設定 → 跨裝置同步 → 同步診斷. Likely suspects: env vars not redeployed, `schema.sql` not fully run, "Confirm email" still on, iPad running an old cached build (tap the "有新版本" banner or relaunch).
2. Translation quality (owner's main complaint on 2026-09-27): v0.6.2 fixed the mechanical causes (echoed English, merged table cells, blank scans). If they still see bad translations, get a screenshot plus the paper, and check which model runs translation (設定 → 模型與連線); cheaper models echo and skip more. Tables without a "Table n" caption above them, or set in the body font, still use the paragraph rules.
3. Ideas the owner was offered (not started): reverse links (click a sentence, light up the one-pager lines citing it), read-aloud of the translation.
4. Writing studio (v0.7.0): thesis project with chapters, insert citations from the library and highlights, APA bibliography, `.docx` export that keeps layout, AI assistant panel. Dexie tables `projects` and `docs` already exist and are in the sync `ROWS` list.
5. Zotero: only tested against `tests/e2e/fake-zotero.mjs` (api.zotero.org is not reachable from the dev sandbox); confirm with a real key. Then citation cards (click an in-text citation to see the reference); phrase-level cross-language alignment.

## How to work

```bash
npm install
npm test                       # engine tests (+ real-paper regressions if tests/fixtures/*.pdf exist locally)
npm run typecheck
npm run build && MOCK_STYLE=zh npx next start -p 3100    # demo mode without AI keys
```

Browser checks: see `tests/e2e/README.md` (reader, ink, one-pager focus, offline, sync between two browser profiles, diagnostics).

Before any release touching layout, parsing or the reader: `npm test` (checks translated boxes on every page of every fixture) and `tests/e2e/overlap-all-pages.mjs` on every local fixture PDF (`EXPECT_FIT=0` for born-digital, `EXPECT_FIT=1` for `cc.pdf`). The owner's complaint was that fixes held only for the page in the screenshot; never tune on one page.

Release checklist: bump `package.json` + `src/lib/version.ts`, add a `CHANGELOG.md` section (Traditional Chinese), update README if user-facing, commit, push `main`. The GitHub Action creates the tag and release.

## Style reminders

UI copy in Traditional Chinese (Taiwan): 訊息 not 信息, no 口徑, no em dashes. Keep changes small and verified; the owner reads results on iPad and Mac.
