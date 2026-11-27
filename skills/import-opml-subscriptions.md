# Import OPML Subscriptions Into the Resource

Import an OPML XML payload via `@rightplace/rss-feed.importOpml`, mapping outline groups to categories. Always confirms the count + sample of feeds with the user before importing; on success, kicks off `@rightplace/rss-feed.fetchAll` to populate articles.

## When to use this skill

- The user is migrating from another RSS reader (Feedly, Inoreader, Reeder, NetNewsWire) and has an OPML export to load.
- The user asks "import this opml" / "subscribe to these feeds in bulk".
- A backup-restore flow returns an OPML string that needs reapplying.

## Steps

1. **Locate the resource.** Require `resource_id`. Don't auto-pick — OPML imports are destructive in spirit (they mass-add subscriptions) and the user must name the target.

2. **Confirm the payload.** Before calling import, show the user a summary derived from the OPML — count of `<outline xmlUrl="...">` entries, the top-level outline groups (which will become categories), and a sample of 5 feed titles + URLs. If the OPML is large or malformed, surface that.

3. **Get explicit go-ahead.** Do not import on implicit confirmation. The user must say "yes import" / "go ahead". A user pasting OPML into chat is NOT consent to import — they may just want to inspect it.

4. **Call import.** `@rightplace/rss-feed:@rightplace/rss-feed.importOpml` with `{ resource_id, opml_xml, create_categories_from_outlines: true }`. Returns `{ feeds_added, feeds_skipped, categories_created }`. If `{ ok: false, error: "not_implemented" }`, tell the user the import primitive isn't wired in this build — do NOT loop `@rightplace/rss-feed.addFeed` per URL as a workaround (that misses the dedupe + category-mapping the OPML primitive provides; the user should wait for the real hook).

5. **Populate articles.** On a successful import, call `@rightplace/rss-feed.fetchAll` with `{}` so the new feeds get their initial article list. Articles populate asynchronously; report "imported X feeds, fetching now" — don't block on completion.

6. **Report.** Summarise: feeds added, feeds skipped (already subscribed), categories created. If `feeds_skipped > 0`, mention it — the user typically wants to know.

## Constraints

- Never import without explicit user confirmation in step 3.
- Never use `@rightplace/rss-feed.addFeed` as a fallback path for `@rightplace/rss-feed.importOpml`. The bulk hook is the contract; per-feed addFeed bypasses dedupe + category-mapping and is unsafe at OPML scale.
- Don't `unmute` or alter pre-existing feeds the OPML happens to also list — `feeds_skipped` is the correct outcome for duplicates.
- If the OPML has no `<outline>` groups, pass `create_categories_from_outlines: false` to avoid creating an empty category.
- If the import partially fails (e.g. malformed XML mid-document), report what landed and what didn't. Do not retry unilaterally.
