# Audit Feed Health and Surface Dead Subscriptions

Run `@rightplace/rss-feed.feedHealth` across the resource to flag broken feeds (`last_error` set, `days_since_last_article` high, `articles_per_day_avg` near zero). Reports findings — never removes feeds without explicit user confirmation via `@rightplace/rss-feed.removeFeed`.

## When to use this skill

- The user asks "which of my feeds are broken / stale / dead?"
- The user is cleaning up a long-running RSS resource and wants a list of removal candidates.
- A periodic maintenance run wants to surface unhealthy feeds for review.

## Steps

1. **Locate the resource.** If the user didn't pass `resource_id`, ask. Don't guess.

2. **Pull health data.** Call `@rightplace/rss-feed:@rightplace/rss-feed.feedHealth` with `{ resource_id, feed_id: null }`. Returns `{ feeds: [{ feed_id, title, last_fetched_at, last_error, error_count_30d, articles_per_day_avg, days_since_last_article }] }`. If `{ ok: false, error: "not_implemented" }`, fall back to step 2a.

   2a. **Fallback.** Call `@rightplace/rss-feed.listFeeds` and surface only the rows that already carry `last_error` or `unread_count: 0` with no recent fetches. This is a degraded view — tell the user "the health roll-up isn't wired yet, so I'm reporting from feed metadata only".

3. **Classify each feed.** Bucket as:
   - **Broken** — `last_error` is set AND `error_count_30d >= 3`. Strong signal the URL is dead or the feed format changed.
   - **Stale** — `days_since_last_article >= 90` AND `articles_per_day_avg < 0.05`. Publisher likely abandoned.
   - **Quiet** — `days_since_last_article >= 30` but `articles_per_day_avg > 0.05` historically. Might just be a slow blog.
   - **Healthy** — everything else.

4. **Report findings.** Surface broken + stale lists with title + the diagnostic that classified them. Do NOT paste `last_error` blindly — error strings can leak URLs / tokens; show a short sanitised summary.

5. **Offer next steps — never act unilaterally.** Ask: "Remove the broken feeds? Mute the quiet ones? Leave it?" Only on explicit confirmation, call `@rightplace/rss-feed.removeFeed` per feed_id (one call each — there is no bulk-remove hook in v2). RightPlace asks the user each time: the call answers `approval_required`, nothing is deleted yet, and after their yes RightPlace runs it. Do not repeat the call. For mute, call `@rightplace/rss-feed.setMuted` with `{ feed_id, muted: true }`.

## Constraints

- Read-first. Never call `@rightplace/rss-feed.removeFeed` or `@rightplace/rss-feed.setMuted` without an explicit user instruction that names the feed(s) or the bucket(s) to act on.
- Don't echo `last_error` verbatim — it may include credential-bearing URLs. Truncate / sanitise.
- This skill operates on one resource at a time. Don't iterate across resources without the user asking.
- If `@rightplace/rss-feed.feedHealth` is unavailable AND `@rightplace/rss-feed.listFeeds` lacks the diagnostic columns the user wants, tell them the audit is degraded — don't fabricate per-feed metrics.
