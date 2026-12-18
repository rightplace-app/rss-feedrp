# RSS Social Feed View Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a Feed (card) list view next to today's Inbox list, with the saved summary (or the article start) under each title, clamped to five lines.

**Architecture:** The Applet's own Rust backend attaches a `summary` to each listed article when the page passes `summary_language` (one call, hash-checked like `getArticleInsights`). The page keeps a persisted `listView` atom, renders a toggle in both toolbars, and renders `ArticleCard` instead of `ArticleRow` in Feed view. The right reading pane is unchanged.

**Tech Stack:** Rust Wasm backend (`backend/src`, `rp-applet-guest` test op handler), React page (`page/`), `@rightplace/ui`, vitest.

**Spec:** `docs/superpowers/specs/2026-12-17-social-feed-view-design.md`

## Global Constraints

- No Core change; Applet code only (`backend/`, `page/`, `applet.json`, `skills/`).
- Card body: summary in the chosen Summary language, else plain-text article start; CSS clamp of 5 lines.
- A summary counts only when its `content_hash` equals the current hash of its source; prefer `rss`, then `reader`.
- No summary attached when `summary_language` is absent, null or `original`.
- UI rules: `@rightplace/ui` components, BEM classes (`comp-rss-articles__card*`), `data-rp-id/type/label/source` on each card (type `rss.article`), no text-size classes on body text, opacity >= 70, no hover transitions, toolbar height `var(--toolbar-height)`.
- The chosen view persists in applet state (no localStorage).

## Review Focus

- Summary language is Original or unset: cards show the article start, no request error.
- A summary saved for older content (hash mismatch): ignored, card shows the article start.
- Article with no content and no description: card shows title and meta only, no empty gap.
- Excerpt from HTML with entities, scripts, styles and images: decoded plain text, no markup or script text.
- Search and tag lists: cards carry summaries the same as the feed list.

---

### Task 1: Backend attaches summaries to listed articles

**Files:**
- Modify: `backend/src/insights.rs` (extract hash; add `attach_summaries`)
- Modify: `backend/src/lib.rs:690-760` (`list_articles`, `list_articles_by_tag`)
- Modify: `applet.json` (paramsSchema of both list methods: optional `summary_language: string|null`; returnsSchema items: optional `summary: string|null`)
- Test: `backend/src/insights.rs` `#[cfg(test)]` and `backend/src/lib.rs` tests

**Interfaces:**
- Produces: `pub(super) fn source_hash(source: &str, article: &Value) -> String` (same identity JSON and SHA-256 as `article_source` today; `article_source` calls it).
- Produces: `pub(super) fn attach_summaries(db: &Db<'_>, rows: Vec<Value>, language: &str) -> Result<Vec<Value>, MethodError>`; one `SELECT article_id, source, content_hash, summary FROM article_summaries WHERE language = ? AND article_id IN (...)`; sets `row["summary"]` to the `rss` summary whose hash matches, else the matching `reader` one, else `null`.
- Produces: list params `summary_language` (validated by `language_tag`; `null`, missing or `original` means none) and row field `summary`.

- [ ] **Step 1: Write failing tests**
  - `source_hash_matches_article_source`: for a row `{id, link, title, content_html}`, `source_hash("rss", &row)` equals the `content_hash` `get_article_content` returns for `source: "rss"`.
  - `attach_summaries_prefers_matching_rss_then_reader`: op handler returns summary rows `[{a1,rss,<good rss hash>,"R"},{a1,reader,<good reader hash>,"D"},{a2,rss,"stale","X"},{a2,reader,<good reader hash>,"Y"},{a3,...none}]`; expect `a1.summary == "R"`, `a2.summary == "Y"`, `a3.summary == null`.
  - `list_articles_with_original_language_adds_no_summary`: `summary_language: "original"` → no second `dbQuery`, rows have no `summary` key.
  - `list_articles_search_attaches_summaries`: search path with `summary_language: "ko"` issues the summaries query with params starting `["ko", ...ids]`.

- [ ] **Step 2: Run** `cargo test --manifest-path backend/Cargo.toml` — expect the four tests to fail (missing functions).
- [ ] **Step 3: Implement** `source_hash`, `attach_summaries`, and the `summary_language` handling in both list functions (after the rows are read, before return). Skip the query when rows are empty.
- [ ] **Step 4: Run** the same command — all backend tests pass.
- [ ] **Step 5: Commit** `backend/src/insights.rs backend/src/lib.rs applet.json` — "RSS: listArticles returns the saved summary in a chosen language".

