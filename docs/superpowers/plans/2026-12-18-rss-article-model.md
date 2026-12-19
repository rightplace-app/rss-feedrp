# RSS Article Model Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One canonical body per article, translations written by block segments, settings shared live across an Applet's pages through a general SDK helper, and list cards that show the preferred language when any summary or translation exists.

**Architecture:** The SDK gains `createSharedSetting` / `useSharedSetting` (own applet-state key + an Applet event every page hears, Core window and paired browser). The RSS backend resolves one canonical body (kept Reader, else RSS), binds every write to it without a `source` argument, serves block segments and rebuilds translated HTML from them; the list adds a translation excerpt. The page reads Preferred language through the helper and uses the P4 card order. Docs Appearance moves to the same helper.

**Tech Stack:** TypeScript SDK (`apps/rightplace-applet-sdk/src/v2`, vitest), Rust Wasm backend (`rss-feed/backend/src`), React page, `rprp app build` on Internal.

**Spec:** `docs/superpowers/specs/2026-12-18-rss-article-model-design.md` (approved 2026-12-18)

## Global Constraints

- No new table or column (memory: new persistent formats need the owner); reuse `article_summaries`, `article_translations`, `article_stats`, `article_reader_content` and applet state rows.
- Released data stays readable (rule 36): 0.6.x rows saved for `rss` or `reader` are read as fallbacks; nothing is deleted or rewritten in place.
- Agents never choose a source (owner, P1). Segments are block-level (P2). Card order: preferred summary → preferred translation start → original (P4).
- The SDK helper is general and Applet-agnostic (rules 38, 69); Core UI is built only by HQ (rule 79); the SDK ships in Core's kit, so the SDK change needs a Core UI build before Applets can rely on it.
- Think Linux/Windows: every new call must tolerate refused methods and a missing pane browser (memory `think-linux-when-coding`); no `= []` defaults in dependency lists.

## Review Focus

- A setting changed in the Language page while a list page is open in Core's window and another in the paired browser: both update without reload, and neither writes the old value back.
- An article whose Reader extraction appears after a summary was saved for its RSS text: the old summary still shows (fallback) until a new one is written for the canonical body.
- A translation write whose segments omit some ids or add unknown ids: refused with the missing and unknown ids named; nothing saved.
- A segment containing markup (`<b>`, `<a>`): the agent's text is inserted as text, never as HTML (no injection into the reader view).
- Linux (methods refused): the list and the Language page render without loops when every RSS method fails.

---

### Task 1: SDK shared setting

**Files:**
- Create: `apps/rightplace-applet-sdk/src/v2/shared-setting.ts`
- Modify: `apps/rightplace-applet-sdk/src/v2/index.ts` (export), `apps/rightplace-applet-sdk/API.md` (§6.1 entry)
- Test: `apps/rightplace-applet-sdk/src/v2/shared-setting.test.ts`

**Interfaces:**
- Produces: `createSharedSetting<T>(ctx: AppletCtx, opts: { appletId: string; name: string; fallback: T; parse?: (raw: unknown) => T }): { get(): Promise<T>; set(value: T): Promise<void>; subscribe(cb: (value: T) => void): () => void }`. Storage: `ctx.sdk.appletState` row with `scopeKey = "shared-setting:" + name` and empty place/pane/tab/project ids, plus `resourceId` when `ctx.resourceId` is set (per-Resource settings). Change event: `${appletId}.sharedSettingChanged` with `{ name, resourceId, value }`, emitted after the write; listeners filter by `name` and `resourceId`.
- Produces: `useSharedSetting<T>(ctx, opts): [value: T, set: (value: T) => Promise<void>, loaded: boolean]` (React).

