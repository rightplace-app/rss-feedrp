# Manage Tag Taxonomy (Rename, Recolor, Delete)

Curate the tag set itself — rename via `@rightplace/rss-feed.updateTag`, recolor (globally) via the same, delete entirely via `@rightplace/rss-feed.deleteTag`. List tags + per-tag article counts via `@rightplace/rss-feed.listTagsWithCount`. Read-first — never deletes or renames without explicit user approval. For applying tags to articles use `classify-articles-with-tags`.

## When to use this skill

- The user says "rename tag X to Y" / "change the color of tag <name>" / "delete the <name> tag".
- The user asks "what tags do I have?" / "show me my tags and how many articles use each".
- The user is cleaning up after a misnamed batch ("I tagged everything 'AI' but I want it lowercase").
- A maintenance pass wants to surface unused / sparsely-used tags for pruning.

## Steps

### Inventory

1. **Locate `resourceId`.** Don't auto-pick.

2. **List with counts.** `@rightplace/rss-feed.listTagsWithCount` with `{ resourceId }` returns `[{ id, name, color, article_count }]` ordered by name. Tags with zero articles are EXCLUDED — `listTagsWithCount` filters via `HAVING article_count > 0`. To get truly all tags including unused ones, call `@rightplace/rss-feed.listTags` instead.

3. **Render.** Show name, color swatch (if set), article count. Sort by `article_count desc` if the user asked "most-used tags".

### Rename

1. **Locate the tag id.** Either supplied by the user, or resolve from name via `@rightplace/rss-feed.listTags` (`{ resourceId }` → `[{ id, name, color }]`).

2. **Confirm.** Show "Rename '<old>' to '<new>' — affects <N> articles". Wait for explicit approval.

3. **Call `updateTag`.** `@rightplace/rss-feed.updateTag` with `{ resourceId, tag_id, name }`. Returns `{ ok: true }`. The UNIQUE(name) constraint will throw if the new name conflicts with an existing tag — tell the user "tag '<new>' already exists, use that one and untag/delete the old via `classify-articles-with-tags`".

### Recolor (globally)

1. **Locate the tag id** as above.

2. **Call `updateTag`.** `@rightplace/rss-feed.updateTag` with `{ resourceId, tag_id, color }`. Color is `#rrggbb` hex or `null` to clear. Color is per-tag, not per-(article,tag) — recoloring affects every article carrying the tag.

### Delete

1. **Locate the tag id** as above.

2. **Surface the blast radius.** `listTagsWithCount` already gives `article_count`. Tell the user: "Delete '<name>' — will remove the tag from <N> articles (articles themselves are not deleted)".

3. **Get explicit confirmation.** No "yes" → no delete. Tag deletes are not undoable.

4. **Call `deleteTag`.** `@rightplace/rss-feed.deleteTag` with `{ resourceId, tag_id }`. RightPlace asks the user each time: the call answers `approval_required`, nothing is deleted yet, and after their yes RightPlace runs it. Do not repeat the call. The `article_tags` FK is `ON DELETE CASCADE` — the (article, tag) links drop in the same transaction. The articles themselves remain.

## Constraints

- `listTagsWithCount` hides zero-use tags. If the user is hunting unused tags ("delete every tag nobody uses"), use `listTags` and diff client-side. There is no "list orphan tags" hook.
- `updateTag` rename: name conflicts throw on the UNIQUE(name) index. Don't catch + retry — surface the conflict to the user.
- `updateTag` color: passing `null` clears the color (sets to NULL in DB). Passing `undefined` (omitting) leaves the existing color. Don't conflate.
- `deleteTag` is destructive — no soft delete, no undo. Always confirm with the user explicitly. Don't loop deletes silently across multiple tags without per-tag confirmation OR a single bulk approval ("delete all of: ai, ml, news? yes/no").
- The `article_tags` cascade is automatic but invisible — make sure the user understands that "delete tag" means "remove the tag from N articles", not "delete the articles".
- This skill does NOT untag a single article. For per-article untag use `classify-articles-with-tags`.
- Activity log is silent for tag taxonomy ops (Q9 policy).
