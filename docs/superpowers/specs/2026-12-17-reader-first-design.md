# RSS: Reader first, RSS as the fallback

Date: 2026-12-17. Status: proposed (short design).

## Intent

The reading pane splits RSS content and Reader (the publisher page's extracted article) into two
tabs. The owner wants one reading: Reader first, the RSS content only when Reader is unavailable.
The Feed view cards follow the same rule.

## Goals

- Reading pane: no RSS / Reader toggle. It shows the kept Reader extraction, or extracts it (as
  today); when extraction fails or the article has no address, it shows the RSS content with one
  quiet line saying the page could not be read. Summary and Stats tabs stay.
- Hybrid fill of Reader content:
  - **At fetch:** when a feed fetch stores new articles, the backend extracts Reader content for
    them (existing `fetchReaderContent` path), capped per fetch, failures ignored (the article
    falls back to RSS).
  - **On view:** Feed view cards whose article has no kept Reader content are filled in the
    background while visible (one or two at a time, each article tried once per page session);
    a filled card switches from the RSS preview to the Reader preview.
- Feed view card preview from Reader when kept: plain-text start, first image, author portrait;
  else from RSS (today's behaviour).
- Summaries, translated titles and translations: the `reader` source first, then `rss`.

## Non-goals

- No change to Summary / Stats tabs beyond the source order.
- No re-extraction of articles that already have kept Reader content.

## Anti-goals

- Fetching publisher pages repeatedly for the same article (one attempt per page session; a kept
  result is never fetched again).
- A blank pane while Reader loads or after it fails: the RSS content shows instead.

## Decided

- Hybrid fill (owner): at fetch for new articles, on view for already listed ones.
- RSS tab removed from the pane; RSS is the fallback (owner).

## Builder's calls (to confirm in review)

- Cap of Reader extractions per feed fetch: 10 newest new articles; the rest are filled on view.
- On-view fill: concurrency 2, only in Feed view, only cards rendered in the list.
- The list backend returns `reader_excerpt` (plain text, 600 chars), `reader_image` and
  `author_image` from kept Reader content (one query over the listed ids, as `author_images` does
  today); the page prefers them over the RSS preview.
- Fallback line text: "Showing the feed's text: the page could not be read."
- The per-feed `feedViewModes` atom becomes unused; it is left in the state (no migration).

## Verification

On Internal: refresh a feed and see new cards with Reader previews; scroll older cards and see
them fill; open an article: Reader shows; an article whose page fails shows the RSS text with the
fallback line; Summary in the preferred language still shows.
