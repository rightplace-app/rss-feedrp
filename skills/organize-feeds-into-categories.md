# Organize Feeds Into Categories

Group existing RSS feeds into categories using `@rightplace/rss-feed.createCategory` + `@rightplace/rss-feed.updateFeed` (to set `category_id`). Read-first — confirms which feeds move where before any write. Categories sort by `sort_order` (asc) and the feed sidebar groups by them.

## When to use this skill

- The user says "group my feeds" / "organize my subscriptions" / "create a Tech category and move these feeds into it".
- The user wants to rename or reorder existing categories.
- A migration / setup flow needs to bucket many feeds at once.
- The user asks to remove a category but keep the feeds (uncategorize them — `category_id` becomes `null` via FK SET NULL).

## Steps

1. **Locate the resource.** Require `resourceId`. Don't auto-pick.

2. **Inventory current state.** Call `@rightplace/rss-feed.listCategories` with `{ resourceId }` and `@rightplace/rss-feed.listFeeds` with `{ resourceId }`. Show the user the existing categories + the (currently uncategorized or wrongly-categorized) feeds.

3. **Confirm the plan.** Before any write, list: categories to create, categories to rename, feeds to reassign (from → to). Ask for explicit approval. Don't bundle creates + reassigns silently.

4. **Create categories.** For each new category, `@rightplace/rss-feed.createCategory` with `{ resourceId, name, sort_order }`. `sort_order` defaults to 0 — set it explicitly when the user wants ordering ("Tech first, then Politics, then News"). Capture the returned `id` for use in step 5.

5. **Reassign feeds.** For each feed move, `@rightplace/rss-feed.updateFeed` with `{ resourceId, feed_id, category_id }`. Pass `category_id: null` to uncategorize. `category_id` is the only field that needs to change — omit `title` / `fetch_interval_secs` so the existing values stay.

6. **Rename / reorder existing categories.** `@rightplace/rss-feed.updateCategory` with `{ resourceId, id, name, sort_order }`. Either field optional. Reordering = update `sort_order`; the sidebar re-sorts on next list.

7. **Delete a category (keep feeds).** `@rightplace/rss-feed.deleteCategory` with `{ resourceId, id }`. RightPlace asks the user each time: the call answers `approval_required`, nothing is deleted yet, and after their yes RightPlace runs it. Do not repeat the call. The FK is `ON DELETE SET NULL` on `feeds.category_id`, so the feeds drop into the uncategorized bucket — they are NOT removed. Tell the user "category deleted; N feeds are now uncategorized".

## Constraints

- Category names are not unique-enforced by the schema, but creating two categories with the same display name confuses the user. Warn before creating a duplicate.
- `deleteCategory` does NOT cascade to feeds. Don't tell the user "this will delete the feeds" — that's wrong. To remove feeds use `@rightplace/rss-feed.removeFeed` per feed (skill: `audit-feed-health` covers cleanup).
- Reassign happens one `updateFeed` call per feed — there is no bulk reassign. For >20 feeds, confirm the batch with the user explicitly ("about to move 30 feeds, OK?") before iterating.
- Don't change a feed's `title` while reassigning. The feed title is the upstream `<title>` and changing it would diverge from the publisher's branding. Title edits are a separate user request.
- `sort_order` is an `int` — negative values work, ties break by insertion order. Don't assume a stable secondary sort.
