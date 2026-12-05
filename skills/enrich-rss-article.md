---
name: enrich-rss-article
description: Save requested summaries, translations, or computed statistics for an RSS article using the RightPlace RSS tools.
---

# Summarize, translate, or measure an RSS article

Use this skill when the user asks an agent to save a summary, translation, or statistics for an RSS article. Work on the requested article, source, and languages only.

1. Call `@rightplace/rss-feed.getArticleContent` with the RSS `resourceId`, `article_id`, and `source` (`rss` or `reader`). Keep the returned `content_hash` with this source. For Reader, use the publisher URL to obtain the readable article body. If access fails, report the existing limitation and ask before using a different source.
2. For a summary, summarize the selected source in the requested language and save the plain text with `@rightplace/rss-feed.setArticleSummary`. For a translation, translate the article in the requested language, preserve the useful HTML structure, and save with `@rightplace/rss-feed.setArticleTranslation`. A translated title is optional. Each write uses the same article, source, and `content_hash`, and its own language.
3. For Stats, count the selected source yourself and save the counts with `@rightplace/rss-feed.setArticleStats` with the same article, source, and `content_hash`. Provide `original_language` when it is known or can be determined confidently. Leave unavailable counts omitted. Reading time is an estimate in seconds. Count nonempty HTML paragraphs and images with a source.
4. Verify the requested results with `@rightplace/rss-feed.getArticleInsights`. Pass a language to read the saved translation body. If a write rejects an old hash, reread the source before using a new hash. Report any requested result that could not be saved.
