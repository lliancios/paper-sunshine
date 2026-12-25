# Paper Sunshine: notes for coding agents

Status and next steps: `docs/HANDOFF.md`. Browser checks: `tests/e2e/README.md`.

AI paper reader (Next.js 16 App Router, React 19, TypeScript, Tailwind 4, pdf.js 6, Dexie). The owner iterates with Claude Code and Codex; keep changes small and verified.

## Commands
- `npm run dev`, `npm run build`, `npm run typecheck`
- `npm test`: engine tests (generates a two-column fixture PDF with pdf-lib, runs pdf.js in Node). Run after any change in `src/engine/`.
- Next.js 16 differs from older versions: read `node_modules/next/dist/docs/` before using unfamiliar APIs. `middleware` is `proxy`; request APIs are async.
- pdf.js 6: close documents with `doc.loadingTask.destroy()` (no `doc.destroy()`); legacy build is used for Safari/iPadOS.
- pdf.js 6 decodes JBIG2/CCITT/JPEG 2000 scans (JSTOR) with wasm: `getDocument` needs `wasmUrl` (`/pdfjs/wasm/`, copied by `scripts/copy-pdfjs-assets.mjs`) or scanned pages render blank.

## The one invariant: everything is keyed by sentence ID
- `src/engine/layout.ts` builds `DocModel`: sentences with IDs `"<page>.<n>"`, each with `pieces` (runs inside pdf.js text items) where `sentence.text.slice(piece.s, piece.e)` is exactly the text rendered in the source text layer.
- Translations are stored per sentence ID. Highlights/explanations store `ranges: {sid, start, end}[]` plus `side` ("src" | "tgt"). Offsets on "tgt" index into the translation string; on "src" into the sentence text.
- Rendering: the side a highlight was drawn on shows the precise range; the other side shows the whole sentence (dashed). Never store screen coordinates for text annotations.
- Every selectable text node sits in an element with `data-sid` and `data-start`, inside a container with `data-side` and `data-page` (`src/lib/selection.ts` relies on this).
- The translate prompt's output format (one item per sentence id, no merging/splitting) is locked in `src/lib/server/prompts.ts`; the user's role prompt only controls style. Do not let user settings change the format.
- Changing sentence segmentation changes IDs for newly parsed papers only; existing papers keep their stored model. Bump `DocModel.v` if the shape changes.
- Figures: `refineKinds` (after `classify`) makes a short heading that is neither at a text column's left edge nor centred a centred `label` (node names, legends), and the title block under a bare "FIGURE 1" a caption, so body sentences never flow through it. Single lines more than 1.6 em apart only form one block when they line up.
- Tables: lines below a "Table n" caption (until body text) form cells (`tableLines` in `layout.ts`): same font, tight leading, same left edge; bullets and numeric data rows start new units; cells never flow into body paragraphs. Bump `ENGINE_VERSION` when parsing changes (papers without annotations re-parse; others get 「用新版解析重跑」).
- Translations pass through `src/lib/cleanTranslation.ts` (strips an echoed English sentence, rejects English copies on the first try). Scanned pages: OCR layers (JSTOR) have wrong line widths, so when a page is first drawn `src/lib/inkFit.ts` re-measures every text line on the bitmap and saves the corrected piece and block rects into the model (`PageInfo.inkFit`; ids and offsets unchanged). Translated boxes come from `layoutBoxes` in `src/engine/boxes.ts`, which guarantees no two boxes overlap; `npm test` checks every page of every fixture and `tests/e2e/overlap-all-pages.mjs` checks the rendered pages, and both must pass before a release.
- Exception: handwriting (`ink` table, `InkLayer.tsx`) is stored in PDF page units at scale 1 (the same space as piece rects), never screen pixels. Drawn precisely on its `side`, mirrored faintly on the other.
- AI answers cite sentences as `[[sid]]` (one-pager, chat); `CitedMarkdown` in `OnePager.tsx` turns them into page chips that scroll to and flash the sentences.

