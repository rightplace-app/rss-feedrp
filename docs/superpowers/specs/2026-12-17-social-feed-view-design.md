# RSS article list: social feed view

Date: 2026-12-17. Status: proposed (short design, small change).

## Intent

The article list today reads like an email inbox: one compact row per article. The owner wants a
second list view in the style of X or Threads: a centered column of cards, each with the title and,
below it, the saved summary when one exists, otherwise the start of the article. A toggle switches
between the two views. The reading pane on the right stays as it is.

## Goals

- A list view toggle with two values: Inbox (today's list) and Feed (cards).
- A Feed card shows: feed name and relative date, the title, then the body text clamped to at most
  five lines.
- Body text of a card: the saved summary in the reader's chosen summary language; when there is
  none, the plain-text start of the article (RSS content, else description).
- Clicking a card selects the article and opens it in the right reading pane, exactly as a row does
  in Inbox. Read/unread and starred states look and behave as they do in Inbox.
- The chosen view persists for the Resource (applet state), across reopen.

## Non-goals

- No change to the reading pane, the Summary/Stats views or the RSS/Reader modes.
- No new summary generation: the card only shows summaries already saved.
- No infinite-scroll redesign: paging stays as the list does it today.

## Anti-goals

- A card that first shows the article start and then swaps to the summary (flicker). The summary
  arrives with the list, in one call.
- A card showing a summary saved for older content: a summary counts only when its `content_hash`
  matches the current content of its source, the same rule `getArticleInsights` applies.

## Approaches

- **A. Summary joined into the list query (chosen by the owner).** `listArticles` and
  `listArticlesByTag` take an optional `summary_language`; when present, each returned row carries
  `summary` (string or null). One call, no flicker. Costs a change in the Applet's own Rust module
  (`backend/src/lib.rs`, `insights.rs`) and its tests; no Core change.
- B. Each visible card calls `getArticleInsights`. No backend change, but N calls and a visible swap
  from excerpt to summary. Rejected: it brings back the flicker just fixed.
- Excerpt only, no summary. Rejected: the owner asked for the summary.

## Decided

- Toggle: a two-icon segmented toggle (Inbox / Feed) in the article-list toolbar, next to the
  All / Unread / Starred filter, in both the wide and the narrow toolbar.
- Five-line clamp for the card body; the right reading pane stays.
- Summary language: the language chosen in the Summary tab (the persisted reading memory
  `summaryLanguage`, shared across articles since the 2026-12-17 fix). When it is unset or Original,
  the card shows the article start.
- Source preference when both exist: the `rss` summary, then the `reader` summary.

## Builder's calls (proposals, to be confirmed in review)

- A small first image of the article in the card (owner may drop it).
- Plain-text extraction of the article start (strip tags, collapse whitespace) done in the page.
- How the hash check is done in the list query (compute the `rss` hash per row in Rust as
  `article_source` does; join the kept Reader content for `reader`).
- BEM classes `comp-rss-articles__feed`, `comp-rss-articles__card`, `__card-title`,
  `__card-body`; `data-rp-*` anchors on each card (rule 32).
- Persisted view value stored as a new applet-state atom next to the existing list atoms.

## Verification

Actual flow on Internal: build the Applet with `rprp app build`, switch to Feed, check cards with
and without a Korean summary, check the five-line clamp, click a card and see the right pane, switch
articles and reopen the Resource to see the view kept.
