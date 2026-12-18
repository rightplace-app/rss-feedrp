// applets/rss-feed/src/pages/ArticlesPage.tsx
//
// Direct port of apps/rightplace-core/src/pages/project/resource/
// ResourceRssFeedArticlesPage.tsx. All `invoke("cmd_rss_*")` calls go
// through `ctx.methods.<verb>(...)`; rows come back snake_case and get
// mapped through `feedFromRow`/`articleFromRow`/`categoryFromRow` to the
// camelCase shape the component already uses.
import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { Search, RefreshCw, Star, CheckCheck, Rss, ChevronDown, ChevronRight, Plus, ArrowLeft, BellOff, List, LayoutList } from "lucide-react";
import {
  Button,
  Input,
  Modal,
  ResizeHandle,
  useResize,
  useStatefulId,
  CategorySelector,
  useConfirm,
  ContextMenu,
  RemoteMedia,
  Scroll,
  SegmentedToggle,
  useAppletStateBridge,
  type ContextMenuItem,
  type ContextMenuState,
} from "@rightplace/ui";
import { useAppletQuery, useSidebarHost, type AppletCtx, type AppletStateApi, type SidebarModel } from "@rightplace/applet-sdk/v2";
import { ArticleReadingPane } from "../components/ArticleReadingPane.js";
import type { ReadingPosition } from "../state/reading-position.js";
import { formatError } from "../lib/format-error.js";
import { cardExcerpt, firstImageSrc, readerPreview, type ReaderPreview } from "../lib/article-card.js";
import {
  buildRssSidebarModel,
  collapsedKey,
  dispatchRssSidebarAction,
} from "../lib/rss-host-sidebar.js";
import {
  sidebarWidthAtom,
  articleListWidthAtom,
  selectedFeedIdAtom,
  expandedArticleIdAtom,
  readingPositionAtom,
  sidebarModeAtom,
  selectedTagIdAtom,
  listViewAtom,
  preferredLanguageAtom,
  type ListView,
  type SidebarMode,
} from "../state/atoms.js";

function RssArticleIframe({
  ctx,
  article,
  feedName,
  state,
}: {
  ctx: AppletCtx;
  article: RssArticle;
  feedName?: string;
  state: AppletStateApi;
}) {
  const savedPosition = state.useAtomValue(readingPositionAtom);
  const setReadingPosition = state.useSetAtom(readingPositionAtom);
  const preferredLanguage = state.useAtomValue(preferredLanguageAtom);
  // Written at once: a page in the iframe tier is unloaded on a tab switch without an unmount.
  const savePosition = useCallback((position: ReadingPosition) => {
    setReadingPosition(position);
    void state.flush();
  }, [setReadingPosition, state]);
  const rawHtml = article.contentHtml || article.description || "";
  return (
    <ArticleReadingPane
      ctx={ctx}
      articleId={article.id}
      rawHtml={rawHtml}
      url={article.link || undefined}
      title={article.title || "Article"}
      pubDate={article.pubDate}
      subtitle={feedName}
      savedPosition={savedPosition}
      onSavePosition={savePosition}
      preferredLanguage={preferredLanguage}
    />
  );
}

// Filter options shared by the narrow + wide toolbars. SegmentedToggle
// uses `value` not `stateId` here because filterMode is mirrored into a
// React useStatefulId hook (the source of truth) — the toggle is
// controlled, not bridge-managed, to keep filter changes synchronous
// with the article query parameters.
const FILTER_OPTIONS: Array<{ value: FilterMode; label: string }> = [
  { value: "all",     label: "All"     },
  { value: "unread",  label: "Unread"  },
  { value: "starred", label: "Starred" },
];

// ── Types ──────────────────────────────────────────────────────────

interface RssFeed {
  id: string;
  title: string;
  url: string;
  siteUrl: string | null;
  description: string | null;
  faviconData: string | null;
  categoryId: string | null;
  fetchIntervalSecs: number;
  lastFetchedAt: number | null;
  lastError: string | null;
  articleCount: number;
  unreadCount: number;
  isMuted: boolean;
  createdAt: number;
  updatedAt: number;
}

interface RssArticle {
  id: string;
  feedId: string;
  guid: string | null;
  title: string | null;
  link: string | null;
  author: string | null;
  description: string | null;
  contentHtml: string | null;
  pubDate: number | null;
  isRead: boolean;
  isStarred: boolean;
  fetchedAt: number;
  /** The saved summary in the preferred language (Feed view only). */
  summary: string | null;
  /** The saved translation's title in the preferred language (Feed view only). */
  translatedTitle: string | null;
  /** The author's portrait from the kept Reader extraction (Feed view only). */
  authorImage: string | null;
  /** The kept Reader extraction's text start and first image (Feed view only). */
  readerExcerpt: string | null;
  readerImage: string | null;
}

interface RssCategory {
  id: string;
  name: string;
  sortOrder: number;
  createdAt: number;
}

interface RssTagCount {
  id: string;
  name: string;
  color: string | null;
  articleCount: number;
}

const SIDEBAR_MODE_OPTIONS: Array<{ value: SidebarMode; label: string }> = [
  { value: "feeds", label: "Feeds" },
  { value: "tags", label: "Tags" },
];

// Tag color palette — must match `InlineTagEditor`'s default so the
// edit modal's swatches line up with the ones the user picked when
// originally creating the tag.
const TAG_PALETTE: string[] = [
  "#f87171", "#fb923c", "#fbbf24", "#facc15", "#a3e635", "#4ade80",
  "#2dd4bf", "#22d3ee", "#60a5fa", "#818cf8", "#a78bfa", "#f472b6",
  "#ef4444", "#f97316", "#f59e0b", "#eab308", "#84cc16", "#22c55e",
  "#14b8a6", "#06b6d4", "#3b82f6", "#6366f1", "#8b5cf6", "#ec4899",
  "#dc2626", "#ea580c", "#d97706", "#ca8a04", "#65a30d", "#16a34a",
  "#0d9488", "#0891b2", "#2563eb", "#4f46e5", "#7c3aed", "#db2777",
];

function tagCountFromRow(r: Record<string, unknown>): RssTagCount {
  return {
    id: String(r.id ?? ""),
    name: String(r.name ?? ""),
    color: (r.color as string | null) ?? null,
    articleCount: Number(r.article_count ?? 0),
  };
}

type FilterMode = "all" | "unread" | "starred";

// ── Row mappers ────────────────────────────────────────────────────
// Hook return types (snake_case rows from sqlite via the bundle's
// entities) → camelCase shapes the component code expects. Keeps the
// rest of the file byte-identical to the original host page.

type FeedRow = Record<string, unknown>;
type ArticleRow = Record<string, unknown>;
type CategoryRow = Record<string, unknown>;

function feedFromRow(r: FeedRow): RssFeed {
  return {
    id: String(r.id ?? ""),
    title: String(r.title ?? ""),
    url: String(r.url ?? ""),
    siteUrl: (r.site_url as string | null) ?? null,
    description: (r.description as string | null) ?? null,
    faviconData: (r.favicon_data as string | null) ?? null,
    categoryId: (r.category_id as string | null) ?? null,
    fetchIntervalSecs: Number(r.fetch_interval_secs ?? 3600),
    lastFetchedAt: (r.last_fetched_at as number | null) ?? null,
    lastError: (r.last_error as string | null) ?? null,
    articleCount: Number(r.article_count ?? 0),
    unreadCount: Number(r.unread_count ?? 0),
    isMuted: !!r.is_muted,
    createdAt: Number(r.created_at ?? 0),
    updatedAt: Number(r.updated_at ?? 0),
  };
}

function articleFromRow(r: ArticleRow): RssArticle {
  return {
    id: String(r.id ?? ""),
    feedId: String(r.feed_id ?? ""),
    guid: (r.guid as string | null) ?? null,
    title: (r.title as string | null) ?? null,
    link: (r.link as string | null) ?? null,
    author: (r.author as string | null) ?? null,
    description: (r.description as string | null) ?? null,
    contentHtml: (r.content_html as string | null) ?? null,
    pubDate: (r.pub_date as number | null) ?? null,
    isRead: !!r.is_read,
    isStarred: !!r.is_starred,
    fetchedAt: Number(r.fetched_at ?? 0),
    summary: typeof r.summary === "string" ? r.summary : null,
    translatedTitle: typeof r.translated_title === "string" ? r.translated_title : null,
    authorImage: typeof r.author_image === "string" ? r.author_image : null,
    readerExcerpt: typeof r.reader_excerpt === "string" ? r.reader_excerpt : null,
    readerImage: typeof r.reader_image === "string" ? r.reader_image : null,
  };
}

function categoryFromRow(r: CategoryRow): RssCategory {
  return {
    id: String(r.id ?? ""),
    name: String(r.name ?? ""),
    sortOrder: Number(r.sort_order ?? 0),
    createdAt: Number(r.created_at ?? 0),
  };
}