### Task 2: Card text helpers

**Files:**
- Create: `page/lib/article-card.ts`
- Test: `tests/unit/article-card.test.ts`

**Interfaces:**
- Produces: `export function cardExcerpt(html: string | null | undefined, maxChars = 600): string` — DOMParser text of the HTML with `script`, `style`, `noscript`, `figure figcaption` removed, whitespace collapsed, trimmed, cut at `maxChars` on a word boundary with `…`.
- Produces: `export function firstImageSrc(html: string | null | undefined): string | null` — `src` of the first `<img>` with an `http(s)` source, else `null`.

- [ ] **Step 1: Write failing tests**: entities decode (`&amp;` → `&`); `<script>x()</script>Hi` → `"Hi"`; `"  a \n\n b "` → `"a b"`; 700-char text → length <= 601 and ends with `…`; `firstImageSrc('<img src="data:x"><img src="https://e/a.jpg">')` → `"https://e/a.jpg"`; `null` inputs → `""` / `null`.
- [ ] **Step 2: Run** `pnpm vitest run tests/unit/article-card.test.ts` — fails.
- [ ] **Step 3: Implement** both functions.
- [ ] **Step 4: Run** again — passes.
- [ ] **Step 5: Commit** — "RSS: card excerpt and image helpers".

### Task 3: Feed view in the page

**Files:**
- Modify: `page/state/atoms.ts` (add `export type ListView = "inbox" | "feed"; export const listViewAtom = atom<ListView>("inbox");`)
- Modify: `page/state/use-rss-applet-state.ts` (register `listView: listViewAtom`)
- Modify: `page/pages/ArticlesPage.tsx` (fetch, toggle in wide toolbar `comp-rss-articles__toolbar` and narrow header, `ArticleCard`, `summary` on `RssArticle`)
- Modify: the `RssArticle` type (add `summary: string | null`) where it is declared
- Modify: `skills/` none; `applet.json` version unchanged (dev link)

**Interfaces:**
- Consumes: Task 1 `summary_language` param and `summary` field; Task 2 `cardExcerpt`, `firstImageSrc`.
- Produces: `function ArticleCard(props: { article: RssArticle; feedName: string; feedFavicon?: string | null; isSelected: boolean; onClick: () => void; onToggleStar: () => void })`.

- [ ] **Step 1:** `readArticles` passes `summary_language` = `savedPosition?.summaryLanguage` when it is set and not `"original"`, only while `listView === "feed"`; add both to the query deps so a language change refetches.
- [ ] **Step 2:** Toggle: `SegmentedToggle<ListView>` with icon options (`List` for Inbox, `LayoutList` or `Rows3` for Feed, titles "Inbox view" / "Feed view"), class `comp-rss-articles__view-toggle`, placed after the filters in both toolbars.
- [ ] **Step 3:** `ArticleCard`: meta line (favicon, feed, relative date) as in `ArticleRow`; title (`font-semibold` when unread, `opacity-70` when read); body `article.summary ?? cardExcerpt(article.contentHtml || article.description)` with `line-clamp-5`, hidden when empty; first image via `RemoteMedia` (`kind="image"`, rounded, max height 160px) when `firstImageSrc` is non-null; star button as in `ArticleRow`; `data-rp-id={article.id} data-rp-type="rss.article" data-rp-label={article.title ?? ""} data-rp-source={resourceId}`.
- [ ] **Step 4:** Render `ArticleCard` instead of `ArticleRow` in both lists (`comp-rss-articles__list`, `comp-rss-articles__narrow-list`) when `listView === "feed"`; wrap cards in `comp-rss-articles__feed` with vertical spacing and a bottom border per card.
- [ ] **Step 5: Run** `pnpm typecheck` and `pnpm test` — pass.
- [ ] **Step 6: Commit** — "RSS: Feed view with summaries in the article list".

### Task 4: Actual flow on Internal

- [ ] **Step 1:** `"$RPRP" app build --dir ../rightplace-applets/rss-feed` → `ok: true`, no diagnostics.
- [ ] **Step 2:** Open the RSS Feed Resource "Gogogo", switch to Feed: Verge cards with a Korean summary show it (Summary language 한국어), others show the article start, five-line clamp, first image.
- [ ] **Step 3:** Click a card: right pane opens the article. Change the Summary language to Original: cards show article starts. Reopen the Resource: Feed view kept.
- [ ] **Step 4:** Record the result in the final report (what was seen, what was not checked).
