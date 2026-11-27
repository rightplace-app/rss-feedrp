# Export RSS Subscriptions as OPML

Serialise an RSS resource's feeds + categories to an OPML XML payload via `@rightplace/rss-feed.exportOpml`. Read-only — produces a downloadable backup the user can import into another reader (Feedly, Inoreader, NetNewsWire, Reeder) or load back into RightPlace via `import-opml-subscriptions`.

## When to use this skill

- The user says "export my feeds" / "back up my RSS subscriptions" / "give me an OPML of my subs".
- The user is migrating to another RSS reader and needs the standard interchange format.
- A backup workflow runs periodically.
- The user wants a sanity-check copy of their subscription list before a destructive operation.

## Steps

1. **Locate the resource.** Require `resourceId`. Don't auto-pick — exporting the wrong resource wastes user time.

2. **Pre-flight via `listFeeds`.** Call `@rightplace/rss-feed.listFeeds` with `{ resourceId }` and tell the user "<N> feeds across <M> categories — proceed?". Skip the question only if the user already explicitly named the resource and asked to export.

3. **Call `exportOpml`.** `@rightplace/rss-feed.exportOpml` with `{ resource_id }`. Returns `{ format: "opml", byteSize, opml_xml }`. If `{ ok: false, error: "not_implemented" }`, fall to step 3a.

   3a. **Fallback: client-side OPML synthesis.** Use `listFeeds` + `listCategories` results to build the OPML XML locally. Outline groups = categories; `<outline xmlUrl>` per feed. Tell the user "the export primitive isn't wired in this build — synthesised client-side". Be honest that this lacks any host-side normalisation the real hook may add (e.g., favicon URLs, fetch interval metadata).

4. **Deliver the payload.** Either save to a file (preferred — large OPMLs flood chat) or paste inline if the user explicitly asked. Mention `byteSize` so the user knows the file size.

5. **Suggest next steps.** "Loaded into another reader? Or want me to wipe these and start fresh?" Never delete subscriptions automatically.

## Constraints

- `exportOpml` is currently a stub. The fallback is honest but lossy — the host-side path will eventually add metadata the client-side path can't synthesise. Don't claim parity.
- Don't paste the full OPML XML inline if `byteSize > 4096` — too noisy. Save to file or summarise.
- OPML may include URLs with embedded query-string credentials (rare but possible for private feeds). Sanitise any URL with a `?token=` / `?key=` / `:auth@` pattern before showing in chat. Persist the un-sanitised version to file only if the user asked for an exact backup.
- Read-only — never call `removeFeed` / `deleteCategory` / `markAllRead` from this skill. Export is non-destructive by definition.
- The OPML XML is a string returned in JSON; preserve the literal XML when writing to disk (don't re-escape).
- One resource per call. To export multiple resources, run this skill per-resource. There is no cross-resource OPML hook.
