# Browser tests (Playwright scripts)

Plain Node scripts, not a test runner. They print what they measured; read the output.

```bash
npm i --no-save playwright && npx playwright install chromium   # once
npm test                       # also writes tests/fixtures/two-column.pdf
npm run build
MOCK_STYLE=zh npx next start -p 3100 &                     # demo mode, no AI keys needed
PDF=tests/fixtures/two-column.pdf SHOTS=/tmp node tests/e2e/reader.mjs
```

| Script | Checks |
|---|---|
| `reader.mjs` | highlight on the translated side mirrors to the source (and back), hover sync, popover, panels |
| `figure-explain-ipad.mjs` | figure explanation, explain via keyboard, iPad tap pins a sentence on both sides |
| `ink.mjs` | Pencil/mouse strokes stored in page units, mirrored side, eraser, undo |
| `onepager-focus.mjs` | one-page summary in the sidebar, `[[a, b]]` citations become "p.X 左欄 N 行" chips, focus outline, 回原處, highlight regeneration |
| `quick-highlight.mjs` | double-click whole-sentence highlight on both sides, unified highlights panel (filters, zh/en/both, categories), lookup menu |
| `trail-resume.mjs` | step through summary citations (buttons and ← →), resume the saved reading page after reopening |
| `sync-diagnose.mjs` | sync diagnostics and the re-download button against the fake backend |
| `panels.mjs` | every sidebar tab and the chat open without crashing |
| `offline.mjs` | service worker: reader opens offline (never visited), library offline, legacy `/read/<id>` |
| `error-boundary.mjs` | a corrupt record shows an in-panel error card instead of a blank page |
| `zotero.mjs` | Zotero connect, collection tree, bulk import in triage mode (no translation until opened), conclusions in the library, save note back and update it; run with `node tests/e2e/fake-zotero.mjs` and `ZOTERO_API_BASE=http://localhost:54322` on the server |
| `mobile.mjs` | phone (390×844, touch): library header, cards, folder chips and bottom bar; reader views 對照 / 原文 / 譯文 (stacked when upright, side by side in landscape), column zoom, pinch zoom, place kept across view changes, bottom tab bar and panel; fails on any sideways page scroll |
| `library.mjs` | same PDF twice is one row; duplicates merge and keep highlights and the local file; an entry without a PDF folds into the paper that has it; an entry with `pdfUrl` downloads by itself; a title from a wrong bibliographic match is corrected; list layout at 600, 780 and 1440 px. Run `node tests/e2e/fake-drive.mjs new-file-0001=$LINKED same-file-0001=$PDF` and start the server with `FETCH_PDF_DRIVE_BASE=http://localhost:54330` |
| `reading-list.mjs` | rows written to the cloud from outside (folder + entries with bibliographic data and a drive link) arrive by sync and each entry fetches its own PDF, which is then uploaded for the other devices. Needs `fake-supabase.mjs` and `fake-drive.mjs` (see the header of the script); `ROWS=<file.json>` runs it on real rows |
| `export.mjs` | **run before every release** on a born-digital paper and on a scan (`EXPECT_COVER=1`). Downloads the translated layout (with AI highlights and the notes pages), side by side and the source with marks, plus the notes PDF and Markdown; reopens each file and checks page count and size, Chinese text, file names, and that the dialog's check reports no leftover original text and no block out of room. `OUT=` keeps the files for a look with `pdftoppm`. |
| `title-zh.mjs` | library list: an entry without a PDF gets a translated title, an existing one is kept, a title already in the reader's language is left alone |
| `overlap-all-pages.mjs` | **run before every release.** Opens each paper in `PDFS` and walks every page: translated boxes must not overlap each other, cover kept text (headers, page numbers), leave the page or overflow. `EXPECT_FIT=0` also fails if a born-digital paper gets re-fitted to its scan, `EXPECT_FIT=1` if a scanned one does not |
| `scan-table-echo.mjs` | scanned JSTOR page is drawn (wasm decoders), table cells are separate units, echoed English is stripped from new and stored translations (highlight offsets kept), 「補翻」 fills a page's missing sentences; run with `MOCK_STYLE=echo` on the server and `SCAN=tests/fixtures/cc.pdf TABLE=tests/fixtures/pps.pdf` (local PDFs) |
| `sync-two-devices.mjs` | two browser profiles against `fake-supabase.mjs`: first sign-in uploads the library, second device downloads PDF/model/annotations/ink, deletes propagate both ways |

For the sync test, start the fake backend and point the app at it:

```bash
node tests/e2e/fake-supabase.mjs &            # http://localhost:54321, in-memory, restart to reset
MOCK_STYLE=zh SUPABASE_URL=http://localhost:54321 SUPABASE_ANON_KEY=fake npx next start -p 3100 &
PDF=tests/fixtures/two-column.pdf node tests/e2e/sync-two-devices.mjs
```

Set `CHROMIUM=/path/to/chrome` if Playwright's own browser is not installed.
