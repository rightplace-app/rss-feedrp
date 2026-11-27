# Classify Articles With Tags

Apply tags to articles via `@rightplace/rss-feed.tagArticle` (single, with optional color) or `@rightplace/rss-feed.bulkTag` (many at once — currently a stub). Tags are name-based: passing an existing tag name reuses the tag, a new name creates one. Color is optional and overwrites on each call when supplied.

## When to use this skill

- The user says "tag this article <name>" / "label this with topic:ai" / "categorize this under news".
- The user asks to bulk-tag a set of articles ("tag everything in this search result with ai").
- The user asks to remove a tag from an article ("untag this").
- A classification agent is auto-labelling articles after `search-articles-across-feeds`.

## Steps

### Single-article tag

1. **Resolve `article_id`.** Confirm with the user if not already explicit.

2. **Decide tag name + optional color.** Tag names are case-sensitive. If the user said "tag this AI" and an existing tag is "ai", clarify ("did you mean the existing 'ai' tag, or create a new 'AI' tag?"). Color is `#rrggbb` hex (e.g., `#06b6d4`). Omit `color` to leave existing tag color unchanged; pass `null` is treated the same as omit.

3. **Call `tagArticle`.** `@rightplace/rss-feed.tagArticle` with `{ resourceId, article_id, tag_name, color }`. Returns `{ tag_id }`. The hook is idempotent — tagging an article that already has the tag is a no-op (`INSERT OR IGNORE` on the `(article_id, tag_id)` PK).

4. **Confirm.** "Tagged <article title> with <tag_name>".

### Bulk tag (many articles, one tag)

1. **Resolve the article id list.** Usually the result of `searchArticles` or `listArticles`.

2. **Get explicit confirmation.** Bulk writes are gated `defaultEnabled: false`. Show the user the count + sample of titles before calling: "About to tag 23 articles with 'ai'. Confirm?"

3. **Call `bulkTag`.** `@rightplace/rss-feed.bulkTag` with `{ resource_id, article_ids, tag, action: "add" }`. If `{ ok: false, error: "not_implemented" }` — the bulk primitive is not wired today. Tell the user "bulk-tag isn't wired in this build". Do NOT loop `tagArticle` per-article as a workaround at scale (>10 items) — the bulk hook is the contract. For ≤10, looping is acceptable; warn the user once.

4. **Confirm.** "Tagged N articles with <tag>" using the returned `updated` count.

### Untag

1. **Resolve `article_id` + `tag_id`.** Use `@rightplace/rss-feed.listArticleTags` with `{ resourceId, article_id }` to look up the tag id from a tag name on a specific article.

2. **Call `untagArticle`.** `@rightplace/rss-feed.untagArticle` with `{ resourceId, article_id, tag_id }`. Returns `{ ok: true }`. No event. The tag itself is not deleted — only the (article, tag) link.

3. **Confirm.** "Removed <tag_name> from <article title>".

### Inspect tags on an article

- `@rightplace/rss-feed.listArticleTags` with `{ resourceId, article_id }` → `[{ id, name, color }]` ordered by name.

## Constraints

- `tagArticle` upserts the tag by NAME. Calling it with a new name creates a tag silently — no separate "create tag" step needed. Be careful with typos: "ai" and "AI" are two tags.
- Passing `color` overwrites the tag's existing color across all articles using that tag. If the user wants to recolor "ai" globally, this is the intended path; if they only meant to set the color on a single article, that is NOT possible — color is per-tag, not per-(article,tag).
- `bulkTag` is a stub. Don't promise it works. The fallback (loop `tagArticle`) is acceptable for small batches but not as a workaround for hundreds of articles.
- `bulkTag` and `bulkMarkRead` are guarded `safety: write`, `kind: setter`, `defaultEnabled: false`. The user must opt in via the hook config modal in the app — if they haven't, the call may be blocked at the host. Surface that error clearly.
- Don't chain `untagArticle` to "clean up unused tags". For tag-taxonomy cleanup (delete a tag entirely, rename a tag) use `manage-tag-taxonomy`.
- Activity log is silent for tag operations (Q9 policy). Don't add manual `@rightplace/git.log` emissions.
