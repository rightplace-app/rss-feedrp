// applets/rss-feed/src/pages/ManagePage.tsx
//
// Ported from apps/rightplace-core/src/pages/project/resource/
// ResourceRssFeedManagePage.tsx (Batch 4 of SP3 RSS port). All
// `invoke("cmd_rss_*")` calls now route through `ctx.methods.<verb>` with
// snake_case keys; entity row fields read snake_case directly off the
// returned Zod schemas (Feed, Category from src/entities/).

import { useState, useEffect, useCallback } from "react";
import { Rss, RefreshCw, Trash2, AlertCircle, Plus } from "lucide-react";
import {
  Button,
  Input,
  useConfirm,
  CategorySelector,
  RemoteMedia,
} from "@rightplace/ui";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import type { z } from "zod";

import { Feed, Category } from "../entities/index.js";

// ── Types ──────────────────────────────────────────────────────────

type RssFeed = z.infer<typeof Feed.schema>;
type RssCategory = z.infer<typeof Category.schema>;

interface ManagePageProps {
  ctx: AppletCtx;
}

// ── Helpers ────────────────────────────────────────────────────────

function relativeDate(ts: number | null): string {
  if (!ts) return "Never";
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

// ── Component ──────────────────────────────────────────────────────

export default function ManagePage({ ctx }: ManagePageProps) {
  const confirm = useConfirm();

  const [feeds, setFeeds] = useState<RssFeed[]>([]);
  const [categories, setCategories] = useState<RssCategory[]>([]);
  const [addUrl, setAddUrl] = useState("");
  const [addCategoryId, setAddCategoryId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [refreshingFeedId, setRefreshingFeedId] = useState<string | null>(null);
  const [editingTitleId, setEditingTitleId] = useState<string | null>(null);
  const [editingTitleValue, setEditingTitleValue] = useState("");
  const [newCategoryName, setNewCategoryName] = useState("");
  const [editingCategoryId, setEditingCategoryId] = useState<string | null>(null);
  const [editingCategoryName, setEditingCategoryName] = useState("");

  // Load feeds + categories
  const loadData = useCallback(() => {
    (ctx.methods.listFeeds({}) as Promise<RssFeed[]>).then(setFeeds).catch(() => {});
    (ctx.methods.listCategories({}) as Promise<RssCategory[]>).then(setCategories).catch(() => {});
  }, [ctx]);

  useEffect(() => { loadData(); }, [loadData]);

  // ── Feed actions ─────────────────────────────────────────────────

  const handleAddFeed = useCallback(async () => {
    if (!addUrl.trim()) return;
    setAdding(true);
    try {
      await ctx.methods.addFeed({ url: addUrl.trim(), category_id: addCategoryId });
      setAddUrl("");
      setAddCategoryId(null);
      loadData();
    } catch (err) {
      console.error("[rss] add feed error:", err);
    } finally {
      setAdding(false);
    }
  }, [ctx, addUrl, addCategoryId, loadData]);

  // CategorySelector inline-creation callback. Persists via the same hook the
  // Categories section uses, then refreshes the local list.
  const createCategoryFromSelector = useCallback(
    async (name: string) => {
      const created = (await ctx.methods.createCategory({
        name,
        sort_order: 0,
      })) as RssCategory;
      // Refresh the cached list so the new entry shows up immediately on
      // subsequent renders / other selectors on the page.
      loadData();
      return { id: created.id, name: created.name };
    },
    [ctx, loadData],
  );

  const handleRefreshFeed = useCallback(async (feedId: string) => {
    setRefreshingFeedId(feedId);
    try {
      await ctx.methods.fetchFeed({ feed_id: feedId });
      loadData();
    } finally {
      setRefreshingFeedId(null);
    }
  }, [ctx, loadData]);

  const handleRemoveFeed = useCallback(async (feed: RssFeed) => {
    const ok = await confirm({
      title: "Remove Feed",
      description: `Remove "${feed.title}" and all its articles? This cannot be undone.`,
      confirmLabel: "Remove",
      variant: "danger",
    });
    if (!ok) return;
    await ctx.methods.removeFeed({ feed_id: feed.id });
    loadData();
  }, [ctx, confirm, loadData]);

  const handleSaveTitle = useCallback(async (feedId: string) => {
    if (!editingTitleValue.trim()) return;
    await ctx.methods.updateFeed({ feed_id: feedId, title: editingTitleValue.trim() });
    setEditingTitleId(null);
    loadData();
  }, [ctx, editingTitleValue, loadData]);

  const handleChangeFeedCategory = useCallback(async (feedId: string, categoryId: string | null) => {
    await ctx.methods.updateFeed({ feed_id: feedId, category_id: categoryId });
    loadData();
  }, [ctx, loadData]);

  // ── Category actions ─────────────────────────────────────────────

  const handleAddCategory = useCallback(async () => {
    if (!newCategoryName.trim()) return;
    await ctx.methods.createCategory({ name: newCategoryName.trim(), sort_order: 0 });
    setNewCategoryName("");
    loadData();
  }, [ctx, newCategoryName, loadData]);

  const handleSaveCategoryName = useCallback(async (categoryId: string) => {
    if (!editingCategoryName.trim()) return;
    await ctx.methods.updateCategory({ id: categoryId, name: editingCategoryName.trim() });
    setEditingCategoryId(null);
    loadData();
  }, [ctx, editingCategoryName, loadData]);

  const handleDeleteCategory = useCallback(async (cat: RssCategory) => {
    const ok = await confirm({
      title: "Delete Category",
      description: `Delete "${cat.name}"? Feeds in this category will become uncategorized.`,
      confirmLabel: "Delete",
      variant: "danger",
    });
    if (!ok) return;
    await ctx.methods.deleteCategory({ id: cat.id });
    loadData();
  }, [ctx, confirm, loadData]);

  return (
    <div className="comp-rss-manage flex flex-col h-full bg-background overflow-y-auto">
      <div className="comp-rss-manage__inner mx-auto w-full max-w-3xl px-6 py-4 space-y-6">
        {/* Add Feed */}
        <div className="comp-rss-manage__add-section space-y-2">
          <h3 className="comp-rss-manage__add-heading font-medium">Add Feed</h3>
          <div className="comp-rss-manage__add-row flex items-center gap-2">
            <Input
              value={addUrl}
              onChange={(e) => setAddUrl(e.target.value)}
              placeholder="https://example.com/feed.xml"
              className="comp-rss-manage__add-input flex-1 h-8"
              onKeyDown={(e) => { if (e.key === "Enter") handleAddFeed(); }}
            />
            <CategorySelector
              value={addCategoryId}
              onChange={setAddCategoryId}
              options={categories.map((c) => ({ id: c.id, name: c.name }))}
              onCreate={createCategoryFromSelector}
              placeholder="Category"
              className="comp-rss-manage__add-category h-8 min-w-[140px]"
            />
            <Button
              size="sm"
              className="comp-rss-manage__add-btn h-8"
              onClick={handleAddFeed}
              disabled={adding || !addUrl.trim()}
            >
              <Plus size={14} className="mr-1" />
              Add
            </Button>
          </div>
        </div>

        {/* Feed list */}
        <div className="comp-rss-manage__feeds-section space-y-2">
          <h3 className="comp-rss-manage__feeds-heading font-medium">Feeds ({feeds.length})</h3>
          {feeds.length === 0 && (
            <p className="comp-rss-manage__feeds-empty opacity-70">No feeds yet. Add one above.</p>
          )}
          <div className="comp-rss-manage__feeds-list space-y-1">
            {feeds.map((feed) => (
              <div
                key={feed.id}
                className="comp-rss-manage__feed-row flex items-start gap-3 p-3 rounded border border-foreground/[0.06] hover:bg-foreground/[0.02]"
              >
                {/* Favicon */}
                <div className="comp-rss-manage__feed-icon shrink-0 mt-0.5">
                  {feed.favicon_data ? (
                    <RemoteMedia
                      src={feed.favicon_data}
                      resourceId={feed.id}
                      kind="image"
                      alt=""
                      className="w-5 h-5 rounded"
                      fallback={<Rss size={20} className="opacity-70" />}
                    />
                  ) : (
                    <Rss size={20} className="opacity-70" />
                  )}
                </div>

                {/* Info */}
                <div className="comp-rss-manage__feed-info flex-1 min-w-0 space-y-1">
                  {/* Title — editable */}
                  {editingTitleId === feed.id ? (
                    <Input
                      value={editingTitleValue}
                      onChange={(e) => setEditingTitleValue(e.target.value)}
                      onBlur={() => handleSaveTitle(feed.id)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") handleSaveTitle(feed.id);
                        if (e.key === "Escape") setEditingTitleId(null);
                      }}
                      className="comp-rss-manage__feed-title-input h-6"
                      autoFocus
                    />
                  ) : (
                    <div
                      className="comp-rss-manage__feed-title font-medium cursor-pointer hover:underline truncate"
                      onClick={() => { setEditingTitleId(feed.id); setEditingTitleValue(feed.title); }}
                    >
                      {feed.title}
                    </div>
                  )}

                  {/* URL */}
                  <div className="comp-rss-manage__feed-url truncate opacity-70">{feed.url}</div>

                  {/* Meta row */}
                  <div className="comp-rss-manage__feed-meta flex items-center gap-3 opacity-70">
                    <span>{feed.article_count} articles</span>
                    <span>·</span>
                    <span>Last fetched: {relativeDate(feed.last_fetched_at)}</span>
                    {feed.last_error && (
                      <>
                        <span>·</span>
                        <span className="comp-rss-manage__feed-error flex items-center gap-1 text-red-400">
                          <AlertCircle size={12} />
                          Error
                        </span>
                      </>
                    )}
                  </div>

                  {/* Category selector */}
                  <div className="comp-rss-manage__feed-category flex items-center gap-2">
                    <span className="opacity-70">Category:</span>
                    <CategorySelector
                      value={feed.category_id ?? null}
                      onChange={(id) => handleChangeFeedCategory(feed.id, id)}
                      options={categories.map((c) => ({ id: c.id, name: c.name }))}
                      onCreate={createCategoryFromSelector}
                      className="comp-rss-manage__feed-category-trigger h-6 min-w-[120px] w-auto"
                    />
                  </div>
                </div>

                {/* Actions */}
                <div className="comp-rss-manage__feed-actions flex items-center gap-1 shrink-0">
                  <Button
                    variant="ghost"
                    size="sm"
                    className="comp-rss-manage__feed-refresh h-7 w-7 p-0"
                    onClick={() => handleRefreshFeed(feed.id)}
                    disabled={refreshingFeedId === feed.id}
                  >
                    <RefreshCw size={13} className={refreshingFeedId === feed.id ? "animate-spin" : ""} />
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="comp-rss-manage__feed-delete h-7 w-7 p-0 hover:text-red-400"
                    onClick={() => handleRemoveFeed(feed)}
                  >
                    <Trash2 size={13} />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Category management */}
        <div className="comp-rss-manage__categories-section space-y-2">
          <h3 className="comp-rss-manage__categories-heading font-medium">Categories</h3>
          <div className="comp-rss-manage__categories-list space-y-1">
            {categories.map((cat) => (
              <div
                key={cat.id}
                className="comp-rss-manage__category-row flex items-center gap-2 p-2 rounded border border-foreground/[0.06]"
              >
                {editingCategoryId === cat.id ? (
                  <Input
                    value={editingCategoryName}
                    onChange={(e) => setEditingCategoryName(e.target.value)}
                    onBlur={() => handleSaveCategoryName(cat.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") handleSaveCategoryName(cat.id);
                      if (e.key === "Escape") setEditingCategoryId(null);
                    }}
                    className="comp-rss-manage__category-input flex-1 h-6"
                    autoFocus
                  />
                ) : (
                  <span
                    className="comp-rss-manage__category-name flex-1 cursor-pointer hover:underline"
                    onClick={() => { setEditingCategoryId(cat.id); setEditingCategoryName(cat.name); }}
                  >
                    {cat.name}
                  </span>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  className="comp-rss-manage__category-delete h-6 w-6 p-0 hover:text-red-400"
                  onClick={() => handleDeleteCategory(cat)}
                >
                  <Trash2 size={12} />
                </Button>
              </div>
            ))}
          </div>
          <div className="comp-rss-manage__add-category flex items-center gap-2">
            <Input
              value={newCategoryName}
              onChange={(e) => setNewCategoryName(e.target.value)}
              placeholder="New category name"
              className="comp-rss-manage__add-category-input flex-1 h-7"
              onKeyDown={(e) => { if (e.key === "Enter") handleAddCategory(); }}
            />
            <Button
              variant="ghost"
              size="sm"
              className="comp-rss-manage__add-category-btn h-7"
              onClick={handleAddCategory}
              disabled={!newCategoryName.trim()}
            >
              <Plus size={13} className="mr-1" />
              Add
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