// ── Helpers ────────────────────────────────────────────────────────

function faviconSrc(faviconData: string | null): string | null {
  if (!faviconData) return null;
  // Bundle only honours data: URLs; file-path favicons need host-side
  // `convertFileSrc` which the bundle can't reach. The favicon cache
  // helper writes base64 data URLs so this is enough for new fetches.
  if (faviconData.startsWith("data:")) return faviconData;
  return null;
}

function relativeDate(ts: number | null): string {
  if (!ts) return "";
  const now = Date.now();
  const diffMs = now - ts * 1000;
  if (diffMs < 0) return "just now";
  const diffMin = Math.floor(diffMs / 60_000);
  if (diffMin < 1) return "just now";
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `${diffDay}d ago`;
  const d = new Date(ts * 1000);
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function withClose(items: ContextMenuItem[], close: () => void): ContextMenuItem[] {
  return items.map((item) => ({
    ...item,
    onAction: () => {
      item.onAction();
      close();
    },
    ...(item.children ? { children: withClose(item.children, close) } : {}),
  }));
}

// ── Component ──────────────────────────────────────────────────────

interface ArticlesPageProps {
  ctx: AppletCtx;
  state: AppletStateApi;
  /** The saved page state (open article, feed) has been read. */
  stateHydrated?: boolean;
}

export default function ArticlesPage({ ctx, state, stateHydrated = true }: ArticlesPageProps) {
  const resourceKey = ctx.resourceId ?? "_";
  // filterMode persists via Pattern A — `<SegmentedToggle stateId>` writes
  // through the AppletStateBridge, mirrored here so we can use it for the
  // listArticles params + memo deps. Single source of truth = the
  // `useStatefulId` hook below.
  const [filterMode, setFilterMode, filterHydrated] = useStatefulId<FilterMode>(
    `rss:${resourceKey}:filter`,
    "all",
  );
  const [searchQuery, setSearchQuery] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [addFeedOpen, setAddFeedOpen] = useState(false);
  const [addFeedUrl, setAddFeedUrl] = useState("");
  const [addFeedCategoryId, setAddFeedCategoryId] = useState("");
  const [addFeedLoading, setAddFeedLoading] = useState(false);
  const [addFeedError, setAddFeedError] = useState("");
  const confirm = useConfirm();

  // Persisted UI state via `defineAppletState` (Pattern C) — single
  // applet_state row keyed `rss:<resourceId>`. Each atom is a separate
  // jotai subscription so a sidebar resize doesn't rerender the article
  // list / reading pane.
  const persistedSidebarWidth = state.useAtomValue(sidebarWidthAtom);
  const setPersistedSidebarWidth = state.useSetAtom(sidebarWidthAtom);
  const persistedArticleListWidth = state.useAtomValue(articleListWidthAtom);
  const setPersistedArticleListWidth = state.useSetAtom(articleListWidthAtom);
  const selectedFeedId = state.useAtomValue(selectedFeedIdAtom);
  const setSelectedFeedId = state.useSetAtom(selectedFeedIdAtom);
  const expandedArticleId = state.useAtomValue(expandedArticleIdAtom);
  const setExpandedArticleId = state.useSetAtom(expandedArticleIdAtom);
  const listView = state.useAtomValue(listViewAtom);
  const setListViewAtom = state.useSetAtom(listViewAtom);
  // Written at once, as the reading position is: a page in the iframe tier can be unloaded
  // before the debounced save runs.
  const setListView = useCallback((value: ListView) => {
    setListViewAtom(value);
    void state.flush();
  }, [setListViewAtom, state]);
  // Feed cards show the title and summary in the preferred language (Settings) when saved.
  const preferredLanguage = state.useAtomValue(preferredLanguageAtom);
  const listLanguage = listView === "feed" ? preferredLanguage : null;
  // Feed view: cards without a kept Reader extraction read it once they come into view.
  const readerFill = useReaderFill(ctx, listView === "feed");
  const sidebarMode = state.useAtomValue(sidebarModeAtom);
  const setSidebarMode = state.useSetAtom(sidebarModeAtom);
  const selectedTagId = state.useAtomValue(selectedTagIdAtom);
  const setSelectedTagId = state.useSetAtom(selectedTagIdAtom);


  const { size: sidebarWidth, handleProps: sidebarHandleProps, setSize: setSidebarSize } = useResize({
    defaultSize: persistedSidebarWidth || 220,
    min: 160,
    max: 400,
    edge: "right",
    onResizeEnd: (w) => setPersistedSidebarWidth(w),
  });

  const { size: articleListWidth, handleProps: articleListHandleProps, setSize: setArticleListSize } = useResize({
    defaultSize: persistedArticleListWidth || 360,
    min: 240,
    max: 600,
    edge: "right",
    onResizeEnd: (w) => setPersistedArticleListWidth(w),
  });

  // After hydrate, `persistedSidebarWidth` / `persistedArticleListWidth`
  // may differ from the seed `useResize` captured at mount. Re-sync the
  // uncontrolled hook so the column actually shows the persisted width.
  // Track last value applied so user drags (which fire setSize internally)
  // don't get clobbered.
  const lastSyncedSidebarRef = useRef<number>(persistedSidebarWidth);
  const lastSyncedListRef = useRef<number>(persistedArticleListWidth);
  useEffect(() => {
    if (persistedSidebarWidth !== lastSyncedSidebarRef.current) {
      lastSyncedSidebarRef.current = persistedSidebarWidth;
      setSidebarSize(persistedSidebarWidth);
    }
  }, [persistedSidebarWidth, setSidebarSize]);
  useEffect(() => {
    if (persistedArticleListWidth !== lastSyncedListRef.current) {
      lastSyncedListRef.current = persistedArticleListWidth;
      setArticleListSize(persistedArticleListWidth);
    }
  }, [persistedArticleListWidth, setArticleListSize]);

  // Narrow mode: when container is too small for 3 columns
  const containerRef = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);
  const [narrowReadingOpen, setNarrowReadingOpen] = useState(false);
  const [feedDropdownOpen, setFeedDropdownOpen] = useState(false);

  const readFeeds = useCallback(async () => {
    const rows = await ctx.methods.listFeeds({}) as FeedRow[];
    return rows.map(feedFromRow);
  }, [ctx]);
  const readCategories = useCallback(async () => {
    const rows = await ctx.methods.listCategories({}) as CategoryRow[];
    return rows.map(categoryFromRow);
  }, [ctx]);
  const readTags = useCallback(async () => {
    const rows = await ctx.methods.listTagsWithCount({}) as Record<string, unknown>[];
    return rows.map(tagCountFromRow);
  }, [ctx]);

  const { data: feeds = [], isLoading: feedsLoading } = useAppletQuery(ctx, readFeeds);
  const { data: categories = [] } = useAppletQuery(ctx, readCategories);
  const { data: tagsList = [] } = useAppletQuery(ctx, readTags);

  // While the host sidebar is shown, CategoryGroup is not mounted, so the
  // sidebar code owns the same per-category `collapsed` keys through the bridge.
  const stateBridge = useAppletStateBridge();
  const [collapsedCategories, setCollapsedCategories] = useState<Record<string, boolean>>({});
  useEffect(() => {
    if (!stateBridge) {
      setCollapsedCategories({});
      return;
    }
    let cancelled = false;
    void Promise.all(categories.map(async (category) => {
      try {
        const raw = await stateBridge.get(collapsedKey(resourceKey, category.id));
        if (raw == null) return [category.id, false] as const;
        try {
          return [category.id, Boolean(JSON.parse(raw))] as const;
        } catch {
          return [category.id, false] as const;
        }
      } catch {
        return [category.id, false] as const;
      }
    })).then((entries) => {
      if (!cancelled) setCollapsedCategories(Object.fromEntries(entries));
    });
    return () => { cancelled = true; };
  }, [stateBridge, categories, resourceKey]);

  const createCategoryFromSelector = useCallback(async (name: string) => {
    const row = await ctx.methods.createCategory({ name, sort_order: 0 }) as CategoryRow;
    const category = categoryFromRow(row);
    return { id: category.id, name: category.name };
  }, [ctx]);

  const [articleSearch, setArticleSearch] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setArticleSearch(searchQuery.trim()), 300);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const readArticles = useCallback(async () => {
    const filter = {
      is_read: filterMode === "unread" ? false : null,
      is_starred: filterMode === "starred" ? true : null,
      search: articleSearch || null,
      offset: 0,
      limit: 50,
      ...(listLanguage ? { preferred_language: listLanguage } : {}),
      ...(listView === "feed" ? { reader_preview: true } : {}),
    };
    if (sidebarMode === "tags") {
      if (!selectedTagId) return [];
      const rows = await ctx.methods.listArticlesByTag({ ...filter, tag_id: selectedTagId }) as ArticleRow[];
      return rows.map(articleFromRow);
    }
    const rows = await ctx.methods.listArticles({ ...filter, feed_id: selectedFeedId }) as ArticleRow[];
    return rows.map(articleFromRow);
  }, [ctx, selectedFeedId, filterMode, sidebarMode, selectedTagId, articleSearch, listLanguage, listView]);
  const articleQuery = useAppletQuery(ctx, readArticles, { enabled: filterHydrated });
  // A star or read change shows at once, as in 0.3.5 (which updated the row
  // in place): the host's change signal does not re-read this page today. The
  // next read of the list or the article replaces these with stored values.
  const [articleEdits, setArticleEdits] = useState<Record<string, Partial<Pick<RssArticle, "isStarred" | "isRead">>>>({});
  const withEdits = useCallback(
    (article: RssArticle) => (articleEdits[article.id] ? { ...article, ...articleEdits[article.id] } : article),
    [articleEdits],
  );
  const articles = useMemo(() => (articleQuery.data ?? []).map(withEdits), [articleQuery.data, withEdits]);
  const articlesLoading = !filterHydrated || articleQuery.isLoading;

  // Marking an article read can remove it from the current filter. The reading
  // pane still owns the selected article until the user closes it.
  const readSelectedArticle = useCallback(async () => {
    if (!expandedArticleId) return null;
    const row = await ctx.methods.getArticle({ article_id: expandedArticleId }) as ArticleRow | null;
    return row ? articleFromRow(row) : null;
  }, [ctx, expandedArticleId]);
  const { data: selectedArticleResult, isLoading: selectedArticleLoading } = useAppletQuery(ctx, readSelectedArticle, { enabled: !!expandedArticleId });
  useEffect(() => { setArticleEdits({}); }, [articleQuery.data]);

  // Actions
  const handleRefreshAll = useCallback(async () => {
    setRefreshing(true);
    try {
      await ctx.methods.fetchAll({});
    } finally {
      setRefreshing(false);
    }
  }, [ctx]);

  const handleMarkAllRead = useCallback(async () => {
    await ctx.methods.markAllRead({ feed_id: selectedFeedId });
  }, [ctx, selectedFeedId]);

  const handleMarkRead = useCallback(async (articleId: string) => {
    await ctx.methods.markRead({ article_ids: [articleId], is_read: true });
    setArticleEdits((edits) => ({ ...edits, [articleId]: { ...edits[articleId], isRead: true } }));
  }, [ctx]);

  const handleToggleStar = useCallback(async (articleId: string, isStarred: boolean) => {
    await ctx.methods.markStarred({ article_id: articleId, is_starred: !isStarred });
    setArticleEdits((edits) => ({ ...edits, [articleId]: { ...edits[articleId], isStarred: !isStarred } }));
  }, [ctx]);

  const handleArticleClick = useCallback((article: RssArticle) => {
    if (expandedArticleId === article.id) {
      setExpandedArticleId(null);
      setNarrowReadingOpen(false);
    } else {
      setExpandedArticleId(article.id);
      if (!article.isRead) handleMarkRead(article.id);
      if (narrow) setNarrowReadingOpen(true);
    }
  }, [expandedArticleId, handleMarkRead, narrow]);

  const openAddFeed = () => {
    setFeedDropdownOpen(false);
    setAddFeedUrl("");
    setAddFeedError("");
    setAddFeedOpen(true);
  };

  // Add feed
  const handleAddFeed = useCallback(async () => {
    if (!addFeedUrl.trim()) return;
    setAddFeedLoading(true);
    setAddFeedError("");
    try {
      await ctx.methods.addFeed({
        url: addFeedUrl.trim(),
        category_id: addFeedCategoryId || null,
      });
      setAddFeedUrl("");
      setAddFeedCategoryId("");
      setAddFeedOpen(false);
    } catch (e) {
      console.error("[rss] add feed failed:", e);
      setAddFeedError(formatError(e));
    } finally {
      setAddFeedLoading(false);
    }
  }, [ctx, addFeedUrl, addFeedCategoryId]);

  // Delete feed
  const handleDeleteFeed = useCallback(async (feed: RssFeed) => {
    const ok = await confirm({
      title: "Delete Feed",
      description: `This will permanently delete "${feed.title}" and all ${feed.articleCount} downloaded articles. This cannot be undone.`,
      confirmLabel: "Delete",
      variant: "danger",
    });
    if (!ok) return;
    await ctx.methods.removeFeed({ feed_id: feed.id });
    if (selectedFeedId === feed.id) setSelectedFeedId(null);
  }, [ctx, selectedFeedId, confirm]);

  // Toggle mute
  const handleToggleMute = useCallback(async (feed: RssFeed) => {
    await ctx.methods.setMuted({ feed_id: feed.id, muted: !feed.isMuted });
  }, [ctx]);

  // Edit feed modal
  const [editFeed, setEditFeed] = useState<RssFeed | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editCategoryId, setEditCategoryId] = useState("");
  const [editSaving, setEditSaving] = useState(false);

  const handleOpenEditFeed = useCallback((feed: RssFeed) => {
    setEditTitle(feed.title);
    setEditCategoryId(feed.categoryId || "");
    setEditFeed(feed);
  }, []);

  const handleSaveEditFeed = useCallback(async () => {
    if (!editFeed) return;
    setEditSaving(true);
    try {
      await ctx.methods.updateFeed({
        feed_id: editFeed.id,
        title: editTitle.trim() || undefined,
        category_id: editCategoryId || null,
      });
      setEditFeed(null);
    } catch {}
    setEditSaving(false);
  }, [ctx, editFeed, editTitle, editCategoryId]);

  // Context menu for feeds
  const [feedMenu, setFeedMenu] = useState<ContextMenuState | null>(null);

  // ── Tag context menu + edit modal ─────────────────────────────────
  const [tagMenu, setTagMenu] = useState<ContextMenuState | null>(null);
  const [editTag, setEditTag] = useState<RssTagCount | null>(null);
  const [editTagName, setEditTagName] = useState("");
  const [editTagColor, setEditTagColor] = useState<string>("");
  const [editTagSaving, setEditTagSaving] = useState(false);

  const handleOpenEditTag = useCallback((tag: RssTagCount) => {
    setEditTagName(tag.name);
    setEditTagColor(tag.color ?? "");
    setEditTag(tag);
  }, []);

  const handleSaveEditTag = useCallback(async () => {
    if (!editTag) return;
    setEditTagSaving(true);
    try {
      await ctx.methods.updateTag({
        tag_id: editTag.id,
        name: editTagName.trim() || undefined,
        color: editTagColor || null,
      });
      setEditTag(null);
    } catch (err) {
      console.error("[rss] updateTag failed:", err);
    } finally {
      setEditTagSaving(false);
    }
  }, [ctx, editTag, editTagName, editTagColor]);

  const handleDeleteTag = useCallback(async (tag: RssTagCount) => {
    const ok = await confirm({
      title: "Delete Tag",
      description: `This will delete "${tag.name}" and remove it from all ${tag.articleCount} article${tag.articleCount === 1 ? "" : "s"} that have it. This cannot be undone.`,
      confirmLabel: "Delete",
      variant: "danger",
    });
    if (!ok) return;
    try {
      await ctx.methods.deleteTag({ tag_id: tag.id });
      if (selectedTagId === tag.id) setSelectedTagId(null);
    } catch (err) {
      console.error("[rss] deleteTag failed:", err);
    }
  }, [ctx, confirm, selectedTagId, setSelectedTagId]);

  const buildTagMenuItems = useCallback((tag: RssTagCount): ContextMenuItem[] => [
    { label: "Edit", onAction: () => { handleOpenEditTag(tag); } },
    { label: "", separator: true, onAction: () => {} },
    { label: "Delete", danger: true, onAction: () => { void handleDeleteTag(tag); } },
  ], [handleOpenEditTag, handleDeleteTag]);

  const buildFeedMenuItems = useCallback((feed: RssFeed): ContextMenuItem[] => [
    { label: "Edit", onAction: () => { handleOpenEditFeed(feed); } },
    { label: feed.isMuted ? "Unmute" : "Mute", onAction: () => { handleToggleMute(feed); } },
    { label: "", separator: true, onAction: () => {} },
    { label: "Delete", danger: true, onAction: () => { handleDeleteFeed(feed); } },
  ], [handleOpenEditFeed, handleToggleMute, handleDeleteFeed]);

  const handleTagContextMenu = useCallback((e: React.MouseEvent, tag: RssTagCount) => {
    e.preventDefault();
    setTagMenu({
      x: e.clientX,
      y: e.clientY,
      items: withClose(buildTagMenuItems(tag), () => setTagMenu(null)),
    });
  }, [buildTagMenuItems]);

  const handleFeedContextMenu = useCallback((e: React.MouseEvent, feed: RssFeed) => {
    e.preventDefault();
    setFeedMenu({
      x: e.clientX,
      y: e.clientY,
      items: withClose(buildFeedMenuItems(feed), () => setFeedMenu(null)),
    });
  }, [buildFeedMenuItems]);

  const sidebarModel = useMemo<SidebarModel>(() => buildRssSidebarModel({
    sidebarMode,
    feeds,
    feedsLoading,
    categories,
    tagsList,
    selectedFeedId,
    selectedTagId,
    collapsedCategories,
  }), [
    sidebarMode, feeds, feedsLoading, categories, tagsList,
    selectedFeedId, selectedTagId, collapsedCategories,
  ]);

  const { hostSidebar } = useSidebarHost({
    ctx,
    model: sidebarModel,
    onAction: (action, host) => dispatchRssSidebarAction(action, {
      resourceKey,
      categories,
      feeds,
      tagsList,
      collapsedCategories,
      bridge: stateBridge,
      setCollapsedCategories,
      handlers: {
        setSidebarMode,
        openAddFeed,
        setSelectedFeedId,
        setSelectedTagId,
        buildFeedMenuItems,
        buildTagMenuItems,
      },
      presentMenu: (token, items) => host.presentMenu(token, items),
    }),
  });
  // The page's own feed sidebar is for mounts the host gives no sidebar (a modal or an embedded
  // view). While the host has not answered yet, show neither: drawing it at once flashed the
  // old in-page sidebar, with its "No feeds yet" start, before the host sidebar took over.
  const hostMaySidebar = typeof ctx.sdk?.workspaces?.setSidebar === "function";
  const [sidebarWaitOver, setSidebarWaitOver] = useState(!hostMaySidebar);
  useEffect(() => {
    if (!hostMaySidebar) return;
    const timer = window.setTimeout(() => setSidebarWaitOver(true), OWN_SIDEBAR_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [hostMaySidebar]);
  const showOwnSidebar = !hostSidebar && sidebarWaitOver;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const check = () => {
      const width = el.offsetWidth;
      // A hidden Workspace tab has no layout. Keep its current mode so
      // parking the tab does not replace the mounted reading pane.
      if (width > 0) setNarrow(width < 320 + (showOwnSidebar ? sidebarWidth : 0) + articleListWidth);
    };
    check();
    const ro = new ResizeObserver(() => check());
    ro.observe(el);
    return () => ro.disconnect();
  }, [sidebarWidth, articleListWidth, showOwnSidebar]);

  // Group feeds by category
  const feedsByCategory = useMemo(() => {
    const catMap = new Map<string | null, RssFeed[]>();
    for (const feed of feeds) {
      const key = feed.categoryId;
      if (!catMap.has(key)) catMap.set(key, []);
      catMap.get(key)!.push(feed);
    }
    return catMap;
  }, [feeds]);

  const totalUnread = useMemo(() => feeds.reduce((sum, f) => sum + f.unreadCount, 0), [feeds]);
  const selectedArticle = selectedArticleResult?.id === expandedArticleId
    ? withEdits(selectedArticleResult)
    : articles.find((article) => article.id === expandedArticleId) ?? null;
  // While the page comes back (tab switch) it shows nothing rather than a passing
  // "Loading…" or "Select an article" message (owner, 2026-12-12).
  const readingPending = !selectedArticle
    && (!stateHydrated || (!!expandedArticleId && (selectedArticleLoading || articlesLoading)));

  const feedNameMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const f of feeds) m.set(f.id, f.title);
    return m;
  }, [feeds]);

  const feedFaviconMap = useMemo(() => {
    const m = new Map<string, string | null>();
    for (const f of feeds) m.set(f.id, faviconSrc(f.faviconData));
    return m;
  }, [feeds]);

  // Close feed dropdown on outside click
  useEffect(() => {
    if (!feedDropdownOpen) return;
    const handler = () => setFeedDropdownOpen(false);
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [feedDropdownOpen]);

  // Selected feed label for narrow dropdown
  const selectedFeedLabel = selectedFeedId
    ? feeds.find((f) => f.id === selectedFeedId)?.title ?? "Feed"
    : "All Feeds";

  // ── Narrow mode layout ───────────────────────────────────────────
  if (narrow) {
    return (
      <div ref={containerRef} className="comp-rss-articles comp-rss-articles--narrow flex flex-col h-full bg-background relative">
        {narrowReadingOpen && selectedArticle ? (
          /* Reading view (full screen) */
          <div className="comp-rss-articles__narrow-reading flex flex-col h-full">
            <div
              className="comp-rss-articles__narrow-reading-header flex items-center gap-2 px-2 shrink-0 border-b border-foreground/[0.06]"
              style={{ height: "var(--toolbar-height)" }}
            >
              <button
                onClick={() => setNarrowReadingOpen(false)}
                className="comp-rss-articles__narrow-back flex h-7 items-center gap-1 rounded pl-1.5 pr-2 hover:bg-foreground/[0.06] opacity-70 hover:opacity-100"
                title="Back to list"
              >
                <ArrowLeft size={14} />
                <span>Back</span>
              </button>
              <span className="flex-1" />
              <button
                className={`comp-rss-articles__star-btn shrink-0 p-1 rounded hover:bg-foreground/10 ${selectedArticle.isStarred ? "text-yellow-500" : "opacity-70"}`}
                onClick={() => handleToggleStar(selectedArticle.id, selectedArticle.isStarred)}
              >
                <Star size={14} fill={selectedArticle.isStarred ? "currentColor" : "none"} />
              </button>
            </div>
            <div className="flex-1 min-h-0">
              <RssArticleIframe
                ctx={ctx}
                article={selectedArticle}
                feedName={feedNameMap.get(selectedArticle.feedId) ?? undefined}
                state={state}
              />
            </div>
          </div>
        ) : (
          /* List view */
          <>
            {/* Feed dropdown + toolbar */}
            <div
              className="comp-rss-articles__narrow-header flex items-center gap-1.5 px-2 shrink-0 border-b border-foreground/[0.06]"
              style={{ height: "var(--toolbar-height)" }}
            >
              {showOwnSidebar && (
              <div className="comp-rss-articles__narrow-feed-picker relative min-w-0">
                <button
                  onClick={() => setFeedDropdownOpen((v) => !v)}
                  className="comp-rss-articles__narrow-feed-btn flex max-w-full items-center gap-1.5 rounded border border-border/40 px-2 py-0.5 hover:bg-foreground/[0.04]"
                >
                  <Rss size={12} className="shrink-0 opacity-70" />
                  <span className="truncate" style={{ maxWidth: 140 }}>{selectedFeedLabel}</span>
                  <ChevronDown size={10} className="opacity-70 shrink-0" />
                </button>
                {feedDropdownOpen && (
                  <div
                    className="comp-rss-articles__narrow-feed-dropdown absolute top-full left-0 mt-1 z-50 rounded-lg border border-border bg-background shadow-md overflow-hidden max-h-[300px] overflow-y-auto"
                    style={{ minWidth: 200 }}
                    onMouseDown={(e) => e.stopPropagation()}
                  >
                    <button
                      onClick={() => { setSelectedFeedId(null); setFeedDropdownOpen(false); }}
                      className={`comp-rss-articles__narrow-feed-option flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-foreground/[0.06] ${!selectedFeedId ? "bg-foreground/[0.06]" : ""}`}
                    >
                      <Rss size={13} className="shrink-0 opacity-70" />
                      <span className="truncate flex-1">All Feeds</span>
                      {totalUnread > 0 && (
                        <span className="shrink-0 rounded-full bg-foreground/10 px-1.5 py-0.5 text-[10px] leading-tight font-medium">{totalUnread}</span>
                      )}
                    </button>
                    {feeds.map((feed) => (
                      <button
                        key={feed.id}
                        onClick={() => { setSelectedFeedId(feed.id); setFeedDropdownOpen(false); }}
                        className={`comp-rss-articles__narrow-feed-option flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-foreground/[0.06] ${selectedFeedId === feed.id ? "bg-foreground/[0.06]" : ""} ${feed.isMuted ? "opacity-70" : ""}`}
                      >
                        {feed.faviconData ? (
                          <RemoteMedia
                            src={feed.faviconData}
                            resourceId={feed.id}
                            kind="image"
                            alt=""
                            className="w-3.5 h-3.5 rounded shrink-0"
                            fallback={<Rss size={13} className="shrink-0 opacity-70" />}
                          />
                        ) : (
                          <Rss size={13} className="shrink-0 opacity-70" />
                        )}
                        <span className="truncate flex-1">{feed.title}</span>
                        {feed.unreadCount > 0 && (
                          <span className="shrink-0 rounded-full bg-foreground/10 px-1.5 py-0.5 text-[10px] leading-tight font-medium">{feed.unreadCount}</span>
                        )}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              )}

              <button
                type="button"
                onClick={openAddFeed}
                className="comp-rss-articles__add-feed-btn flex h-6 w-6 shrink-0 items-center justify-center rounded opacity-70 hover:bg-foreground/[0.08] hover:opacity-100"
                aria-label="Add Feed"
                title="Add Feed"
              >
                <Plus size={13} />
              </button>

              <div className="flex-1" />

              <div className="comp-rss-articles__narrow-actions flex items-center gap-1 shrink-0">
                <SegmentedToggle<FilterMode>
                  value={filterMode}
                  onChange={setFilterMode}
                  options={FILTER_OPTIONS}
                  size="sm"
                />
                <ListViewToggle value={listView} onChange={setListView} />
                <button
                  className="flex items-center justify-center w-6 h-6 rounded hover:bg-foreground/[0.06] opacity-70 hover:opacity-100"
                  onClick={handleRefreshAll}
                  disabled={refreshing}
                  title="Refresh"
                >
                  <RefreshCw size={13} className={refreshing ? "animate-spin" : ""} />
                </button>
              </div>
            </div>

            {/* Search */}
            <div className="comp-rss-articles__narrow-search px-2 py-1.5 border-b border-foreground/[0.06]">
              <div className="relative">
                <Search size={12} className="absolute left-2 top-1/2 -translate-y-1/2 opacity-70 pointer-events-none" />
                <Input
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search all articles..."
                  className="h-6 pl-7 pr-2"
                />
              </div>
            </div>

            {/* Article list */}
            <div className="comp-rss-articles__narrow-list flex-1 overflow-y-auto">
              {articlesLoading ? null : articles.length === 0 ? (
                <div className="flex items-center justify-center h-full opacity-70">No articles found</div>
              ) : null}
              {articles.map((article) => (
                <ArticleItem
                  key={article.id}
                  view={listView}
                  ctx={ctx}
                  fill={readerFill}
                  source={ctx.resourceId}
                  article={article}
                  feedName={feedNameMap.get(article.feedId) ?? ""}
                  feedFavicon={feedFaviconMap.get(article.feedId)}
                  isSelected={expandedArticleId === article.id}
                  onClick={() => handleArticleClick(article)}
                  onToggleStar={() => handleToggleStar(article.id, article.isStarred)}
                />
              ))}
            </div>
          </>
        )}

        {/* Context menu + modals (shared) */}
        <ContextMenu state={feedMenu} onClose={() => setFeedMenu(null)} />
        <ContextMenu state={tagMenu} onClose={() => setTagMenu(null)} />
        <Modal open={addFeedOpen} onClose={() => setAddFeedOpen(false)} maxWidth={480}>
          <Modal.Header>Add Feed</Modal.Header>
          <Modal.Body>
            <div className="flex flex-col gap-3">
              <div>
                <label className="block mb-1 opacity-70">Feed URL</label>
                <Input value={addFeedUrl} onChange={(e) => setAddFeedUrl(e.target.value)} placeholder="https://example.com/feed.xml" onKeyDown={(e) => { if (e.key === "Enter") handleAddFeed(); }} />
              </div>
              <div>
                <label className="block mb-1 opacity-70">Category (optional)</label>
                <CategorySelector
                  value={addFeedCategoryId || null}
                  onChange={(id) => setAddFeedCategoryId(id ?? "")}
                  options={categories.map((c) => ({ id: c.id, name: c.name }))}
                  onCreate={createCategoryFromSelector}
                />
              </div>
              {addFeedError && <p className="text-red-500">{addFeedError}</p>}
            </div>
          </Modal.Body>
          <Modal.Footer>
            <Button variant="outline" onClick={() => setAddFeedOpen(false)} disabled={addFeedLoading}>Cancel</Button>
            <Button onClick={handleAddFeed} disabled={addFeedLoading || !addFeedUrl.trim()}>{addFeedLoading ? "Adding..." : "Add Feed"}</Button>
          </Modal.Footer>
        </Modal>
        <Modal open={!!editFeed} onClose={() => setEditFeed(null)} maxWidth={480}>
          <Modal.Header>Edit Feed</Modal.Header>
          <Modal.Body>
            <div className="flex flex-col gap-3">
              <div><label className="block mb-1 opacity-70">Title</label><Input value={editTitle} onChange={(e) => setEditTitle(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") handleSaveEditFeed(); }} /></div>
              <div><label className="block mb-1 opacity-70">URL</label><Input value={editFeed?.url ?? ""} disabled className="opacity-70" /></div>
              <div>
                <label className="block mb-1 opacity-70">Category</label>
                <CategorySelector
                  value={editCategoryId || null}
                  onChange={(id) => setEditCategoryId(id ?? "")}
                  options={categories.map((c) => ({ id: c.id, name: c.name }))}
                  onCreate={createCategoryFromSelector}
                />
              </div>
            </div>
          </Modal.Body>
          <Modal.Footer>
            <Button variant="outline" onClick={() => setEditFeed(null)} disabled={editSaving}>Cancel</Button>
            <Button onClick={handleSaveEditFeed} disabled={editSaving}>{editSaving ? "Saving..." : "Save"}</Button>
          </Modal.Footer>
        </Modal>
      </div>
    );
  }

  // ── Wide mode layout (3 columns) ─────────────────────────────────
  return (
    <div ref={containerRef} className="comp-rss-articles flex h-full bg-background relative">
      {/* Sidebar — header stays fixed; feed list scrolls with persisted
          scrollTop (Pattern A). Single key per applet. The Scroll
          component's hydrate-with-retry restores the position once
          listFeeds resolves and the rows have laid out. */}
      {showOwnSidebar && (
      <>
      <div
        className="comp-rss-articles__sidebar flex flex-col shrink-0 border-r border-foreground/[0.06] select-none"
        style={{ width: sidebarWidth }}
      >
        <div
          className="comp-rss-articles__sidebar-header flex items-center gap-2 px-2 border-b border-foreground/[0.06] shrink-0"
          style={{ height: "var(--toolbar-height)" }}
        >
          <SegmentedToggle<SidebarMode>
            value={sidebarMode}
            onChange={setSidebarMode}
            options={SIDEBAR_MODE_OPTIONS}
            size="sm"
            stateId={`rss:${resourceKey}:sidebar-mode`}
          />
          <div className="flex-1" />
          {sidebarMode === "feeds" && (
            <button
              onClick={openAddFeed}
              className="comp-rss-articles__add-feed-btn shrink-0 flex items-center justify-center w-5 h-5 rounded hover:bg-foreground/[0.08] opacity-70 hover:opacity-100"
              title="Add Feed"
            >
              <Plus size={13} />
            </button>
          )}
        </div>

        {sidebarMode === "feeds" ? (
          <Scroll
            stateId={`rss:${resourceKey}:feeds-scroll`}
            loading={feedsLoading}
            className="comp-rss-articles__sidebar-scroll flex-1 min-h-0 flex flex-col"
          >
            {/* All Feeds item */}
            <div
              className={`comp-rss-articles__feed-item flex items-center gap-2 px-3 cursor-pointer hover:bg-foreground/[0.04] shrink-0 ${!selectedFeedId ? "bg-foreground/[0.06]" : ""}`}
              style={{ height: "var(--toolbar-height)" }}
              onClick={() => setSelectedFeedId(null)}
            >
              <Rss size={14} className="shrink-0 opacity-70" />
              <span className={`comp-rss-articles__feed-all-label flex-1 truncate ${!selectedFeedId ? "font-medium" : "opacity-70"}`}>
                All Feeds
              </span>
              {totalUnread > 0 && (
                <span className="comp-rss-articles__sidebar-badge shrink-0 rounded-full bg-foreground/10 px-1.5 py-0.5 text-[10px] leading-tight font-medium">
                  {totalUnread}
                </span>
              )}
            </div>

            {(feedsByCategory.get(null) ?? []).map((feed) => (
              <FeedSidebarItem
                key={feed.id}
                feed={feed}
                isSelected={selectedFeedId === feed.id}
                onClick={() => setSelectedFeedId(feed.id)}
                onContextMenu={(e) => handleFeedContextMenu(e, feed)}
              />
            ))}

            {categories.map((cat) => {
              const catFeeds = feedsByCategory.get(cat.id) ?? [];
              if (catFeeds.length === 0) return null;
              return (
                <CategoryGroup key={cat.id} category={cat} feeds={catFeeds} resourceKey={resourceKey} selectedFeedId={selectedFeedId} onSelectFeed={setSelectedFeedId} onFeedContextMenu={handleFeedContextMenu} />
              );
            })}

            

            {!feedsLoading && feeds.length === 0 && (
              <div className="comp-rss-articles__sidebar-empty flex flex-col items-center justify-center flex-1 gap-3 px-4 py-8">
                <Rss size={28} className="opacity-70" />
                <p className="comp-rss-articles__sidebar-empty-text text-center opacity-70 leading-relaxed">
                  No feeds yet. Add your first RSS or Atom feed to start reading.
                </p>
                <Button
                  size="sm"
                  onClick={openAddFeed}
                >
                  <Plus size={13} />
                  Add Feed
                </Button>
              </div>
            )}
          </Scroll>
        ) : (
          <Scroll
            stateId={`rss:${resourceKey}:tags-scroll`}
            className="comp-rss-articles__sidebar-scroll flex-1 min-h-0 flex flex-col"
          >
            {tagsList.length === 0 ? (
              <div className="comp-rss-articles__sidebar-empty flex flex-col items-center justify-center flex-1 px-4 py-8 opacity-70">
                No tags yet. Tag an article from its reading view.
              </div>
            ) : (
              tagsList.map((t) => (
                <TagSidebarItem
                  key={t.id}
                  tag={t}
                  isSelected={selectedTagId === t.id}
                  onClick={() => setSelectedTagId(t.id)}
                  onContextMenu={(e) => handleTagContextMenu(e, t)}
                />
              ))
            )}
          </Scroll>
        )}
      </div>

      {/* Resize handle */}
      <ResizeHandle
        edge="right"
        {...sidebarHandleProps}
        className="absolute top-0 z-50 h-full w-[12px] cursor-col-resize outline-none"
        style={{ left: sidebarWidth - 6 }}
      />
      </>
      )}

      {/* Article list column */}
      <div
        className="comp-rss-articles__list-col flex flex-col shrink-0 border-r border-foreground/[0.06]"
        style={{ width: articleListWidth }}
      >
        {/* Toolbar */}
        <div
          className="comp-rss-articles__toolbar flex items-center gap-1.5 px-2 shrink-0 border-b border-foreground/[0.06]"
          style={{ height: "var(--toolbar-height)" }}
        >
          <div className="comp-rss-articles__filters flex items-center">
            <SegmentedToggle<FilterMode>
              value={filterMode}
              onChange={setFilterMode}
              options={FILTER_OPTIONS}
              size="sm"
            />
          </div>
          <ListViewToggle value={listView} onChange={setListView} />

          <div className="flex-1" />

          <div className="comp-rss-articles__actions flex items-center gap-0.5 shrink-0">
            <button
              className="comp-rss-articles__refresh-btn flex items-center justify-center w-6 h-6 rounded hover:bg-foreground/[0.06] opacity-70 hover:opacity-100"
              onClick={handleRefreshAll}
              disabled={refreshing}
              title="Refresh all feeds"
            >
              <RefreshCw size={13} className={refreshing ? "animate-spin" : ""} />
            </button>
            <button
              className="comp-rss-articles__mark-all-btn flex items-center justify-center w-6 h-6 rounded hover:bg-foreground/[0.06] opacity-70 hover:opacity-100"
              onClick={handleMarkAllRead}
              title="Mark all as read"
            >
              <CheckCheck size={13} />
            </button>
          </div>
        </div>

        {/* Search bar */}
        <div className="comp-rss-articles__search-bar px-2 py-1.5 border-b border-foreground/[0.06]">
          <div className="comp-rss-articles__search relative">
            <Search size={12} className="absolute left-2 top-1/2 -translate-y-1/2 opacity-70 pointer-events-none" />
            <Input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search all articles..."
              className="comp-rss-articles__search-input h-6 pl-7 pr-2"
            />
          </div>
        </div>

        {/* Article list — scroll persisted under a single key per
            (resource, feed). Switching feeds is a different scope so
            each feed remembers where the user was. `loading` defers the
            restore until `listArticles` resolves, otherwise the rAF
            retry would race the empty list and apply the saved
            scrollTop against zero scrollHeight. */}
        <Scroll
          stateId={`rss:${resourceKey}:articles-scroll:${selectedFeedId ?? "_all_"}:${filterMode}`}
          loading={articlesLoading}
          className="comp-rss-articles__list flex-1 min-h-0"
        >
          {articlesLoading ? null : articles.length === 0 ? (
            <div className="comp-rss-articles__empty flex items-center justify-center h-full opacity-70">
              No articles found
            </div>
          ) : null}
          {articles.map((article) => (
            <ArticleItem
              key={article.id}
              view={listView}
              ctx={ctx}
              fill={readerFill}
              source={ctx.resourceId}
              article={article}
              feedName={feedNameMap.get(article.feedId) ?? ""}
              feedFavicon={feedFaviconMap.get(article.feedId)}
              isSelected={expandedArticleId === article.id}
              onClick={() => handleArticleClick(article)}
              onToggleStar={() => handleToggleStar(article.id, article.isStarred)}
            />
          ))}
        </Scroll>
      </div>

      {/* Article list resize handle */}
      <ResizeHandle
        edge="right"
        {...articleListHandleProps}
        className="absolute top-0 z-40 h-full w-[12px] cursor-col-resize outline-none"
        style={{ left: (showOwnSidebar ? sidebarWidth : 0) + articleListWidth - 6 }}
      />

      {/* Reading pane (3rd column) */}
      <div className="comp-rss-articles__reading-pane flex flex-col flex-1 min-w-0">
        {selectedArticle ? (
          <RssArticleIframe
            ctx={ctx}
            article={selectedArticle}
            feedName={feedNameMap.get(selectedArticle.feedId) ?? undefined}
                state={state}
          />
        ) : readingPending ? null : (
          <div className="comp-rss-articles__reading-empty flex items-center justify-center h-full opacity-70">
            Select an article to read
          </div>
        )}
      </div>

      {/* Feed context menu */}
      <ContextMenu
        state={feedMenu}
        onClose={() => setFeedMenu(null)}
      />

      {/* Tag context menu */}
      <ContextMenu
        state={tagMenu}
        onClose={() => setTagMenu(null)}
      />

      {/* Edit Tag Modal */}
      <Modal open={!!editTag} onClose={() => setEditTag(null)} maxWidth={420}>
        <Modal.Header>Edit Tag</Modal.Header>
        <Modal.Body>
          <div className="comp-rss-articles__edit-tag flex flex-col gap-3">
            <div>
              <label className="block mb-1 opacity-70">Name</label>
              <Input
                value={editTagName}
                onChange={(e) => setEditTagName(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") void handleSaveEditTag(); }}
              />
            </div>
            <div>
              <label className="block mb-2 opacity-70">Color</label>
              <div className="comp-rss-articles__edit-tag-palette grid gap-1.5" style={{ gridTemplateColumns: "repeat(12, minmax(0, 1fr))" }}>
                <button
                  type="button"
                  onClick={() => setEditTagColor("")}
                  className={`w-5 h-5 rounded-full border-2 flex items-center justify-center ${editTagColor === "" ? "border-foreground/60" : "border-foreground/20 hover:border-foreground/40"}`}
                  title="No color"
                >
                  <span className="opacity-70">×</span>
                </button>
                {TAG_PALETTE.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setEditTagColor(c)}
                    className={`w-5 h-5 rounded-full border-2 ${editTagColor === c ? "border-foreground/60 scale-110" : "border-foreground/10 hover:border-foreground/30"}`}
                    style={{ backgroundColor: c }}
                    title={c}
                  />
                ))}
              </div>
            </div>
          </div>
        </Modal.Body>
        <Modal.Footer>
          <Button variant="outline" onClick={() => setEditTag(null)} disabled={editTagSaving}>Cancel</Button>
          <Button onClick={handleSaveEditTag} disabled={editTagSaving || !editTagName.trim()}>
            {editTagSaving ? "Saving..." : "Save"}
          </Button>
        </Modal.Footer>
      </Modal>

      {/* Add Feed Modal */}
      <Modal open={addFeedOpen} onClose={() => setAddFeedOpen(false)} maxWidth={480}>
        <Modal.Header>Add Feed</Modal.Header>
        <Modal.Body>
          <div className="comp-rss-articles__add-modal flex flex-col gap-3">
            <div className="comp-rss-articles__add-modal-field">
              <label className="comp-rss-articles__add-modal-label block mb-1 opacity-70">Feed URL</label>
              <Input
                value={addFeedUrl}
                onChange={(e) => setAddFeedUrl(e.target.value)}
                placeholder="https://example.com/feed.xml"
                onKeyDown={(e) => { if (e.key === "Enter") handleAddFeed(); }}
              />
            </div>
            <div className="comp-rss-articles__add-modal-field">
              <label className="comp-rss-articles__add-modal-label block mb-1 opacity-70">Category (optional)</label>
              <CategorySelector
                value={addFeedCategoryId || null}
                onChange={(id) => setAddFeedCategoryId(id ?? "")}
                options={categories.map((c) => ({ id: c.id, name: c.name }))}
                onCreate={createCategoryFromSelector}
              />
            </div>
            {addFeedError && <p className="comp-rss-articles__add-modal-error text-red-500">{addFeedError}</p>}
          </div>
        </Modal.Body>
        <Modal.Footer>
          <Button variant="outline" onClick={() => setAddFeedOpen(false)} disabled={addFeedLoading}>Cancel</Button>
          <Button onClick={handleAddFeed} disabled={addFeedLoading || !addFeedUrl.trim()}>
            {addFeedLoading ? "Adding..." : "Add Feed"}
          </Button>
        </Modal.Footer>
      </Modal>

      {/* Edit Feed Modal */}
      <Modal open={!!editFeed} onClose={() => setEditFeed(null)} maxWidth={480}>
        <Modal.Header>Edit Feed</Modal.Header>
        <Modal.Body>
          <div className="comp-rss-articles__edit-modal flex flex-col gap-3">
            <div className="comp-rss-articles__edit-modal-field">
              <label className="comp-rss-articles__edit-modal-label block mb-1 opacity-70">Title</label>
              <Input
                value={editTitle}
                onChange={(e) => setEditTitle(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") handleSaveEditFeed(); }}
              />
            </div>
            <div className="comp-rss-articles__edit-modal-field">
              <label className="comp-rss-articles__edit-modal-label block mb-1 opacity-70">URL</label>
              <Input value={editFeed?.url ?? ""} disabled className="opacity-70" />
            </div>
            <div className="comp-rss-articles__edit-modal-field">
              <label className="comp-rss-articles__edit-modal-label block mb-1 opacity-70">Category</label>
              <CategorySelector
                value={editCategoryId || null}
                onChange={(id) => setEditCategoryId(id ?? "")}
                options={categories.map((c) => ({ id: c.id, name: c.name }))}
                onCreate={createCategoryFromSelector}
              />
            </div>
          </div>
        </Modal.Body>
        <Modal.Footer>
          <Button variant="outline" onClick={() => setEditFeed(null)} disabled={editSaving}>Cancel</Button>
          <Button onClick={handleSaveEditFeed} disabled={editSaving}>
            {editSaving ? "Saving..." : "Save"}
          </Button>
        </Modal.Footer>
      </Modal>
    </div>
  );
}

// ── Sidebar sub-components ─────────────────────────────────────────

function TagSidebarItem({
  tag,
  isSelected,
  onClick,
  onContextMenu,
}: {
  tag: RssTagCount;
  isSelected: boolean;
  onClick: () => void;
  onContextMenu?: (e: React.MouseEvent) => void;
}) {
  return (
    <div
      className={`comp-rss-articles__tag-item flex items-center gap-2 px-3 cursor-pointer hover:bg-foreground/[0.04] shrink-0 ${isSelected ? "bg-foreground/[0.06]" : ""}`}
      style={{ height: "var(--toolbar-height)" }}
      onClick={onClick}
      onContextMenu={onContextMenu}
    >
      <span
        className="comp-rss-articles__tag-dot w-2 h-2 rounded-full shrink-0 border border-foreground/15"
        style={{ backgroundColor: tag.color || "transparent" }}
      />
      <span className={`comp-rss-articles__tag-name flex-1 truncate ${isSelected ? "font-medium" : "opacity-70"}`}>
        {tag.name}
      </span>
      {tag.articleCount > 0 && (
        <span className="comp-rss-articles__tag-count shrink-0 rounded-full bg-foreground/10 px-1.5 py-0.5 text-[10px] leading-tight font-medium">
          {tag.articleCount}
        </span>
      )}
    </div>
  );
}

function FeedSidebarItem({
  feed,
  isSelected,
  onClick,
  onContextMenu,
}: {
  feed: RssFeed;
  isSelected: boolean;
  onClick: () => void;
  onContextMenu?: (e: React.MouseEvent) => void;
}) {
  return (
    <div
      className={`comp-rss-articles__feed-item group/feed flex items-center gap-2 px-3 cursor-pointer hover:bg-foreground/[0.04] ${isSelected ? "bg-foreground/[0.06]" : ""} ${feed.isMuted ? "opacity-70" : ""}`}
      style={{ height: "var(--toolbar-height)" }}
      onClick={onClick}
      onContextMenu={onContextMenu}
    >
      {feed.faviconData ? (
        <div className="comp-rss-articles__feed-icon w-3.5 h-3.5 rounded overflow-hidden shrink-0">
          <RemoteMedia
            src={feed.faviconData}
            resourceId={feed.id}
            kind="image"
            alt=""
            className="w-full h-full"
            fallback={<Rss size={14} className="shrink-0 opacity-70" />}
          />
        </div>
      ) : (
        <Rss size={14} className="shrink-0 opacity-70" />
      )}
      <span className={`comp-rss-articles__feed-name flex-1 truncate ${isSelected ? "font-medium" : "opacity-70"}`}>
        {feed.title}
      </span>
      {feed.isMuted && (
        <BellOff size={11} className="comp-rss-articles__feed-muted-icon shrink-0 opacity-70" />
      )}
      {feed.unreadCount > 0 && (
        <span className="comp-rss-articles__feed-badge shrink-0 rounded-full bg-foreground/10 px-1.5 py-0.5 text-[10px] leading-tight font-medium">
          {feed.unreadCount}
        </span>
      )}
    </div>
  );
}

function CategoryGroup({
  category,
  feeds,
  resourceKey,
  selectedFeedId,
  onSelectFeed,
  onFeedContextMenu,
}: {
  category: RssCategory;
  feeds: RssFeed[];
  resourceKey: string;
  selectedFeedId: string | null;
  onSelectFeed: (id: string) => void;
  onFeedContextMenu?: (e: React.MouseEvent, feed: RssFeed) => void;
}) {
  // Per-category collapse — Pattern A. Each row gets its own
  // `applet_state[ui:rss:<resourceKey>:cat:<id>:collapsed]` slot via the
  // bridge; cascade-deletes with the resource.
  const [collapsed, setCollapsed] = useStatefulId<boolean>(
    `rss:${resourceKey}:cat:${category.id}:collapsed`,
    false,
  );
  return (
    <div className="comp-rss-articles__category">
      <div
        className="comp-rss-articles__category-header flex items-center gap-1 px-3 cursor-pointer opacity-70 hover:opacity-100"
        style={{ height: "var(--toolbar-height)" }}
        onClick={() => setCollapsed(!collapsed)}
      >
        {collapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
        <span className="comp-rss-articles__category-name font-medium truncate">{category.name}</span>
      </div>
      {!collapsed &&
        feeds.map((feed) => (
          <FeedSidebarItem
            key={feed.id}
            feed={feed}
            isSelected={selectedFeedId === feed.id}
            onClick={() => onSelectFeed(feed.id)}
            onContextMenu={onFeedContextMenu ? (e) => onFeedContextMenu(e, feed) : undefined}
          />
        ))}
    </div>
  );
}

// ── Article row ────────────────────────────────────────────────────

const LIST_VIEW_OPTIONS = [
  { value: "feed" as const, label: <LayoutList size={13} aria-hidden="true" />, title: "Feed view" },
  { value: "inbox" as const, label: <List size={13} aria-hidden="true" />, title: "Inbox view" },
];

function ListViewToggle({ value, onChange }: { value: ListView; onChange: (value: ListView) => void }) {
  return (
    <div className="comp-rss-articles__view-toggle flex items-center shrink-0">
      <SegmentedToggle<ListView> aria-label="Article list view" value={value} onChange={onChange} options={LIST_VIEW_OPTIONS} size="sm" />
    </div>
  );
}

interface ArticleItemProps {
  article: RssArticle;
  feedName: string;
  feedFavicon?: string | null;
  isSelected: boolean;
  onClick: () => void;
  onToggleStar: () => void;
  /** Owning resource, for the context anchor. */
  source?: string;
}

function contextAnchor(article: RssArticle, source?: string) {
  return {
    "data-rp-id": article.id,
    "data-rp-type": "rss.article",
    "data-rp-label": article.title ?? "",
    ...(source ? { "data-rp-source": source } : {}),
  };
}

function ArticleItem({ view, ctx, fill, ...props }: ArticleItemProps & { view: ListView; ctx: AppletCtx; fill: ReaderFill }) {
  return view === "feed" ? <ArticleCard ctx={ctx} fill={fill} {...props} /> : <ArticleRow {...props} />;
}

interface ReaderFill {
  previews: Record<string, ReaderPreview>;
  request: (article: RssArticle) => void;
}

/** How long the page waits for the host sidebar before it draws its own (a modal or embedded mount). */
const OWN_SIDEBAR_WAIT_MS = 1000;

/** In-flight Reader reads at once while cards fill. */
const FILL_CONCURRENCY = 2;

/** Reads the publisher page of Feed view cards that have no kept Reader extraction, as they come
 *  into view: at most two at a time, each article once per page session. The extraction is kept
 *  by the backend, so later lists carry it; this session shows it at once from `previews`. */
function useReaderFill(ctx: AppletCtx, enabled: boolean): ReaderFill {
  const [previews, setPreviews] = useState<Record<string, ReaderPreview>>({});
  const tried = useRef(new Set<string>());
  const queue = useRef<RssArticle[]>([]);
  const running = useRef(0);
  const pump = useCallback(() => {
    while (running.current < FILL_CONCURRENCY && queue.current.length > 0) {
      const article = queue.current.shift()!;
      running.current += 1;
      (ctx.methods["@rightplace/rss-feed.fetchReaderContent"]({ article_id: article.id }) as Promise<{ content_html: string | null }>)
        .then((result) => {
          if (!result?.content_html) return;
          const preview = readerPreview(result.content_html, article.author);
          setPreviews((prev) => ({ ...prev, [article.id]: preview }));
        })
        .catch(() => { /* The card keeps the feed's text. */ })
        .finally(() => {
          running.current -= 1;
          pump();
        });
    }
  }, [ctx]);
  const request = useCallback((article: RssArticle) => {
    if (!enabled || !article.link || article.readerExcerpt || tried.current.has(article.id)) return;
    tried.current.add(article.id);
    queue.current.push(article);
    pump();
  }, [enabled, pump]);
  return useMemo(() => ({ previews, request }), [previews, request]);
}

/** Calls `onVisible` once, the first time the element is on screen. */
function useOnVisible(onVisible: () => void) {
  const ref = useRef<HTMLDivElement | null>(null);
  const callback = useRef(onVisible);
  callback.current = onVisible;
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        observer.disconnect();
        callback.current();
      }
    }, { threshold: 0.1 });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return ref;
}

/** The card image as a local address, loaded the way the reading pane loads article images; null until ready. */
function useCardImage(ctx: AppletCtx, articleId: string, url: string | null): string | null {
  const [local, setLocal] = useState<string | null>(null);
  useEffect(() => {
    setLocal(null);
    const media = ctx.sdk.remoteMedia;
    if (!url || !media) return;
    let cancelled = false;
    media.acquire(articleId, url, "article").then((result) => {
      if (!cancelled && result.status === "ok" && result.mime.startsWith("image/")) setLocal(result.localUrl);
    }).catch(() => { /* No image: the card shows text only. */ });
    return () => { cancelled = true; };
  }, [ctx, articleId, url]);
  return local;
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}

function StarButton({ starred, onToggle }: { starred: boolean; onToggle: () => void }) {
  return (
    <button
      className={`comp-rss-articles__star-btn shrink-0 p-1 rounded hover:bg-foreground/10 ${starred ? "text-yellow-500" : "opacity-70"}`}
      onClick={(e) => { e.stopPropagation(); onToggle(); }}
      title={starred ? "Unstar" : "Star"}
    >
      <Star size={14} fill={starred ? "currentColor" : "none"} />
    </button>
  );
}

// Inline so the card does not depend on utility classes the host stylesheet may not ship.
const CARD_IMAGE_STYLE = { maxHeight: 220, objectFit: "cover", display: "block" } as const;
const CARD_STYLE = { padding: "20px 18px", gap: 14 } as const;
const AVATAR_STYLE = { width: 24, height: 24, objectFit: "cover" } as const;
const CARD_TITLE_STYLE = { fontSize: 17, lineHeight: 1.35 } as const;
const CARD_BODY_TEXT_STYLE = { fontSize: 15, lineHeight: 1.55 } as const;
const CARD_BODY_STYLE = { display: "-webkit-box", WebkitLineClamp: 5, WebkitBoxOrient: "vertical", overflow: "hidden", ...CARD_BODY_TEXT_STYLE } as const;

/** Feed view: a social-style card with the title, then the summary or the article start (5 lines). */
function ArticleCard({ ctx, fill, article, feedName, feedFavicon, isSelected, onClick, onToggleStar, source }: ArticleItemProps & { ctx: AppletCtx; fill: ReaderFill }) {
  // Reader first: the kept extraction (from the list, or read now as the card came into view),
  // else the feed's own text.
  const html = article.contentHtml || article.description;
  const filled = fill.previews[article.id];
  const body = article.summary ?? filled?.excerpt ?? article.readerExcerpt ?? cardExcerpt(html);
  const image = useCardImage(ctx, article.id, filled?.image ?? article.readerImage ?? firstImageSrc(html));
  const portrait = filled?.authorImage ?? article.authorImage;
  const visibleRef = useOnVisible(() => fill.request(article));
  const author = article.author?.trim() || null;
  return (
    <div
      {...contextAnchor(article, source)}
      ref={visibleRef}
      className={`comp-rss-articles__card flex flex-col cursor-pointer border-b border-foreground/[0.06] hover:bg-foreground/[0.04] ${isSelected ? "bg-foreground/[0.06]" : ""}`}
      style={CARD_STYLE}
      onClick={onClick}
    >
      <div className="comp-rss-articles__card-meta flex items-center gap-1.5 min-w-0">
        <div className="flex items-center gap-1.5 min-w-0 flex-1 opacity-70">
          {feedFavicon ? (
            <RemoteMedia
              src={feedFavicon}
              resourceId={article.feedId}
              kind="image"
              alt=""
              className="comp-rss-articles__article-favicon w-3 h-3 rounded shrink-0"
              fallback={<Rss size={11} className="shrink-0 opacity-70" />}
            />
          ) : (
            <Rss size={11} className="shrink-0 opacity-70" />
          )}
          <span className="comp-rss-articles__article-feed truncate">{feedName}</span>
          {article.pubDate && (
            <>
              <span className="comp-rss-articles__article-sep">·</span>
              <span className="comp-rss-articles__article-date shrink-0">{relativeDate(article.pubDate)}</span>
            </>
          )}
        </div>
        <StarButton starred={article.isStarred} onToggle={onToggleStar} />
      </div>
      <div className="comp-rss-articles__card-head flex flex-col" style={{ gap: 8 }}>
        <div className={`comp-rss-articles__card-title font-semibold ${article.isRead ? "opacity-70" : ""}`} style={CARD_TITLE_STYLE}>
          {article.translatedTitle ?? article.title ?? "(untitled)"}
        </div>
        {author && <CardAuthor ctx={ctx} articleId={article.id} name={author} portrait={portrait} />}
      </div>
      {body && (
        <p className="comp-rss-articles__card-body opacity-70" dir="auto" style={CARD_BODY_STYLE}>{body}</p>
      )}
      {image && (
        <img src={image} alt="" className="comp-rss-articles__card-image w-full rounded-md" style={CARD_IMAGE_STYLE} />
      )}
    </div>
  );
}

/** The byline under the title: the author's portrait when the Reader page had one, else initials. */
function CardAuthor({ ctx, articleId, name, portrait }: { ctx: AppletCtx; articleId: string; name: string; portrait: string | null }) {
  const photo = useCardImage(ctx, articleId, portrait);
  return (
    <div className="comp-rss-articles__card-author flex items-center gap-2 min-w-0">
      {photo ? (
        <img src={photo} alt="" className="comp-rss-articles__card-avatar shrink-0 rounded-full" style={AVATAR_STYLE} />
      ) : (
        <span
          className="comp-rss-articles__card-avatar flex items-center justify-center shrink-0 rounded-full bg-foreground/10 font-semibold"
          style={{ ...AVATAR_STYLE, fontSize: 10 }}
          aria-hidden="true"
        >
          {initials(name)}
        </span>
      )}
      <span className="comp-rss-articles__card-author-name truncate opacity-70">{name}</span>
    </div>
  );
}

function ArticleRow({
  article,
  feedName,
  feedFavicon,
  isSelected,
  onClick,
  onToggleStar,
  source,
}: ArticleItemProps) {
  return (
    <div
      {...contextAnchor(article, source)}
      className={`comp-rss-articles__article flex items-center gap-2 px-3 py-2 cursor-pointer hover:bg-foreground/[0.04] ${isSelected ? "bg-foreground/[0.06]" : ""}`}
      onClick={onClick}
    >
      <div className="comp-rss-articles__article-info flex-1 min-w-0">
        <div className={`comp-rss-articles__article-title truncate ${!article.isRead ? "font-semibold" : "opacity-70"}`}>
          {article.title ?? "(untitled)"}
        </div>
        <div className="comp-rss-articles__article-meta flex items-center gap-1.5 opacity-70">
          {feedFavicon ? (
            <RemoteMedia
              src={feedFavicon}
              resourceId={article.feedId}
              kind="image"
              alt=""
              className="comp-rss-articles__article-favicon w-3 h-3 rounded shrink-0"
              fallback={<Rss size={11} className="shrink-0 opacity-70" />}
            />
          ) : (
            <Rss size={11} className="shrink-0 opacity-70" />
          )}
          <span className="comp-rss-articles__article-feed truncate">{feedName}</span>
          {article.pubDate && (
            <>
              <span className="comp-rss-articles__article-sep">·</span>
              <span className="comp-rss-articles__article-date shrink-0">{relativeDate(article.pubDate)}</span>
            </>
          )}
        </div>
      </div>
      <button
        className={`comp-rss-articles__star-btn shrink-0 p-1 rounded hover:bg-foreground/10 ${article.isStarred ? "text-yellow-500" : "opacity-70"}`}
        onClick={(e) => { e.stopPropagation(); onToggleStar(); }}
      >
        <Star size={14} fill={article.isStarred ? "currentColor" : "none"} />
      </button>
    </div>
  );
}
