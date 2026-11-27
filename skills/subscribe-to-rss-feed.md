# Subscribe to a New RSS Feed

Add a single RSS / Atom feed to an existing RSS resource via `@rightplace/rss-feed.addFeed`. Handles already-subscribed dedupe (`FEED_ALREADY_EXISTS`), optionally drops the new subscription into a category, and triggers the initial article fetch automatically. Confirms the resolved feed title back to the user — never silent-adds.

## When to use this skill

- The user pastes a URL and says "subscribe me to this" / "follow this blog" / "add this feed".
- The user names a publication ("subscribe me to Hacker News RSS") and you've located the feed URL.
- A migration / setup flow needs to add one feed at a time (for bulk OPML imports use `import-opml-subscriptions` instead — `addFeed` in a loop bypasses the OPML primitive's dedupe + category mapping).
- The user wants to subscribe AND drop the new feed into an existing category in one shot.

## Steps

1. **Locate the resource.** Require `resourceId` (uuid). If the user didn't supply one, ask "which RSS resource". Multiple RSS resources are common (one per project / topic). Don't auto-pick.

2. **Resolve the feed URL.** If the user gave a homepage URL rather than a feed URL, do NOT guess `/feed.xml` / `/rss` paths blindly — confirm with the user or use a feed-discovery primitive if available. The URL passed to `addFeed` must be the actual feed endpoint.

3. **Resolve `category_id` (optional).** If the user mentioned a category by name ("add it to my Tech category"), call `@rightplace/rss-feed.listCategories` with `{ resourceId }` and match by `name` (case-insensitive). If no match, ask the user whether to create one (delegates to `organize-feeds-into-categories`) or pass `category_id: null`. If the user didn't mention a category, pass `category_id: null` — don't pick one unilaterally.

4. **Call `addFeed`.** `@rightplace/rss-feed.addFeed` with `{ resourceId, url, category_id }`. Returns the freshly-inserted Feed row (id, title, site_url, description, favicon_data, category_id, fetch_interval_secs, last_fetched_at, last_error, article_count, unread_count, is_muted, created_at, updated_at). The hook fetches the feed body, parses `<title>`, and seeds the initial article batch in the same call — no separate `fetchFeed` follow-up needed.

5. **Handle `FEED_ALREADY_EXISTS`.** If the call throws this typed error (`details.url`), tell the user "you're already subscribed to <url>". Do NOT loop / retry / pick a different URL — duplicate subscription is the user's signal to choose an existing feed, not to add a near-duplicate.

6. **Handle other failures.** If `ctx.sdk.http` rejects (network down, 404, timeout), the inserted row is rolled back before `addFeed` returns — the user's subscription list is unchanged. Surface the error message to the user; suggest checking the URL.

7. **Confirm back.** Echo the resolved feed `title` + `article_count` ("Subscribed to <title> — fetched N articles"). The activity log records this automatically (the hook calls `events.emit("activity.log", ...)` for you), but the chat-side confirmation is on you.

## Constraints

- One feed per call. For bulk subscription use `import-opml-subscriptions`. Never loop `addFeed` over a long URL list — each call hits the network and writes a row; OPML's `feeds_skipped` dedupe is the right primitive.
- Never pick a `category_id` the user didn't ask for. Default to `null` (uncategorized) when in doubt.
- Don't call `@rightplace/rss-feed.fetchFeed` after a successful `addFeed`. The initial fetch happens inside `addFeed`. A second fetch is wasted bandwidth + double-counts in the activity log.
- The feed `title` returned by `addFeed` comes from the upstream `<title>` element. Do NOT rename it via `@rightplace/rss-feed.updateFeed` unless the user explicitly asks — the upstream title is the canonical display name.
- If the network fetch succeeded but RSS parsing partially failed, the row is created with `last_error` set and the article fetch may be empty / partial. Tell the user "subscribed but the feed parsed with errors — will retry on next refresh", do NOT delete + re-add as a workaround.
- `addFeed` is `runIn: "frontend"` + `permission: "rss:write"`. The host enforces both; the agent doesn't need to verify scope, but should expect a permission error if the resource's permission grant for `rss:write` was revoked.
