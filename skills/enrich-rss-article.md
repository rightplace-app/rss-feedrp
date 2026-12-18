---
name: enrich-rss-article
description: Save requested summaries, translations, or computed statistics for an RSS article using the RightPlace RSS tools.
---

# Summarize, translate, or measure an RSS article

Use this skill when the user asks an agent to save a summary, translation, or statistics for an RSS article. Work on the requested article, source, and languages only.

Every article has one body: the kept Reader extraction of the publisher page when there is one, else the RSS text. Never pass a `source`; it is ignored. RSS text is often only the first paragraphs, so when `getArticleContent` returns `source: "rss"` for an article with a `url`, call `fetchReaderContent` first: it keeps the Reader extraction, which becomes the body, and returns it with its `content_hash`. If it fails, work on the RSS text and say so.

1. Call `@rightplace/rss-feed.getArticleContent` with the RSS `resourceId` and `article_id`. It returns the body (`source`, `content_html`, `content_hash`). Keep `content_hash` for every write about this article. Never fetch the publisher's page yourself.
2. For a summary, summarize the body in the requested language and save the plain text with `@rightplace/rss-feed.setArticleSummary`. For a translation, call `@rightplace/rss-feed.getArticleSegments` with the `resourceId` and `article_id`. It returns the body's `segments`: each heading, paragraph, list item, caption, quote and table cell, and then each image's alt text, with an `id`. A block's inline tags are numbered markers: `<1>the report</1>` for a link or emphasis, `<2/>` for an image or line break inside it. Translate the text of every segment into the requested language and keep every marker exactly once, in place and in pairs; move a marker only as far as the translated sentence needs. Save with `@rightplace/rss-feed.setArticleTranslation` `{ resourceId, article_id, content_hash, language, title, segments: { "s1": "...", "a1": "..." } }` using the `content_hash` from `getArticleSegments`, every segment id, and the translated article title as `title`. Never send HTML: the backend puts the text into the article's own markup, so pictures, links, headings and order stay. If it refuses a segment (a missing id or a changed marker), fix that segment and save again. Each write uses its own language and the current `content_hash` of the article.
3. For Stats, count the body yourself and save the counts with `@rightplace/rss-feed.setArticleStats` with the same article and `content_hash`. Provide `original_language` when it is known or can be determined confidently. Leave unavailable counts omitted. Reading time is an estimate in seconds. Count nonempty HTML paragraphs and images with a source.
4. Verify the requested results with `@rightplace/rss-feed.getArticleInsights`. Pass a language to read the saved translation body. If a write rejects an old hash, reread the source before using a new hash. Report any requested result that could not be saved.
