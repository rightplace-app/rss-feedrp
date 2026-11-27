// applets/rss-feed/src/components/ArticleReadingPane.tsx
//
// React-native reading pane for an RSS article. Replaces the previous
// `AdvancedIframe`-based renderer (iframe srcdoc + bridge script + regex
// img rewriting) with direct in-tree rendering through `ArticleContent`,
// which sanitizes via DOMPurify and swaps `<img>` → `<RemoteMedia>` so
// each image goes through the host's remote-media cache.
//
// Two view modes:
//   - "article" — renders the RSS-supplied `content_html` (or
//     `description` fallback).
//   - "reader" — fetches the article's canonical URL, runs Mozilla
//     Readability on the live HTML, renders the extracted body.
import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, BookOpen, FileText } from "lucide-react";
import { Readability } from "@mozilla/readability";
import { SegmentedToggle, Scroll, InlineTagEditor } from "@rightplace/ui";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { ArticleContent } from "./ArticleContent.js";
import { injectArticleStyles } from "./articleStyles.js";

injectArticleStyles();

export type ArticleViewMode = "article" | "reader";

interface ArticleReadingPaneProps {
  ctx: AppletCtx;
  articleId: string;
  rawHtml: string;
  url?: string;
  title?: string;
  /** Article publish date (unix seconds). Rendered next to the title. */
  pubDate?: number | null;
  /** Optional secondary string shown next to the date — typically the
   *  feed name. Kept generic so non-feed callers can pass a byline etc. */
  subtitle?: string;
  /** Notified after any tag attach/detach succeeds — caller can refresh
   *  external state (e.g. sidebar tag-with-count list). */
  onTagsChanged?: () => void;
  viewMode?: ArticleViewMode;
  onViewModeChange?: (mode: ArticleViewMode) => void;
  className?: string;
}

export function ArticleReadingPane({
  ctx,
  articleId,
  rawHtml,
  url,
  title,
  pubDate,
  subtitle,
  onTagsChanged,
  viewMode: controlled,
  onViewModeChange,
  className = "",
}: ArticleReadingPaneProps) {
  const [internalMode, setInternalMode] = useState<ArticleViewMode>("article");
  const mode = controlled ?? internalMode;
  const setMode = (m: ArticleViewMode) => {
    setInternalMode(m);
    onViewModeChange?.(m);
  };

  // Reset reading-area scrollTop when the selected article changes. The
  // Scroll container is shared across articles (only its content swaps),
  // so without this the previous article's scroll position carries over.
  const scrollRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [articleId, mode]);

  return (
    <div className={`comp-rss-reading flex flex-col h-full ${className}`}>
      {/* Toolbar — title row + meta row (date · tags · add). Height
          grows past --toolbar-height because the meta row sits beneath
          the title; min-height keeps single-line cases compact. */}
      <div
        className="comp-rss-reading__toolbar flex items-start gap-2 px-3 py-1.5 shrink-0 border-b border-foreground/[0.06]"
      >
        <div className="comp-rss-reading__title-wrap flex flex-1 min-w-0 flex-col gap-1">
          <span className="comp-rss-reading__title truncate font-medium">
            {title || "Article"}
          </span>
          <div className="comp-rss-reading__meta-row flex flex-wrap items-center gap-x-2 gap-y-1">
            {(pubDate || subtitle) && (
              <span className="comp-rss-reading__meta truncate opacity-70">
                {[subtitle, formatPubDate(pubDate)].filter(Boolean).join(" · ")}
              </span>
            )}
            <ArticleTags ctx={ctx} articleId={articleId} onTagsChanged={onTagsChanged} />
          </div>
        </div>
        {(url || rawHtml) && (
          <SegmentedToggle
            value={mode}
            onChange={(v) => setMode(v as ArticleViewMode)}
            options={[
              ...(rawHtml ? [{ value: "article", label: <FileText size={13} />, title: "RSS content" }] : []),
              ...(url ? [{ value: "reader", label: <BookOpen size={13} />, title: "Reader mode (extract from page)" }] : []),
            ]}
            size="md"
          />
        )}
      </div>

      {/* Body — scroll position persists via Pattern A. Single key for the
          whole reading area (NOT per-article) so we don't bloat
          applet_state with one row per article id. Switching articles
          re-applies the persisted scrollTop; if you want fresh content to
          start at the top, the caller would need a different stateId
          per-article (deliberately not done here).
          The Scroll container fills the column edge-to-edge (so the
          scrollbar sits at the far right) while the inner column caps
          line length for readability. */}
      <Scroll
        ref={scrollRef}
        className="comp-rss-reading__body flex-1 min-h-0"
      >
        <div
          className="comp-rss-reading__body-inner"
          style={{ padding: "20px 24px" }}
        >
          {mode === "article" ? (
            <ArticleContent ctx={ctx} resourceId={articleId} html={rawHtml} />
          ) : (
            <ReaderModeBody ctx={ctx} articleId={articleId} url={url ?? ""} />
          )}
        </div>
      </Scroll>
    </div>
  );
}

/** Reader-mode body — fetches the article URL once per (url) change,
 *  runs Readability, hands the extracted HTML to `ArticleContent`. */
