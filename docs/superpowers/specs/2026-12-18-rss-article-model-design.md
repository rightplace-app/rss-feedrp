# RSS: one article body, structure-safe translations, live settings

Date: 2026-12-18. Status: approved (owner, 2026-12-18); all four decisions made below. The update-button test is deferred by the owner.

## Why

On 2026-12-18 the owner asked whether today's RSS defects are code mistakes or structural. They
are structural: each was patched in the page, but the patches treat symptoms of four model
mismatches. This design removes the mismatches.

## Defects seen on 2026-12-18 and their cause (evidence)

| Defect | Evidence | Structural cause |
|---|---|---|
| Summary tab blank in Reader mode | summaries saved for `rss` only; pane read the shown source | S1 |
| Korean translation missing from the language list (Meta data-center article) | `getArticleInsights`: `ko` translation under `rss`, none under `reader`; pane offered the shown source only | S1 |
| Translations cover only the feed excerpt | saved `ko` body is the RSS text, ends with "…" | S1 |
| A Reader translation stays "current" after the publisher page changed | `source_hash` hashes link, title and the RSS text for both sources | S1 |
| Translation lost the article's picture; title shown twice | saved `ko` body has 0 `<img>` (source has 1); agents rewrite whole HTML | S2 |
| List stays English after Preferred language = Korean | backend returns `ko` summaries for 10 of 11 Verge articles when asked; the store row `rss:<resource>` holds `preferredLanguage: "ko"`; the open list page hydrated before the change and never re-reads it | S3 |
| (latent) the setting can be erased | applet state is one JSON snapshot per key (`snapshotAppletState`); the list page and the Language page each write the whole snapshot, so the list page's next save writes its stale `preferredLanguage` back | S3 |
| Card English although a Korean translation exists ("Anthropic wants scientists…": `ko` title, no `ko` summary) | card text = summary, else original excerpt; translations are never used | S4 |
| Docs Appearance not live in the website view (fixed in Docs 0.14.6) | change reached Core's window only | S3 (same class) |

- **S1 Two bodies, one article.** Insights are keyed by `(article, source, content_hash)` with `source ∈ {rss, reader}`, and every tool asks for a source. The product shows one article (Reader first, RSS fallback, since 0.6.0).
- **S2 Translation = whole HTML copy.** Structure is preserved only if the agent is careful. The image check added in `59daf17` is a guard, not a fix (links, tables, order can still change).
- **S3 Settings live in the page's state snapshot.** Two frames own the same snapshot key; there is no change notification and the last writer wins.
- **S4 The card ignores translations** of the preferred language.

## Proposal

**P1 One canonical body.** The article body is the kept Reader extraction when there is one, else the RSS text. Insights are stored per article with `body_hash` = hash of that body (so a changed publisher page or a new extraction marks old insights stale). Tools drop `source`: `getArticleContent` returns the canonical body and its hash; writes bind to that hash. Released data (0.6.x users) is kept: reads fall back to the old `rss`/`reader` rows (reader first) until an insight is written for the canonical body; nothing is deleted (rule 36).

**P2 Translations by segments.** `getArticleSegments` returns the canonical body's text segments (block-level: headings, paragraphs, list items, captions, image alt) with ids; `setArticleTranslation` takes `{ title, segments: { id: text } }` and the backend builds the translated HTML from the source structure. Images, links, tables and order are kept by construction; the title appears once. Old full-HTML translations are still read.

**P3 Settings outside the page snapshot.** Preferred language (and later settings) move to their own state key, written only by the Language page, and announced with an Applet event (`@rightplace/rss-feed.settingsChanged`) that every page of the Applet hears (Core window and paired browser). The list and the pane read it and re-read on the event; the page snapshot no longer holds settings, so no frame can write a stale value back.

**P4 Card language order.** Title: preferred translation title, else original. Text: preferred-language summary, else the start of the preferred-language translation, else the original excerpt (Reader, then RSS).

## Open decisions (owner)

1. ~~P1 source choice~~ **Decided (owner, 2026-12-18): the canonical body only.** Agents never choose a source; every write binds to the canonical body (Reader when kept, else RSS). Saved 0.6.x insights keep being read.
2. ~~P2 segment size~~ **Decided (owner, 2026-12-18): block-level** (heading, paragraph, list item, caption, image alt each one segment).
3. ~~P3 scope~~ **Decided (owner, 2026-12-18): a general SDK helper** ("shared setting": own key + change event that every page of the Applet hears, Core window and paired browser), used by RSS Preferred language, Docs Appearance and future Applet settings. Needs a Core UI build (rule 79).
4. ~~P4 card order~~ **Decided (owner, 2026-12-18): the order above** (preferred-language summary, then the start of the preferred-language translation, then the original).

## Not in scope

The Linux sandbox (its own session), Core changes beyond what P3's general helper may need.
