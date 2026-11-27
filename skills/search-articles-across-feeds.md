# Search Articles Across Every Feed in a Resource

Find articles by free-text query across all feeds in an RSS resource via `@rightplace/rss-feed.searchArticles`. Returns matches with snippet + feed_id + published_at. Falls back to per-feed `@rightplace/rss-feed.listArticles` paging when the cross-feed primitive is not implemented yet. Use `@rightplace/rss-feed.listArticlesByTag` when the user is browsing by tag rather than free text.

## When to use this skill

- The user asks "find articles about <topic>" / "search my feeds for X" / "any RSS articles mentioning Y?".
- The user is researching across many feeds and wants one ranked list, not per-feed paging.
- A tag-scoped browse ("show articles tagged ai") — use `listArticlesByTag` directly, not search.
- A pre-classification step before `classify-articles-with-tags` ("find ai articles, then tag them").

## Steps

1. **Locate the resource.** Require `resourceId`. Don't auto-pick.

2. **Decide intent: search or tag-browse?** If the user named a tag ("show me everything tagged ai"), call `@rightplace/rss-feed.listArticlesByTag` with `{ resourceId, tag_id, is_read: null, is_starred: null, search: null, offset: 0, limit: 50 }` and skip to step 5. Otherwise treat it as text search and continue.

3. **Try cross-feed search.** Call `@rightplace/rss-feed.searchArticles` with `{ resource_id, query, feed_id: null, category_id: null, tag: null, unread_only: false, starred_only: false, since: null, limit: 50 }`. Returns `{ matches: [{ id, feed_id, title, url, snippet, published_at, unread, starred }], truncated }`. If `{ ok: false, error: "not_implemented" }`, fall to step 4. Otherwise skip to step 5.

4. **Fallback: per-feed listArticles loop.** Call `@rightplace/rss-feed.listFeeds` with `{ resourceId }`, then for each feed call `@rightplace/rss-feed.listArticles` with `{ resourceId, feed_id, is_read: null, is_starred: null, search: <query>, offset: 0, limit: 50 }`. The hook applies LIKE on `title`, `description`, `content_html` — same OR fragment the search primitive will use once wired. Aggregate client-side and sort by `pub_date desc`. Tell the user "cross-feed search isn't wired yet — paging per-feed instead, this may be slow with many feeds". Cap at 10 feeds without explicit user OK; iterating 50+ feeds burns context.

5. **Render results.** Show: title, feed name (resolve via `listFeeds` if not already cached), published date, snippet (1 line). Order by recency. If `truncated` is true (or the per-feed loop hit limits), tell the user there are more — offer to narrow the query or filter (`unread_only: true`, `since: <epoch>`).

6. **Hand off.** If the user wants to mark these read → `triage-unread-feeds`. Tag them → `classify-articles-with-tags`. Star them → `save-and-revisit-starred-articles`.

## Constraints

- `searchArticles` is currently a stub returning `not_implemented`. The fallback path is real but slow. If the user wants serious cross-feed search at scale, tell them the primitive isn't wired and they should wait for the implementation rather than burn time on per-feed paging.
- listArticles.search is per-feed only — it does NOT cross feeds. The fallback in step 4 needs the explicit per-feed loop.
- `listArticlesByTag` is real, not a stub. Prefer it for tag-scoped browsing — it joins `article_tags` server-side, single round-trip.
- `searchArticles.tag` parameter takes a tag NAME. `listArticlesByTag.tag_id` takes a UUID. Don't confuse them. If the user gives a tag name and you need the id, call `@rightplace/rss-feed.listTags` and resolve.
- Snippets returned by `searchArticles` are already HTML-stripped on the host side. The fallback path (`listArticles`) returns `description` raw — sanitise before display if the user is reading it directly.
- Don't auto-mark search results read. Read intent ≠ acknowledge intent.