## Layout
- `src/lib/pipeline.ts`: parse → OpenAlex metadata → overview/glossary → per-page translate (+auto-highlight categories in the same call) → related papers. Checkpointed in IndexedDB; `setFocus` prioritises the page being read.
- `src/lib/db.ts`: Dexie tables. User-authored rows have `updatedAt` and `deleted` tombstones. Use soft delete for highlights/explanations/chats; `deletePaper` keeps a tombstone paper row.
- Sync (`src/lib/sync.ts`, schema in `supabase/schema.sql`): Dexie hooks queue changes in `outbox`; push goes through the `ps_push` RPC (last writer wins on `updated_at`); pull reads `ps_records` by server `rev`. Rows in `ROWS` sync one by one; translations + auto highlights + page status travel as one `gen` bundle per paper (union merge; `resetTranslations` bumps an epoch to replace instead). PDFs and models live in the `ps-files` bucket and download on demand (`ensurePaperLocal`). Writes applied from the cloud run inside `applyRemote` so hooks don't echo them. A new synced table must be added to `ROWS` (and have a simple primary key plus an updated timestamp).
- Zotero (`src/lib/zotero.ts`, `src/app/api/zotero/route.ts`): the browser keeps the user's Zotero key in localStorage and sends it per request; the route only proxies an allowlist of Web API paths (`ZOTERO_API_BASE` overrides the host for tests). Batch imports set `papers.triage`: guide + one-pager first, translation starts when the paper is opened.
- `src/app/api/*`: server routes. Keys live only in env vars (`GEMINI_API_KEY`, `OPENALEX_API_KEY`); every route calls `requireAuth` (header `x-ps-pass` vs `APP_PASSCODE`). Without a Gemini key, routes return mock data (`src/lib/server/mock.ts`; `MOCK_STYLE=zh` gives Chinese-shaped filler for layout testing, `MOCK_STYLE=echo` repeats the English first like a misbehaving model).
- Gemini: plain REST in `src/lib/server/gemini.ts`, Gemini 3.x rules (`thinkingLevel`, no temperature). Default model `gemini-3.8-flash`.
- Routes: library `/`, reader `/read?id=<paperId>` (one static page shell so the installed app opens any paper offline; `/read/[id]` only redirects). Link with `readHref()` from `src/lib/routes.ts`.
- PWA: `src/app/manifest.ts`, `public/sw.js` (caches the app shell and `/_next/static`; never `/api`). Cache names follow `APP_VERSION`, so bump the version to roll the cache.
- An effect must not return the result of `scrollIntoView` / `scrollTo` (newer browsers return a promise there and React calls it as a cleanup): use a block body.
- Errors: wrap new panels/popovers in `ErrorBoundary` (`src/components/ErrorBoundary.tsx`); `src/lib/recover.ts` reloads once on missing chunks after a deploy and `AppFrame` shows a "new version" banner when `/api/health` reports another build.
- Library upkeep (`src/lib/library.ts`, runs when the library is open): `translateTitles` gives entries without `titleZh` a translated title (one request per pass), `verifyTitles` re-checks old bibliographic matches, `mergePlaceholders` folds an entry without a PDF into the same paper that has one, `fetchLinkedPdfs` downloads `Paper.pdfUrl` (a share link; `/api/fetch-pdf` turns Google Drive links into direct downloads) and imports it onto that entry in triage mode. Duplicates: `src/lib/dupGroups.ts` (pure: same hash, DOI, or title and year) and `src/lib/dupes.ts` (merge keeps annotations and local files). A bibliographic match must resemble a title printed in the PDF (`pickByTitle` in `src/lib/titleMatch.ts`; `titleMismatch` in `src/lib/paperTitle.ts`): journal + year + first page alone matched the wrong paper before.
- Phone layout (`usePhone()` in `ui.tsx`, under 640 px): the reader shows `PhoneToolbar` (views 對照 / 原文 / 譯文, column or whole-page zoom, overflow menu), the rail as a bottom tab bar and the panel as a bottom sheet; `Pages.tsx` stacks the two panes when the device is upright, supports `zoom: "col"` (one text column fills the pane) and two-finger pinch, and keeps the reading place across view, scale and orientation changes. `tests/e2e/mobile.mjs` must pass before a release.
- Reader UI: `src/components/reader/` (`Pages.tsx` two synced scroll panes, `SourceLayer.tsx`, `TranslatedLayer.tsx`, `InkLayer.tsx` + `InkToolbar.tsx`, `Popovers.tsx`, `RightSidebar.tsx`, `OnePager.tsx`, `Toolbar.tsx`). State in `src/store/reader.ts` (zustand).
- PDF export (`src/export/`, pure; `src/lib/exportPdf.ts` and `ExportDialog.tsx` in the browser): the translated layout rewrites the original page. `content.ts` walks the content stream and drops text-showing operators that start inside a redrawn sentence's piece rects (`removalZones`), replacing each by its advance so kept text never moves (with estimated widths it refuses instead: `stuck`); `pdf.ts` then sets the translation into the `layoutBoxes` box of each block, the same boxes the reader uses, in the page's model frame (`viewOf` handles CropBox and /Rotate). A block is redrawn only when its translation differs from the source, so references and names stay as printed. Scans (`PageInfo.inkFit`, a page-sized image) and pages where nothing could be removed are painted over with the sampled paper colour instead. `verify.ts` re-reads the result with pdf.js and reports original text left in a translated place; the browser layer repaints those pages and exports again. Fonts: `public/fonts/NotoSansTC-*.ttf` (OFL), subset per export with `harfbuzz-subset.wasm` (copied to `public/pdfjs/` by `scripts/copy-pdfjs-assets.mjs`); never use pdf-lib's own subsetting for CJK. Not handled yet: text inside form XObjects (falls back to painting over), serif type.
- Motion and relief (`src/app/globals.css`, "surfaces and motion"): light comes from above, so raised things use `--lift-0/1/2`, pressed things `--sink`, tracks `--groove`; never hand-roll a new shadow. Rounded buttons lift and press on their own; use `ps-btn`, `ps-key`, `ps-card`, `ps-row`, `ps-pop`, `ps-sheet`, `ps-swap` for the rest. Hover effects on reader text must not change layout (box-shadow and background only: translated boxes are fitted by height). `data-motion` (`settings.motion`) and `prefers-reduced-motion` switch everything to calm.

## Style
- UI copy is Traditional Chinese (Taiwan). Use 訊息 (never 信息), avoid 口徑, and never use em dashes in UI text or prompts.
- Versioning: minor bump per iteration round (v0.2.0), patch for fixes within a round; tag each release and update CHANGELOG.md and `src/lib/version.ts` + `package.json`.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
