// Pure host-sidebar model builder and action dispatch for RSS.
// The page keeps all feed/tag state and logic; this module maps current state to
// the general sidebar model and routes the host's actions back to page handlers.
import type { SidebarAction, SidebarBlock, SidebarItem, SidebarModel, SidebarToolbarItem } from "@rightplace/applet-sdk/v2";
import type { AppletStateBridge, ContextMenuItem } from "@rightplace/ui";
import type { SidebarMode } from "../state/atoms.js";

import { feedContext, tagContext, type Board } from "./copyContext.js";

export interface RssSidebarFeed {
  id: string;
  title: string;
  url?: string;
  faviconData: string | null;
  categoryId: string | null;
  unreadCount: number;
  isMuted: boolean;
}

export interface RssSidebarCategory {
  id: string;
  name: string;
}

export interface RssSidebarTag {
  id: string;
  name: string;
  color: string | null;
  articleCount: number;
}

export interface BuildRssSidebarModelInput {
  sidebarMode: SidebarMode;
  feeds: RssSidebarFeed[];
  feedsLoading: boolean;
  categories: RssSidebarCategory[];
  tagsList: RssSidebarTag[];
  selectedFeedId: string | null;
  selectedTagId: string | null;
  collapsedCategories: Readonly<Record<string, boolean>>;
  /** Feeds being refreshed right now: their rows shimmer. */
  refreshingFeedIds?: ReadonlySet<string>;
  /** The Resource these rows are in: each feed and tag then carries its Copy context request, so it
   *  can be dragged onto a chat (sidebarFeatures "itemContext"; older hosts ignore it). */
  board?: Board;
}

const MODE_OPTIONS: SidebarToolbarItem & { type: "segmented" } = {
  type: "segmented",
  id: "mode",
  label: "Sidebar",
  value: "feeds",
  options: [
    { id: "feeds", label: "Feeds" },
    { id: "tags", label: "Tags" },
  ],
};

function faviconSrc(faviconData: string | null): string | null {
  if (!faviconData) return null;
  if (faviconData.startsWith("data:")) return faviconData;
  return null;
}

function mapFeed(feed: RssSidebarFeed, { board, refreshingFeedIds }: BuildRssSidebarModelInput): SidebarItem {
  const iconImage = faviconSrc(feed.faviconData);
  return {
    id: `feed:${feed.id}`,
    label: feed.title,
    ...(iconImage ? { iconImage } : {}),
    icon: "Rss",
    muted: feed.isMuted,
    ...(refreshingFeedIds?.has(feed.id) ? { shimmer: true } : {}),
    ...(feed.isMuted ? { badges: [{ icon: "BellOff", title: "Muted" }] } : {}),
    ...(feed.unreadCount > 0 ? { trailing: String(feed.unreadCount) } : {}),
    ...(board && feed.url ? { context: feedContext(board, { id: feed.id, title: feed.title, url: feed.url }) } : {}),
  };
}

export function buildRssSidebarModel(input: BuildRssSidebarModelInput): SidebarModel {
  const toolbarItems: SidebarToolbarItem[] = [
    { ...MODE_OPTIONS, value: input.sidebarMode },
    ...(input.sidebarMode === "feeds"
      ? [{ type: "button" as const, id: "addFeed", icon: "Plus", label: "Add Feed" }]
      : []),
  ];

  let body: SidebarBlock[];
  if (input.sidebarMode === "tags") {
    if (input.tagsList.length === 0) {
      body = [{
        type: "empty",
        id: "noTags",
        text: "No tags yet. Tag an article from its reading view.",
      }];
    } else {
      body = [{
        type: "list",
        id: "tags",
        selected: input.selectedTagId ? [`tag:${input.selectedTagId}`] : [],
        items: input.tagsList.map((tag): SidebarItem => ({
          id: `tag:${tag.id}`,
          label: tag.name,
          ...(tag.color ? { dot: tag.color } : {}),
          ...(tag.articleCount > 0 ? { trailing: String(tag.articleCount) } : {}),
          ...(input.board ? { context: tagContext(input.board, tag) } : {}),
        })),
      }];
    }
  } else if (!input.feedsLoading && input.feeds.length === 0) {
    body = [{
      type: "empty",
      id: "noFeeds",
      text: "No feeds yet. Add your first RSS or Atom feed to start reading.",
      action: { id: "addFeed", label: "Add Feed" },
    }];
  } else {
    const grouped = new Map<string | null, RssSidebarFeed[]>();
    for (const feed of input.feeds) {
      if (!grouped.has(feed.categoryId)) grouped.set(feed.categoryId, []);
      grouped.get(feed.categoryId)!.push(feed);
    }
    const totalUnread = input.feeds.reduce((sum, feed) => sum + feed.unreadCount, 0);
    const items: SidebarItem[] = [{
      id: "all",
      label: "All Feeds",
      icon: "Rss",
      ...(totalUnread > 0 ? { trailing: String(totalUnread) } : {}),
    }];
    for (const feed of grouped.get(null) ?? []) items.push(mapFeed(feed, input));
    const categoriesWithFeeds = input.categories.filter((category) => (grouped.get(category.id) ?? []).length > 0);
    for (const category of categoriesWithFeeds) {
      items.push({
        id: `cat:${category.id}`,
        label: category.name,
        kind: "group",
        icon: "Folder",
        children: (grouped.get(category.id) ?? []).map((feed) => mapFeed(feed, input)),
      });
    }
    body = [{
      type: "tree",
      id: "feeds",
      items,
      selected: [input.selectedFeedId ? `feed:${input.selectedFeedId}` : "all"],
      expanded: categoriesWithFeeds
        .filter((category) => !input.collapsedCategories[category.id])
        .map((category) => `cat:${category.id}`),
      multiSelect: false,
      draggable: false,
      flyout: false,
    }];
  }

  return {
    toolbar: { items: toolbarItems },
    body,
  };
}

