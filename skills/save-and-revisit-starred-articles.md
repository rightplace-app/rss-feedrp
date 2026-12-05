# Save and Revisit Starred Articles

Star (save) an article via `@rightplace/rss-feed.markStarred` so the user can come back to it, and list previously-starred articles via `@rightplace/rss-feed.listArticles` filtered by `is_starred: true`. Star-on emits `@rightplace/rss-feed.articleStarred`; un-star is silent (no event). Activity log is intentionally silent — starring is high-frequency and would flood the stream.

## When to use this skill

- The user says "star this" / "save this for later" / "favorite this article" / "bookmark this".
- The user asks "show my starred articles" / "what did I save?" / "list my favorites".
- The user wants to un-star ("unsave this", "remove from favorites").
- A reading session ends and the user wants to mark a few items to come back to.

## Steps

### Star an article

1. **Resolve `article_id`.** If the user gave a URL or title (not an id), look up via `@rightplace/rss-feed.searchArticles` (stub — fall back to `@rightplace/rss-feed.listArticles` per `search-articles-across-feeds`). Confirm the match before starring.

2. **Call `markStarred`.** `@rightplace/rss-feed.markStarred` with `{ resourceId, article_id, is_starred: true }`. Returns `{ ok: true }`. The hook re-reads the row and emits `@rightplace/rss-feed.articleStarred` with `{ article }` for cross-applet listeners.

3. **Confirm.** Echo "Starred: <title>". Don't paste the article body.

### Un-star

1. **Resolve `article_id`** as above. If the user said "unstar all", instead do a `listArticles` + iterate (see "Constraints").

2. **Call `markStarred` with `is_starred: false`.** No event emitted, no activity log. Confirm "Removed star from <title>".

### List starred articles

1. **Locate `resourceId`.** Don't auto-pick.

2. **Call `listArticles`.** `@rightplace/rss-feed.listArticles` with `{ resourceId, feed_id: null, is_read: null, is_starred: true, search: null, offset: 0, limit: 50 }`. Returns `Article[]` ordered `pub_date desc`.

3. **Render.** Title + feed name (resolve via `listFeeds` cache) + pub_date + 1-line snippet. Group by feed if the list is long.

4. **Pagination.** If 50 results, offer "show more" — re-call with `offset: 50`. Don't auto-page silently.

## Constraints

- `markStarred` is single-article only. For bulk star (e.g., "star everything in this search result"), there is no bulk hook today — iterate per-article and warn the user about the round-trip cost. Don't claim a bulk primitive exists.
- The `is_starred` filter on `listArticles` is tri-state: `true` (starred only), `false` (unstarred only), `null` (no filter). Pass `true` for the "show my starred" intent.
- Combining filters works: `{ is_read: false, is_starred: true }` = starred AND unread. Useful for "what did I save but haven't read yet".
- The `@rightplace/rss-feed.articleStarred` event fires only on the false→true transition. Un-starring is silent by design — don't expect the event on toggle-off.
- Activity log is silent for star/unstar (Q9 policy). Don't emit `@rightplace/git.log` manually — this is intentional, not a gap.
- `listArticles` returns up to 500 with `limit: 500`. Don't exceed unless the user explicitly asked for everything.
- Star is per-resource. Starring an article in resource A does not propagate to a duplicate of the same article in resource B. RSS resources are independent.
