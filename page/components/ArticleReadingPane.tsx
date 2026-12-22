// RSS content and extracted Reader mode share the same script-free reader.
import { useCallback, useEffect, useMemo, useRef, type RefObject } from "react";
import { GripVertical } from "lucide-react";
import { Button, Scroll, InlineTagEditor, webAddress } from "@rightplace/ui";
import { useAppletQuery, type AppletCtx } from "@rightplace/applet-sdk/v2";
import { ArticleInsightsView, type ArticleViewMode } from "./ArticleInsightsView.js";
import { injectArticleStyles } from "./articleStyles.js";
import { articleContext, boardOf, contextAttr } from "../lib/copyContext.js";
import { ARTICLE_TYPES, articleItems, type ArticleSelection } from "../lib/dataItems.js";
import type { ReadingMemory, ReadingPosition } from "../state/reading-position.js";

injectArticleStyles();

export type { ArticleViewMode } from "./ArticleInsightsView.js";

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
  className?: string;
  /** The persisted position of the last article read; used when the page was fully unloaded. */
  savedPosition?: ReadingPosition | null;
  /** Persists the position of this article (called shortly after it changes). */
  onSavePosition?: (position: ReadingPosition) => void;
  /** The preferred language from Settings; each article opens in it when it is saved, else in the original. */
  preferredLanguage?: string | null;
}

/** How long after the last scroll the position is persisted. */
const SAVE_DELAY_MS = 300;

/** How long a returning mount keeps re-applying the kept scrollTop while the article body loads. */
const RESTORE_WINDOW_MS = 5000;

export function ArticleReadingPane({
  ctx,
  articleId,
  rawHtml,
  url,
  title,
  pubDate,
  subtitle,
  className = "",
  savedPosition,
  onSavePosition,
  preferredLanguage,
}: ArticleReadingPaneProps) {
  // This article's reading memory, seeded from the persisted position when it names this article
  // (the view was retired or reloaded since).
  const memory = useMemo<ReadingMemory>(() => {
    // Each article opens in the preferred language (Settings); a language picked in the pane
    // applies to that article only. The view (Summary / Stats) carries over from the article read last.
    const kept: ReadingMemory = {
      scrollTop: 0,
      selected: null,
      bodyLanguage: preferredLanguage ?? undefined,
      summaryLanguage: preferredLanguage ?? null,
    };
    if (savedPosition) {
      kept.selected = savedPosition.selected;
      if (savedPosition.articleId === articleId) {
        kept.scrollTop = savedPosition.scrollTop;
        kept.bodyLanguage = savedPosition.bodyLanguage;
        kept.summaryLanguage = savedPosition.summaryLanguage;
      }
    }
    return kept;
    // Seeded once per article; later saves come from this memory.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [articleId]);
  const saveRef = useRef(onSavePosition);
  saveRef.current = onSavePosition;
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const persist = useCallback(() => {
    if (!saveRef.current) return;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      saveTimer.current = null;
      saveRef.current?.({ articleId, ...memory });
    }, SAVE_DELAY_MS);
  }, [articleId, memory]);
  // Leaving the article writes a pending choice at once, so a quick click on the next article
  // still finds the view and language just chosen.
  useEffect(() => () => {
    if (!saveTimer.current) return;
    clearTimeout(saveTimer.current);
    saveTimer.current = null;
    saveRef.current?.({ articleId, ...memory });
  }, [articleId, memory]);
  const sourceUrl = url && webAddress(url);

  // Reset reading-area scrollTop when the selected article changes. The
  // Scroll container is shared across articles (only its content swaps),
  // so without this the previous article's scroll position carries over.
  // A mount that returns to the article it left (tab switch) restores the kept scrollTop instead.
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const shownRef = useRef<string | null>(null);
  const restoringRef = useRef(false);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const shown = articleId;
    const returning = shownRef.current === null;
    shownRef.current = shown;
    const target = memory.scrollTop;
    if (!returning || target <= 0) {
      el.scrollTop = 0;
      memory.scrollTop = 0;
      return;
    }
    // The body arrives asynchronously (insights, Reader mode, translation), so
    // re-apply the target as the content grows until it is reached, the
    // reader scrolls, or the window ends.
    restoringRef.current = true;
    const inner = el.firstElementChild;
    const stop = () => {
      restoringRef.current = false;
      observer.disconnect();
      clearTimeout(timer);
      el.removeEventListener("wheel", stop);
      el.removeEventListener("touchstart", stop);
      el.removeEventListener("keydown", stop);
      el.removeEventListener("pointerdown", stop);
    };
    const apply = () => {
      if (!restoringRef.current || el.clientHeight === 0) return;
      el.scrollTop = target;
      if (Math.abs(el.scrollTop - target) < 1) stop();
    };
    const observer = new ResizeObserver(apply);
    observer.observe(el);
    if (inner) observer.observe(inner);
    const timer = setTimeout(stop, RESTORE_WINDOW_MS);
    el.addEventListener("wheel", stop, { passive: true });
    el.addEventListener("touchstart", stop, { passive: true });
    el.addEventListener("keydown", stop);
    el.addEventListener("pointerdown", stop);
    apply();
    return stop;
    // `memory` follows `articleId`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [articleId]);
  const rememberScroll = useCallback(() => {
    const el = scrollRef.current;
    // A hidden (0-height) container clamps scrollTop to 0; that is not the reader's position.
    if (!el || restoringRef.current || el.clientHeight === 0) return;
    memory.scrollTop = el.scrollTop;
    persist();
  }, [memory, persist]);

  // What the grip hands over: the selected part of the text, or the whole article shown.
  const selectionRef = useRef<ArticleSelection | null>(null);
  const bodyRef = useRef(rawHtml);
  const keepSelection = useCallback((selection: ArticleSelection | null) => { selectionRef.current = selection; }, []);
  const keepBody = useCallback((html: string) => { bodyRef.current = html; }, []);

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
        <ArticleDragGrip
          ctx={ctx}
          articleId={articleId}
          title={title || "Article"}
          url={sourceUrl || ""}
          selectionRef={selectionRef}
          bodyRef={bodyRef}
        />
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
        onScroll={rememberScroll}
        className="comp-rss-reading__body flex-1 min-h-0"
      >
        <div
          className="comp-rss-reading__body-inner"
          style={{ padding: "20px 24px" }}
        >
          <ArticleInsightsView
            key={`${articleId}:${sourceUrl || ""}`}
            ctx={ctx}
            articleId={articleId}
            url={sourceUrl || undefined}
            onScrollReset={() => {
              if (scrollRef.current) scrollRef.current.scrollTop = 0;
              memory.scrollTop = 0;
              persist();
            }}
            memory={memory}
            onMemoryChange={persist}
            rawHtml={rawHtml}
            title={title || ""}
            onBodyChange={keepBody}
            onSelectionChange={keepSelection}
          />
        </div>
      </Scroll>
    </div>
  );
}