export interface RssSidebarHandlers {
  setSidebarMode(mode: SidebarMode): void;
  openAddFeed(): void;
  setSelectedFeedId(id: string | null): void;
  setSelectedTagId(id: string | null): void;
  buildFeedMenuItems(feed: RssSidebarFeed): ContextMenuItem[];
  buildTagMenuItems(tag: RssSidebarTag): ContextMenuItem[];
}

export interface RssSidebarDispatchContext {
  resourceKey: string;
  categories: RssSidebarCategory[];
  feeds: RssSidebarFeed[];
  tagsList: RssSidebarTag[];
  collapsedCategories: Readonly<Record<string, boolean>>;
  bridge: Pick<AppletStateBridge, "set"> | null;
  setCollapsedCategories(next: Record<string, boolean>): void;
  handlers: RssSidebarHandlers;
  presentMenu(token: string, items: ContextMenuItem[]): void;
}

export function collapsedKey(resourceKey: string, categoryId: string): string {
  return `rss:${resourceKey}:cat:${categoryId}:collapsed`;
}

export function dispatchRssSidebarAction(action: SidebarAction, context: RssSidebarDispatchContext): void {
  const { handlers } = context;
  switch (action.type) {
    case "toolbar":
      if (action.id === "mode") {
        if (action.value === "feeds" || action.value === "tags") handlers.setSidebarMode(action.value);
      } else if (action.id === "addFeed") {
        handlers.openAddFeed();
      }
      return;
    case "emptyAction":
      if (action.id === "addFeed") handlers.openAddFeed();
      return;
    case "select":
      if (action.blockId === "feeds") {
        if (action.id === "all") {
          handlers.setSelectedFeedId(null);
        } else if (action.id.startsWith("feed:")) {
          handlers.setSelectedFeedId(action.id.slice("feed:".length));
        }
      } else if (action.blockId === "tags" && action.id.startsWith("tag:")) {
        handlers.setSelectedTagId(action.id.slice("tag:".length));
      }
      return;
    case "expand":
      if (action.blockId !== "feeds") return;
      {
        const expanded = new Set(action.expanded);
        const next = { ...context.collapsedCategories };
        let changed = false;
        for (const category of context.categories) {
          const collapsed = !expanded.has(`cat:${category.id}`);
          const previous = context.collapsedCategories[category.id] ?? false;
          if (collapsed === previous) continue;
          next[category.id] = collapsed;
          changed = true;
          void Promise.resolve(
            context.bridge?.set(collapsedKey(context.resourceKey, category.id), JSON.stringify(collapsed)),
          ).catch(() => {});
        }
        if (changed) context.setCollapsedCategories(next);
      }
      return;
    case "contextMenu":
      if (action.blockId === "feeds" && action.id?.startsWith("feed:")) {
        const id = action.id.slice("feed:".length);
        const feed = context.feeds.find((entry) => entry.id === id);
        if (feed) context.presentMenu(action.token, handlers.buildFeedMenuItems(feed));
      } else if (action.blockId === "tags" && action.id?.startsWith("tag:")) {
        const id = action.id.slice("tag:".length);
        const tag = context.tagsList.find((entry) => entry.id === id);
        if (tag) context.presentMenu(action.token, handlers.buildTagMenuItems(tag));
      }
      return;
    default:
      return;
  }
}