- [ ] **Step 1: Write failing tests**: `set` writes the row then emits once; a second "page" (fake ctx on the same bus) hears the value through `subscribe`; another `name` or `resourceId` is not delivered; `get` returns `fallback` when the row is missing or unparsable; methods refused (`appletState.get` rejects) → `get` resolves `fallback`, `useSharedSetting` renders without loops (render-count test as in rss-feed `use-collapsed-categories.test.tsx`).
- [ ] **Step 2: Run** `pnpm -F @rightplace/applet-sdk exec vitest run src/v2/shared-setting.test.ts` — fails.
- [ ] **Step 3: Implement**, export, document in API.md.
- [ ] **Step 4: Run** the test file and the SDK type check — pass.
- [ ] **Step 5: Commit, push, send `CORE UI REQUEST (Core UI build): SDK shared setting` to HQ** (the kit's SDK comes from Core UI).

### Task 2: RSS canonical body (backend)

**Files:** `backend/src/insights.rs`, `backend/src/lib.rs` (tests), `applet.json` (method schemas)

**Interfaces:**
- Produces: `fn canonical(db, article) -> Canonical { source: "reader"|"rss", html: String, hash: String }` — kept Reader extraction when present, else the RSS text. New hash for new writes: SHA-256 of `["body", source, link, title, html]` (the body itself, so a new extraction marks old insights stale).
- `getArticleContent`, `setArticleSummary`, `setArticleTranslation`, `setArticleStats`, `getArticleInsights`, `deleteArticleInsights`: `source` no longer required and ignored when present (removed from schemas); writes bind to `canonical().hash` and are stored under `canonical().source`.
- Reads (`getArticleInsights`, list summaries/titles): rows matching the canonical body first; then, per language, the 0.6.x rows of either source whose legacy identity hash (`source_hash`) still matches (fallback, P1 compatibility).

- [ ] **Step 1: Failing tests**: write without `source` goes to `reader` when a Reader extraction is kept, else `rss`; a changed Reader extraction makes the earlier summary not current (new hash) but the legacy fallback still returns a 0.6.x summary; `source` given as `rss` while Reader is kept is ignored (written to reader).
- [ ] **Step 2–4:** run (`cargo test --manifest-path backend/Cargo.toml`), implement, pass with no warnings (rule 53).
- [ ] **Step 5: Commit.**

### Task 3: Block segments and segment translations (backend)

**Files:** `backend/src/reader.rs` (segmenter/rebuild over its existing parser), `backend/src/insights.rs`, `applet.json`, tests

**Interfaces:**
- Produces: `getArticleSegments({ article_id }) -> { content_hash, title, segments: [{ id: "s1", kind: "heading"|"paragraph"|"item"|"caption"|"alt", text }] }` from the canonical body; ids are stable for a given body.
- `setArticleTranslation({ article_id, content_hash, language, title, segments: { [id]: text } })`: every id required, no unknown id; the backend rebuilds the canonical HTML with each block's text replaced (text escaped, never parsed as HTML), `alt` replaced in place, images/links/order untouched; stores the result as `content_html`. `content_html` input is refused with a message pointing to segments.

- [ ] **Step 1: Failing tests**: round trip keeps `<img>` count, `href`s and block order; missing/unknown ids refused with names; `<b>x</b>` in a segment appears escaped; an `<h1>` title stays single; RSS body with a leading `<figure>` keeps it.
- [ ] **Step 2–5:** run, implement, pass, commit.

### Task 4: List translation excerpt and P4 order (backend + page)

**Files:** `backend/src/insights.rs` (`attach_summaries` adds `translated_excerpt` from the matching translation's `content_html`, 600 chars via `reader::reader_preview`), `applet.json`, `page/pages/ArticlesPage.tsx` (`RssArticle.translatedExcerpt`; card body `summary ?? translatedExcerpt ?? filled/reader excerpt ?? RSS excerpt`).

- [ ] Failing backend test (translation without summary → `translated_excerpt` set), implement, page wiring, typecheck, vitest, commit.

### Task 5: RSS page on the shared setting

**Files:** `page/pages/SettingsPage.tsx`, `page/pages/ArticlesPage.tsx`, `page/components/ArticleReadingPane.tsx`, `page/state/atoms.ts`, `page/state/use-rss-applet-state.ts`

- Preferred language read/written with `useSharedSetting(ctx, { appletId: "@rightplace/rss-feed", name: "preferredLanguage", fallback: null })`; `preferredLanguageAtom` leaves the page snapshot. Compatibility: when the shared row is missing, take the value from the old snapshot once (0.6.x users) and write it to the shared row.
- Declare `@rightplace/rss-feed.sharedSettingChanged` in `applet.json` `events.publishes`.
- [ ] Unit test for the migration-once rule; typecheck; vitest; commit.

### Task 6: Docs Appearance on the shared setting

> **Dropped (owner, 2026-12-18).** Docs Appearance is already one Applet-wide row with live change events (Docs 0.14.6), so it never had the stale-snapshot or per-Resource defect; the move would be a tidy-up only.

**Files (Docs repo, its own uncommitted work belongs to another session; stage only these):** `page/docs-editor/lib/content-width.ts`, `markdown-text-size.ts`, `editor-background.ts`, `appearance-sync.ts`, `applet.json`.

- Each Appearance value becomes a shared setting (`contentWidth`, `markdownTextSize`, `editorBackground`), the window/relay/event sync is replaced by the helper; old applet-state keys are read once as fallback.
- [ ] Tests updated; typecheck; commit.

### Task 7: Skill, release and actual flow

- [ ] Rewrite `skills/enrich-rss-article.md`: no `source`; translations through `getArticleSegments` → `setArticleTranslation` with segments.
- [ ] After HQ's Core UI build with Task 1: build both Applets on Internal (`rprp app build`), then check: Language change updates an open list in Core's window and in the paired browser without reload; Meta article shows Korean; a new agent translation keeps the picture; cards follow P4. Then release RSS and Docs from clean clones, raise the Channel on the owner's word.
- [ ] Linux: not testable here; say "not tested on Linux".