function ReaderModeBody({
  ctx,
  articleId,
  url,
}: {
  ctx: AppletCtx;
  articleId: string;
  url: string;
}) {
  const [extracted, setExtracted] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setExtracted(null);
    setError(null);
    if (!url) {
      setError("No source URL — RSS feeds without `<link>` can't be opened in reader mode.");
      return;
    }
    const httpFetch = ctx.sdk?.http?.request;
    if (!httpFetch) {
      setError("Reader mode unavailable — host did not provide ctx.sdk.http.");
      return;
    }
    (async () => {
      try {
        const res = (await httpFetch(url, { responseType: "text" })) as {
          body: string;
        };
        if (cancelled) return;
        const doc = new DOMParser().parseFromString(res.body, "text/html");
        // Honour og:image as a hero if Readability didn't keep it inline.
        const hero =
          doc.querySelector('meta[property="og:image"]')?.getAttribute("content") ||
          doc.querySelector('meta[name="twitter:image"]')?.getAttribute("content") ||
          doc.querySelector('meta[itemprop="image"]')?.getAttribute("content") ||
          "";
        const reader = new Readability(doc);
        const article = reader.parse();
        if (cancelled) return;
        if (!article) {
          setError("Could not extract content from this page.");
          return;
        }
        const heroHtml =
          hero && !article.content.includes(hero)
            ? `<img src="${escapeAttr(hero)}" alt="" />`
            : "";
        const meta = [article.byline, article.siteName].filter(Boolean).join(" · ");
        const metaHtml = meta ? `<p class="comp-rss-article__meta">${escapeText(meta)}</p>` : "";
        setExtracted(`<h1>${escapeText(article.title || "")}</h1>${metaHtml}${heroHtml}${article.content}`);
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => { cancelled = true; };
  }, [url, ctx]);

  if (error) {
    return <p className="comp-rss-reading__error opacity-70">{error}</p>;
  }
  if (extracted === null) {
    return (
      <div className="comp-rss-reading__loading flex items-center gap-2 opacity-70">
        <Loader2 size={14} className="animate-spin" />
        Extracting article…
      </div>
    );
  }
  return <ArticleContent ctx={ctx} resourceId={articleId} html={extracted} />;
}

interface TagRow { id: string; name: string; color?: string | null }

/** Article tag editor — chips + add-tag popup. Wires the shared
 *  `InlineTagEditor` primitive to `tagArticle` / `untagArticle` /
 *  `listArticleTags`. Also fetches `listTags` for the autocomplete
 *  suggestion list. Refetches after every mutation so the chips
 *  mirror on-disk state without optimistic-update bookkeeping. */
function ArticleTags({
  ctx,
  articleId,
  onTagsChanged,
}: {
  ctx: AppletCtx;
  articleId: string;
  onTagsChanged?: () => void;
}) {
  const [tags, setTags] = useState<TagRow[]>([]);
  const [allTags, setAllTags] = useState<TagRow[]>([]);
  const resourceId = ctx.resourceId ?? "";

  const reload = useCallback(async () => {
    if (!resourceId) return;
    try {
      const [mine, all] = await Promise.all([
        ctx.methods.listArticleTags({ article_id: articleId }) as Promise<TagRow[]>,
        ctx.methods.listTags({}) as Promise<TagRow[]>,
      ]);
      setTags(mine ?? []);
      setAllTags(all ?? []);
    } catch (err) {
      console.error("[rss] tag reload failed:", err);
    }
  }, [ctx, articleId, resourceId]);

  useEffect(() => { void reload(); }, [reload]);

  const handleAdd = useCallback(
    async (name: string, color: string | null) => {
      if (!resourceId) return;
      try {
        await ctx.methods.tagArticle({ article_id: articleId, tag_name: name, color });
        void reload();
        onTagsChanged?.();
      } catch (err) {
        console.error("[rss] tagArticle failed:", err);
      }
    },
    [ctx, articleId, resourceId, reload, onTagsChanged],
  );

  const handleRemove = useCallback(
    async (tagId: string) => {
      if (!resourceId) return;
      try {
        await ctx.methods.untagArticle({ article_id: articleId, tag_id: tagId });
        void reload();
        onTagsChanged?.();
      } catch (err) {
        console.error("[rss] untagArticle failed:", err);
      }
    },
    [ctx, articleId, resourceId, reload, onTagsChanged],
  );

  return (
    <InlineTagEditor
      tags={tags}
      suggestions={allTags}
      onAdd={handleAdd}
      onRemove={handleRemove}
    />
  );
}

/** Absolute pub-date formatter — "Jan 5, 2026". Reading view prefers
 *  a real date over relative ("3h ago") because long-form readers
 *  glance up to check when the piece ran, not how recent it is. */
function formatPubDate(ts: number | null | undefined): string {
  if (!ts) return "";
  const d = new Date(ts * 1000);
  return d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

/** Minimal HTML-attribute / text escape — avoids pulling in a full
 *  templating dep just to inject the og:image URL safely. */
function escapeAttr(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
}
function escapeText(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}