/** The shared Markdown editor's converter, loaded when a drag starts. */
let markdownKit: Promise<typeof import("@rightplace/markdown-editor")> | null = null;
function loadMarkdownKit() {
  markdownKit ??= import("@rightplace/markdown-editor").catch((error) => {
    markdownKit = null;
    throw error;
  });
  return markdownKit;
}

/** Drag this onto another Applet to hand over the selected text, or the whole article. The article
 *  is drawn in its own frame, where a press selects text, so the drag starts here. */
function ArticleDragGrip({ ctx, articleId, title, url, selectionRef, bodyRef }: {
  ctx: AppletCtx;
  articleId: string;
  title: string;
  url: string;
  selectionRef: RefObject<ArticleSelection | null>;
  bodyRef: RefObject<string>;
}) {
  const source = ctx.sdk.dataTypes?.source;
  const gripRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    const el = gripRef.current;
    if (!el || !source) return;
    // The press on the grip clears the selection, so the one at the press is kept for the drop.
    let held: ArticleSelection | null = null;
    return source(el, {
      label: () => {
        held = selectionRef.current;
        void loadMarkdownKit().catch(() => { /* Tried again at the drop. */ });
        return held ? Array.from(held.text.trim()).slice(0, 60).join("") : title;
      },
      get: async (wants) => {
        const { htmlToMarkdown } = await loadMarkdownKit();
        return {
          items: articleItems(wants, held, { title, url, html: bodyRef.current }, htmlToMarkdown),
          resourceId: ctx.resourceId ?? undefined,
          title,
          ...(url ? { url } : {}),
        };
      },
    });
  }, [ctx, source, title, url, selectionRef, bodyRef]);
  if (!source) return null;
  return (
    <Button
      ref={gripRef}
      variant="ghost"
      size="icon"
      className="comp-rss-reading__drag-grip shrink-0 cursor-grab"
      aria-label="Drag to another Applet"
      title="Drag to another Applet"
      data-rp-data={JSON.stringify(ARTICLE_TYPES)}
      data-rp-id={articleId}
      data-rp-type="rss.article"
      data-rp-label={title}
      data-rp-source={ctx.resourceId ?? undefined}
      {...contextAttr(articleContext(boardOf(ctx), { id: articleId, title, link: url || null }))}
    >
      <GripVertical size={16} aria-hidden="true" />
    </Button>
  );
}

interface TagRow { id: string; name: string; color?: string | null }

const NO_TAGS: never[] = [];

/** Article tags and autocomplete suggestions come from separate queries. */
function ArticleTags({ ctx, articleId }: { ctx: AppletCtx; articleId: string }) {
  const resourceId = ctx.resourceId;
  const readArticleTags = useCallback(
    () => ctx.methods.listArticleTags({ article_id: articleId }) as Promise<TagRow[]>,
    [ctx, articleId],
  );
  const readTags = useCallback(() => ctx.methods.listTags({}) as Promise<TagRow[]>, [ctx]);
  // Stable empties: a refused or pending call must not give a new array on every render.
  const { data: tags = NO_TAGS } = useAppletQuery(ctx, readArticleTags, { enabled: !!resourceId });
  const { data: allTags = NO_TAGS } = useAppletQuery(ctx, readTags, { enabled: !!resourceId });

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
