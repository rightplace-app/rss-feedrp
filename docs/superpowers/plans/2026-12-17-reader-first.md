# RSS Reader-First Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One reading per article, Reader first with RSS as the fallback, in the reading pane and in Feed view cards; Reader content is filled at fetch (new articles) and on view (older ones).

**Architecture:** The backend gains one internal `extract_and_keep` (the body of today's `fetch_reader_content`), used by `fetchReaderContent` and, with a per-call budget, by the feed fetch path. The list attaches a Reader preview (`reader_excerpt`, `reader_image`, `author_image`) from kept extractions and prefers `reader` summaries and titles. The page drops the RSS/Reader toggle, shows Reader or the RSS fallback, and fills visible cards with `fetchReaderContent`.

**Tech Stack:** Rust Wasm backend (`backend/src`), React page (`page/`), vitest, `rprp app build` on Internal.

**Spec:** `docs/superpowers/specs/2026-12-17-reader-first-design.md`

## Global Constraints

- Applet code only; no Core change. No new table or column.
- Reader extractions at fetch: at most 10 per method call (`fetchFeed`, `fetchAll`, `addFeed` each), newest first; failures ignored and not retried in that call.
- On-view fill: Feed view only, cards that became visible, concurrency 2, each article tried once per page session.
- Source order everywhere: `reader`, then `rss`.
- Fallback line text: `Showing the feed's text: the page could not be read.`
- `author_images` list param is replaced by `reader_preview` (unreleased; no compatibility, rule 76).

## Review Focus

- Article without a `link`: no Reader attempt anywhere; pane shows RSS without the fallback line (nothing failed); card shows RSS preview.
- Publisher returns 403/429 at fetch: the feed fetch still succeeds with `inserted` unchanged; the article shows RSS.
- Kept Reader HTML starting with `<h1>` title and `<address>` byline: the card excerpt starts with the article text, not the title or byline.
- Hero image vs author portrait: `reader_image` is not the author's portrait.
- Switching articles while a pane extraction runs: the old result never shows in the new article (existing `useReaderSource` guards; keep them).

---

### Task 1: Backend: shared extraction, fetch-time fill, Reader preview in the list

**Files:**
- Modify: `backend/src/insights.rs` (`extract_and_keep`, `fetch_reader_content`, `attach_reader_preview` replacing `attach_author_images`, source order in `attach_summaries`)
- Modify: `backend/src/reader.rs` (`reader_preview`)
- Modify: `backend/src/lib.rs` (`store_fetched` returns new ids; budgeted fill in `fetch_feed`, `fetch_all`, `add_feed`; `with_list_summaries` reads `reader_preview`)
- Modify: `applet.json` (list params: drop `author_images`, add `reader_preview`; row fields `reader_excerpt`, `reader_image`; `fetchFeed`/`fetchAll` result field `readerKept`)
- Test: `backend/src/lib.rs` tests, `backend/src/reader.rs` tests

**Interfaces:**
- Produces: `pub(super) fn extract_and_keep(ctx: &Ctx, db: &Db<'_>, article_id: &str, refresh: bool) -> Result<(), MethodError>` (same messages and size limit as today's `fetch_reader_content`); `fetch_reader_content` = `extract_and_keep` + `article_content`.
- Produces: `pub(super) struct Preview { excerpt: Option<String>, image: Option<String>, author_image: Option<String> }` and `pub(super) fn reader_preview(html: &str, author: Option<&str>) -> Preview` in `reader.rs`: excerpt = decoded text after the leading `<h1>` and `<address>`, without `script`/`style`/`figcaption`, whitespace collapsed, cut at 600 chars on a word boundary with `…`; image = first http(s) `<img>` whose alt is not the author; author_image = today's `author_portrait`.
- Produces: `pub(super) fn attach_reader_preview(db: &Db<'_>, rows: Vec<Value>) -> Result<Vec<Value>, MethodError>` setting `reader_excerpt`, `reader_image`, `author_image` (null when no kept extraction).
- Produces: `store_fetched` result `{ "inserted": n, "readerKept": k }`; private `fill_reader(ctx, resource_id, ids: &[(String, Option<i64>)], budget: &mut usize) -> usize` (newest `pub_date` first, articles with a link only).

- [ ] **Step 1: Write failing tests**
  - `reader_preview_skips_title_and_byline_and_the_portrait`: html `<h1>T</h1><address>Jane Doe · Site</address><img src="https://e/hero.jpg" alt=""><p><img alt="Jane Doe" src="https://e/jane.jpg">Body &amp; more</p>` with author `Jane Doe` → excerpt `"Body & more"`, image `https://e/hero.jpg`, author_image `https://e/jane.jpg`.
  - `fetch_keeps_reader_content_for_at_most_ten_new_articles`: a feed with 12 new linked entries; the op handler answers the page `httpRequest`/`http` op with an article page; expect 10 page requests, `readerKept == 10`, and 10 `article_reader_content` inserts.
  - `fetch_ignores_a_publisher_refusal`: the page op answers status 403; fetch result has `inserted == 1`, `readerKept == 0`, no error, feed `last_error` stays null.
  - `fetch_all_shares_one_budget`: two feeds with 8 new linked entries each → 10 page requests in total.
  - `list_reader_preview_attaches_fields`: kept html for `a1` → `reader_excerpt`, `reader_image`, `author_image` set; `a2` without kept html → all null; without `reader_preview` no such keys.
  - Update `list_summaries_prefer_matching_rss_then_reader` → `..._reader_then_rss` (expect `a1.summary == "D"`).
- [ ] **Step 2: Run** `cargo test --manifest-path backend/Cargo.toml` — new tests fail.
- [ ] **Step 3: Implement** the interfaces above. Use the same http op the existing `fetch_reader_content_reads_the_page_once_and_keeps_it` test exercises.
- [ ] **Step 4: Run** the same command — all pass, no warnings.
- [ ] **Step 5: Commit** — "RSS backend: Reader kept at fetch, Reader preview in the list, reader-first order".

### Task 2: Reading pane: Reader first, RSS fallback

**Files:**
- Modify: `page/components/ArticleInsightsView.tsx`, `page/components/ArticleReadingPane.tsx`, `page/pages/ArticlesPage.tsx` (stop passing `viewMode`/`onViewModeChange` from `feedViewModes`)

**Interfaces:**
- Consumes: existing `useReaderSource` (`reader.article`, `reader.error`), `getArticleInsights` with `source`.
- Produces: `ArticleInsightsView` without the `RSS`/`Reader` options; effective source `"reader"` when the article has a link and Reader has not failed, else `"rss"`.

- [ ] **Step 1:** Toggle options become `Article` (icon `FileText`), `Summary`, `Stats`; `selected === null` shows the article.
- [ ] **Step 2:** Body: kept or extracted Reader HTML when available; while extraction is pending show the RSS HTML; on `reader.error` or no link show the RSS HTML, with the fallback line (class `comp-rss-reading__fallback`, `role="status"`, `opacity-70`) only on `reader.error`.
- [ ] **Step 3:** `source` for insights and translations = the effective source; Summary keeps reading the other source too (already does).
- [ ] **Step 4:** Remove `ReaderStatus`'s "Show RSS content" path (now automatic); keep "Try again" and "Open original" under the fallback line.
- [ ] **Step 5: Run** `pnpm exec tsc --noEmit` (only pre-existing `favicon.ts` error) and `pnpm exec vitest run`.
- [ ] **Step 6: Commit** — "RSS reading pane: Reader first, the feed's text as the fallback".

### Task 3: Feed view cards from Reader, filled on view

**Files:**
- Modify: `page/lib/article-card.ts` (add `authorPortrait(html, author)` mirroring the Rust rule), `tests/unit/article-card.test.ts`
- Modify: `page/pages/ArticlesPage.tsx` (list param `reader_preview`, row fields, `useReaderFill`, card preview order, `onVisible`)

**Interfaces:**
- Consumes: Task 1 row fields `reader_excerpt`, `reader_image`, `author_image`; method `@rightplace/rss-feed.fetchReaderContent` (returns `content_html`).
- Produces: `RssArticle.readerExcerpt: string | null`, `readerImage: string | null`; `function useReaderFill(ctx: AppletCtx, enabled: boolean): { previews: Record<string, ReaderPreview>; request: (article: RssArticle) => void }` with `interface ReaderPreview { excerpt: string; image: string | null; authorImage: string | null }`.

- [ ] **Step 1: Write failing test** `authorPortrait` (same cases as the Rust test) in `tests/unit/article-card.test.ts`; run, fail; implement; pass.
- [ ] **Step 2:** List request sends `reader_preview: true` in Feed view; map the new fields.
- [ ] **Step 3:** `useReaderFill`: queue of article ids, at most 2 in flight, a `Set` of tried ids (per mount), skip articles without `link` or with `readerExcerpt`; on success compute `{ excerpt: cardExcerpt(html after stripping the leading <h1>/<address>), image: firstImageSrc(non-portrait), authorImage: authorPortrait(html, author) }`; failures are remembered as tried and ignored.
- [ ] **Step 4:** `ArticleCard` gets `onVisible` (IntersectionObserver, threshold 0.1, fires once) and calls `request(article)`; preview order: summary → `previews[id]`/`readerExcerpt` → RSS excerpt; image: `previews[id].image ?? readerImage ?? RSS first image`; portrait: `previews[id].authorImage ?? authorImage`.
- [ ] **Step 5: Run** typecheck and vitest.
- [ ] **Step 6: Commit** — "RSS Feed view: Reader previews, filled as cards come into view".

### Task 4: Actual flow on Internal

- [ ] **Step 1:** `"$RPRP" app build --dir ../rightplace-applets/rss-feed` → `ok: true`.
- [ ] **Step 2:** Refresh "AI | The Verge": result `readerKept` > 0; new cards show Reader previews.
- [ ] **Step 3:** Scroll older cards: they switch to Reader previews once; no repeated requests for the same card (check `rprp app logs`).
- [ ] **Step 4:** Open an article: Reader shows with no RSS/Reader tabs; an article whose page fails shows the RSS text and the fallback line; Summary in the preferred language shows.
- [ ] **Step 5:** Update `skills/enrich-rss-article.md` and `applet.json` `agent_instruction` only if their source wording no longer matches; commit; report verified and unverified parts.
