// RSS content and extracted Reader mode share the same script-free reader.
import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, BookOpen, FileText, CircleAlert } from "lucide-react";
import { Readability } from "@mozilla/readability";
import { webAddress } from "@rightplace/ui/src/components/safe-iframe/images";
import { Button, SegmentedToggle, Scroll, InlineTagEditor } from "@rightplace/ui";
import { useAppletQuery, type AppletCtx } from "@rightplace/applet-sdk/v2";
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
  viewMode: controlled,
  onViewModeChange,
  className = "",
}: ArticleReadingPaneProps) {
  const [internalMode, setInternalMode] = useState<ArticleViewMode>("article");
  const sourceUrl = url && webAddress(url);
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
            <ArticleTags key={articleId} ctx={ctx} articleId={articleId} />
          </div>
        </div>
        {(sourceUrl || rawHtml) && (
          <SegmentedToggle
            value={mode}
            onChange={(v) => setMode(v as ArticleViewMode)}
            options={[
              ...(rawHtml ? [{ value: "article", label: <FileText size={13} />, title: "RSS content" }] : []),
              ...(sourceUrl ? [{ value: "reader", label: <BookOpen size={13} />, title: "Reader mode (extract from page)" }] : []),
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
            <ArticleContent ctx={ctx} resourceId={articleId} html={rawHtml} baseUrl={sourceUrl || undefined} />
          ) : (
            <ReaderModeBody
              key={articleId}
              ctx={ctx}
              articleId={articleId}
              url={sourceUrl || ""}
              onShowFeed={rawHtml ? () => setMode("article") : undefined}
            />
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
  onShowFeed,
}: {
  ctx: AppletCtx;
  articleId: string;
  url: string;
  onShowFeed?: () => void;
}) {
  const [extracted, setExtracted] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const http = ctx.sdk.http;

  useEffect(() => {
    let cancelled = false;
    setExtracted(null);
    setError(null);
    if (!url) {
      setError("This feed did not include an article address.");
      return;
    }
    if (!http) {
      setError("This view cannot load the publisher’s page.");
      return;
    }
    (async () => {
      try {
        const res = await http.request(url, { responseType: "text" });
        if (cancelled) return;
        if (!res.ok || typeof res.body !== "string" || !res.body.trim()) {
          setError(res.status === 401 || res.status === 403 || res.status === 429
            ? "The publisher limited access to this page. Try opening the original article."
            : "The publisher’s page is unavailable. Try again or open the original article.");
          return;
        }
        const doc = new DOMParser().parseFromString(res.body, "text/html");
        // Readability uses document.baseURI when rewriting article links.
        const base = doc.createElement("base");
        base.href = url;
        doc.head.prepend(base);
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
          setError("We could not find readable article text on the publisher’s page.");
          return;
        }
        const heroHtml =
          hero && !article.content.includes(hero)
            ? `<img src="${escapeAttr(hero)}" alt="" />`
            : "";
        const meta = [article.byline, article.siteName].filter(Boolean).join(" · ");
        const metaHtml = meta ? `<p class="comp-rss-article__meta">${escapeText(meta)}</p>` : "";
        setExtracted(`<h1>${escapeText(article.title || "")}</h1>${metaHtml}${heroHtml}${article.content}`);
      } catch {
        if (cancelled) return;
        setError("RightPlace could not reach the publisher’s page. Try again or open the original article.");
      }
    })();
    return () => { cancelled = true; };
  }, [url, http, attempt]);

  if (error) {
    return (
      <div className="comp-rss-reading__error rounded-md border border-border p-4">
        <div className="comp-rss-reading__error-message flex gap-2" role="alert">
          <CircleAlert size={18} aria-hidden="true" className="comp-rss-reading__error-icon mt-0.5 shrink-0 text-destructive" />
          <div className="comp-rss-reading__error-copy">
            <p className="comp-rss-reading__error-title font-semibold">Couldn’t open Reader mode</p>
            <p className="comp-rss-reading__error-detail mt-1 opacity-70">{error}</p>
          </div>
        </div>
        <div className="comp-rss-reading__error-actions mt-3 flex flex-wrap gap-2">
          {url && http && (
            <Button className="comp-rss-reading__retry" variant="outline" onClick={() => {
              setError(null);
              setAttempt(value => value + 1);
            }}>Try again</Button>
          )}
          {onShowFeed && (
            <Button className="comp-rss-reading__show-feed" variant="ghost" onClick={onShowFeed}>Show RSS content</Button>
          )}
          {url && (
            <Button className="comp-rss-reading__open-original" variant="ghost" onClick={() => {
              void ctx.sdk.openExternal(url);
            }}>Open original</Button>
          )}
        </div>
      </div>
    );
  }
  if (extracted === null) {
    return (
      <div className="comp-rss-reading__loading flex items-center gap-2 opacity-70">
        <Loader2 size={14} className="animate-spin" />
        Extracting article…
      </div>
    );
  }
  return <ArticleContent ctx={ctx} resourceId={articleId} html={extracted} baseUrl={url} />;
}

interface TagRow { id: string; name: string; color?: string | null }

/** Article tags and autocomplete suggestions come from separate queries. */
function ArticleTags({ ctx, articleId }: { ctx: AppletCtx; articleId: string }) {
  const resourceId = ctx.resourceId;
  const readArticleTags = useCallback(
    () => ctx.methods.listArticleTags({ article_id: articleId }) as Promise<TagRow[]>,
    [ctx, articleId],
  );
  const readTags = useCallback(() => ctx.methods.listTags({}) as Promise<TagRow[]>, [ctx]);
  const { data: tags = [] } = useAppletQuery(ctx, readArticleTags, { enabled: !!resourceId });
  const { data: allTags = [] } = useAppletQuery(ctx, readTags, { enabled: !!resourceId });

  const handleAdd = useCallback(
    async (name: string, color: string | null) => {
      if (!resourceId) return;
      try {
        await ctx.methods.tagArticle({ article_id: articleId, tag_name: name, color });
      } catch (err) {
        console.error("[rss] tagArticle failed:", err);
      }
    },
    [ctx, articleId, resourceId],
  );

  const handleRemove = useCallback(
    async (tagId: string) => {
      if (!resourceId) return;
      try {
        await ctx.methods.untagArticle({ article_id: articleId, tag_id: tagId });
      } catch (err) {
        console.error("[rss] untagArticle failed:", err);
      }
    },
    [ctx, articleId, resourceId],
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
