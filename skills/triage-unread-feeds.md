# Triage Unread RSS Feeds Into a Daily Briefing

Build a morning briefing from unread RSS articles via `@rightplace/rss-feed.unreadDigest`, surface up to N items per feed/category, and — only after explicit user approval — batch-mark the noise read using `@rightplace/rss-feed.bulkMarkRead`. Read-first; never auto-marks.

## When to use this skill

- The user asks for "what's new in my feeds" / "summarise my unread RSS" / "give me a morning briefing".
- The user has triaged the briefing and explicitly asks to mark the older / less-interesting items read.
- Pre-flight check before recommending a long-form summary — surface counts first, expand on request.

## Steps

1. **Locate the RSS resource.** If the user passed a `resource_id`, use it. Otherwise tell the user "tell me which RSS resource" — never auto-pick. Multiple RSS resources are common (one per project / topic).

2. **Fetch the digest.** Call `@rightplace/rss-feed:@rightplace/rss-feed.unreadDigest` with `{ resource_id, group_by: "feed", max_per_group: 5 }`. Returns `{ groups: [{ key, label, unread_count, samples: [...] }] }`. If the response is `{ ok: false, error: "not_implemented" }` the bundle hasn't wired the digest primitive yet — fall back to step 2a.

   2a. **Fallback: per-feed listing.** Call `@rightplace/rss-feed.listFeeds` to enumerate feeds, then `@rightplace/rss-feed.listArticles` with `{ feed_id, is_read: false, limit: 5 }` per feed. Aggregate client-side. Only do this when the digest hook is unavailable; it's slower and burns context.

3. **Render the briefing.** For each group, show: label, unread count, then the samples (title + 1-line snippet + published_at). Order groups by `unread_count desc` so the noisiest feeds surface first. Do NOT paste full article bodies — the user can drill down with `@rightplace/rss-feed.getArticle` on demand.

4. **Optional bulk-mark-read.** If the user says "mark these read" / "clear the noise" — and ONLY then — collect the article ids of every sample they want cleared and call `@rightplace/rss-feed:@rightplace/rss-feed.bulkMarkRead` with `{ resource_id, article_ids, read: true }`. Confirm the count back to the user. Never assume.

## Constraints

- Read-first. Never call `@rightplace/rss-feed.bulkMarkRead`, `@rightplace/rss-feed.markRead`, or `@rightplace/rss-feed.markAllRead` from this skill without an explicit user request that names the article(s).
- Never call `@rightplace/rss-feed.removeFeed` from this skill — that's `audit-feed-health`'s job.
- `@rightplace/rss-feed.unreadDigest` is MCP-only by design; if you're running outside MCP, fall through to the `listArticles` fallback in step 2a.
- Snippets are HTML-stripped on the host side. Do not attempt to "clean up" markup yourself.
- If `@rightplace/rss-feed.bulkMarkRead` returns `{ ok: false, error: "not_implemented" }`, tell the user "bulk mark-read isn't wired in this build yet" — do NOT loop `@rightplace/rss-feed.markRead` per-article as a workaround. The bulk hook is the contract; the per-article hook isn't a substitute path the agent should walk.
