# Refresh Feeds and Fetch New Articles

Trigger a fresh poll against one feed (`@rightplace/rss-feed.fetchFeed`) or every unmuted feed (`@rightplace/rss-feed.fetchAll`) in the resource. Reports new article counts. Mute / unmute feeds via `@rightplace/rss-feed.setMuted` to control which feeds participate in `fetchAll`. Background scheduling is host-managed — this skill is for explicit user-driven refresh, not for setting up cron.

## When to use this skill

- The user says "refresh my feeds" / "check for new articles" / "sync now" / "pull updates".
- The user named a specific feed ("re-fetch the Hacker News feed") for targeted refresh.
- The user wants to mute a noisy feed temporarily ("don't pull from X anymore but keep it subscribed").
- A pre-briefing flow needs to ensure the article store is current before triage.

## Steps

### Refresh one feed

1. **Resolve `feed_id`.** Match by URL or title via `@rightplace/rss-feed.listFeeds`.

2. **Call `fetchFeed`.** `@rightplace/rss-feed.fetchFeed` with `{ resourceId, feed_id }`. Timeout is 60s. Returns `{ inserted, failed? }`. `inserted` = new article count; `failed` (optional string) = error message if the upstream parse failed mid-way.

3. **Report.** "Fetched <feed title>: <inserted> new articles" + the `failed` message if present. The hook stamps `feeds.last_error` on failure — the next `listFeeds` will reflect it.

### Refresh all unmuted feeds

1. **Locate `resourceId`.** Don't auto-pick.

2. **Call `fetchAll`.** `@rightplace/rss-feed.fetchAll` with `{ resourceId }`. Timeout is 0 (unbounded — long-running batch; abort respected via `ctx.signal`). Returns `{ feedsFetched }`. Iterates `where { is_muted: false }` and calls `fetchAndStoreArticles` per feed; per-feed errors don't abort the batch.

3. **Report.** "Refreshed <feedsFetched> feeds." The user can drill in per-feed via `listFeeds` to see new `last_fetched_at` / `last_error` / `article_count`.

4. **Cross-applet event.** Each successful per-feed fetch emits `@rightplace/rss-feed.feedUpdated` with `{ feed, newCount }`. Listeners (e.g. notification badges) react. The agent doesn't need to subscribe — fire-and-forget.

### Mute / unmute

1. **Resolve `feed_id`.**

2. **Call `setMuted`.** `@rightplace/rss-feed.setMuted` with `{ resourceId, feed_id, muted: true | false }`. Muted feeds are skipped by `fetchAll` but remain in the subscription list. Returns `{ ok: true }`. No activity log (silent by Q9 policy).

3. **Confirm.** "Muted <feed title> — won't pull on refresh-all" / "Unmuted <feed title>".

### Liveness probe

- `@rightplace/rss-feed.health` with `{}` — no params, no `resourceId`. Returns `{ ok: true, appletId, pid, nodeVersion, serverTs }`. Use to verify the rss-feed sidecar is alive when refresh seems silent. Only run if the user reports "nothing happens when I refresh" — not for routine flows.

## Constraints

- `fetchAll` does NOT take `feed_id` filters beyond mute state. To refresh a subset, loop `fetchFeed` per id and warn the user about per-call overhead (or mute the others temporarily — but un-muting them after is on you).
- `fetchAll`'s 0 timeout means there is no per-call timer — only the abort signal cancels. If the user hits "stop", the in-flight feed completes and the loop breaks at the top of the next iteration. Don't promise instant cancel.
- `fetchFeed` runs `fetchAndStoreArticles` which writes to `articles` and updates `feeds.unread_count`. Do NOT recompute counts manually; the hook handles it.
- Activity log is silent for refresh / mute (Q9 policy — only feed CRUD logs).
- A failed fetch stamps `feeds.last_error` and leaves the row — it does NOT remove the subscription. For dead-feed cleanup → `audit-feed-health`.
- Don't refresh in a tight loop (every minute or faster). The host has its own scheduler; user-initiated refresh is for "check now" intent, not for impersonating a cron.
- `health` is a process probe; don't conflate with `feedHealth` (per-feed dead-link survey, requires `resource_id`, lives in `audit-feed-health`).
