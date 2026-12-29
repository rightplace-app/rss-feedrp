import { describe, expect, it, vi } from "vitest";
import type { ContextMenuItem } from "@rightplace/ui";
import {
  buildRssSidebarModel,
  collapsedKey,
  dispatchRssSidebarAction,
  type RssSidebarCategory,
  type RssSidebarFeed,
  type RssSidebarHandlers,
  type RssSidebarTag,
} from "../../page/lib/rss-host-sidebar.js";

const feeds: RssSidebarFeed[] = [
  { id: "f1", title: "First", faviconData: "data:image/png;base64,AAAA", categoryId: "c1", unreadCount: 3, isMuted: false },
  { id: "f2", title: "Second", faviconData: "https://example.com/favicon.ico", categoryId: null, unreadCount: 0, isMuted: true },
  { id: "f3", title: "Third", faviconData: null, categoryId: "c1", unreadCount: 2, isMuted: false },
];
const categories: RssSidebarCategory[] = [
  { id: "c2", name: "Empty" },
  { id: "c1", name: "News" },
];
const tagsList: RssSidebarTag[] = [
  { id: "t1", name: "Read later", color: "#a1b2c3", articleCount: 4 },
  { id: "t2", name: "Uncoloured", color: null, articleCount: 0 },
];

function input(overrides: Record<string, unknown> = {}) {
  return {
    sidebarMode: "feeds" as const,
    feeds,
    feedsLoading: false,
    categories,
    tagsList,
    selectedFeedId: null,
    selectedTagId: null,
    collapsedCategories: {},
    ...overrides,
  };
}

describe("buildRssSidebarModel", () => {
  it("orders All Feeds, uncategorized feeds, then categories with their feeds", () => {
    const model = buildRssSidebarModel(input({ selectedFeedId: "f1" }));
    expect(model.toolbar).toEqual({
      items: [
        { type: "segmented", id: "mode", label: "Sidebar", value: "feeds", options: [
          { id: "feeds", label: "Feeds" },
          { id: "tags", label: "Tags" },
        ] },
        { type: "button", id: "addFeed", icon: "Plus", label: "Add Feed" },
      ],
    });
    expect(model.body).toEqual([{
      type: "tree",
      id: "feeds",
      items: [
        { id: "all", label: "All Feeds", icon: "Rss", trailing: "5" },
        {
          id: "feed:f2", label: "Second", icon: "Rss", muted: true,
          badges: [{ icon: "BellOff", title: "Muted" }],
        },
        {
          id: "cat:c1", label: "News", kind: "group", icon: "Folder",
          children: [
            {
              id: "feed:f1", label: "First", iconImage: "data:image/png;base64,AAAA", icon: "Rss",
              muted: false, trailing: "3",
            },
            {
              id: "feed:f3", label: "Third", icon: "Rss", muted: false, trailing: "2",
            },
          ],
        },
      ],
      selected: ["feed:f1"],
      expanded: ["cat:c1"],
      multiSelect: false,
      draggable: false,
      flyout: false,
    }]);
  });

  it("omits zero unread trailing counts and category groups without feeds", () => {
    const model = buildRssSidebarModel(input({
      feeds: [{ ...feeds[0], unreadCount: 0, faviconData: null }],
      selectedFeedId: null,
    }));
    const block = model.body[0] as { items: { id: string; trailing?: string; children?: { id: string; trailing?: string }[] }[] };
    expect(block.items[0]).toEqual({ id: "all", label: "All Feeds", icon: "Rss" });
    expect(block.items).toHaveLength(2);
    expect(block.items[1]).toMatchObject({ id: "cat:c1", label: "News", kind: "group" });
    expect(block.items[1].children![0]).toEqual({ id: "feed:f1", label: "First", icon: "Rss", muted: false });
  });

  it("shimmers only the feeds that are loading", () => {
    const model = buildRssSidebarModel(input({ refreshingFeedIds: new Set(["f1"]) }));
    const { items } = model.body[0] as { items: { id: string; shimmer?: boolean; children?: { id: string; shimmer?: boolean }[] }[] };
    expect(items.find((item) => item.id === "all")!.shimmer).toBeUndefined();
    expect(items.find((item) => item.id === "feed:f2")!.shimmer).toBeUndefined();
    const [f1, f3] = items.find((item) => item.id === "cat:c1")!.children!;
    expect([f1.shimmer, f3.shimmer]).toEqual([true, undefined]);
  });

  it("marks collapsed categories as not expanded", () => {
    const model = buildRssSidebarModel(input({ collapsedCategories: { c1: true } }));
    const block = model.body[0] as { expanded: string[] };
    expect(block.expanded).toEqual([]);
  });

  it("shows the empty feeds block after loading finishes", () => {
    expect(buildRssSidebarModel(input({ feeds: [] })).body).toEqual([{
      type: "empty",
      id: "noFeeds",
      text: "No feeds yet. Add your first RSS or Atom feed to start reading.",
      action: { id: "addFeed", label: "Add Feed" },
    }]);
    const loading = buildRssSidebarModel(input({ feeds: [], feedsLoading: true }));
    expect(loading.body[0]).toMatchObject({ type: "tree", id: "feeds", items: [{ id: "all", label: "All Feeds" }] });
  });

  it("maps tags with colour dots, trailing counts, selection and the empty state", () => {
    const model = buildRssSidebarModel(input({ sidebarMode: "tags", selectedTagId: "t1" }));
    expect(model.toolbar?.items).toEqual([
      { type: "segmented", id: "mode", label: "Sidebar", value: "tags", options: [
        { id: "feeds", label: "Feeds" },
        { id: "tags", label: "Tags" },
      ] },
    ]);
    expect(model.body).toEqual([{
      type: "list",
      id: "tags",
      selected: ["tag:t1"],
      items: [
        { id: "tag:t1", label: "Read later", dot: "#a1b2c3", trailing: "4" },
        { id: "tag:t2", label: "Uncoloured" },
      ],
    }]);
    expect(buildRssSidebarModel(input({ sidebarMode: "tags", tagsList: [] })).body).toEqual([{
      type: "empty",
      id: "noTags",
      text: "No tags yet. Tag an article from its reading view.",
    }]);
  });
});

function fakeContext(overrides: {
  collapsedCategories?: Record<string, boolean>;
  bridge?: { set: ReturnType<typeof vi.fn> } | null;
} = {}) {
  const menuItems: ContextMenuItem[] = [{ label: "Edit", onAction: () => {} }];
  const handlers: RssSidebarHandlers = {
    setSidebarMode: vi.fn(),
    openAddFeed: vi.fn(),
    setSelectedFeedId: vi.fn(),
    setSelectedTagId: vi.fn(),
    buildFeedMenuItems: vi.fn(() => menuItems),
    buildTagMenuItems: vi.fn(() => menuItems),
  };
  const presentMenu = vi.fn();
  const setCollapsedCategories = vi.fn();
  const bridge = overrides.bridge === undefined ? { set: vi.fn(async () => {}) } : overrides.bridge;
  const context = {
    resourceKey: "res1",
    categories,
    feeds,
    tagsList,
    collapsedCategories: overrides.collapsedCategories ?? { c1: false, c2: false },
    bridge,
    setCollapsedCategories,
    handlers,
    presentMenu,
  };
  return { handlers, context, presentMenu, setCollapsedCategories, bridge, menuItems };
}

describe("dispatchRssSidebarAction", () => {
  it("handles mode, add feed and empty add feed", () => {
    const { handlers, context } = fakeContext();
    dispatchRssSidebarAction({ type: "toolbar", id: "mode", value: "tags" }, context);
    expect(handlers.setSidebarMode).toHaveBeenCalledWith("tags");
    dispatchRssSidebarAction({ type: "toolbar", id: "mode", value: "bogus" }, context);
    expect(handlers.setSidebarMode).toHaveBeenCalledTimes(1);
    dispatchRssSidebarAction({ type: "toolbar", id: "addFeed" }, context);
    expect(handlers.openAddFeed).toHaveBeenCalledTimes(1);
    dispatchRssSidebarAction({ type: "emptyAction", blockId: "noFeeds", id: "addFeed" }, context);
    expect(handlers.openAddFeed).toHaveBeenCalledTimes(2);
  });

  it("selects feeds and tags, and ignores category select", () => {
    const { handlers, context } = fakeContext();
    dispatchRssSidebarAction({ type: "select", blockId: "feeds", id: "all", ids: ["all"], modified: false }, context);
    expect(handlers.setSelectedFeedId).toHaveBeenLastCalledWith(null);
    dispatchRssSidebarAction({ type: "select", blockId: "feeds", id: "feed:f2", ids: ["feed:f2"], modified: false }, context);
    expect(handlers.setSelectedFeedId).toHaveBeenLastCalledWith("f2");
    dispatchRssSidebarAction({ type: "select", blockId: "feeds", id: "cat:c1", ids: ["cat:c1"], modified: false }, context);
    expect(handlers.setSelectedFeedId).toHaveBeenCalledTimes(2);
    dispatchRssSidebarAction({ type: "select", blockId: "tags", id: "tag:t2", ids: ["tag:t2"], modified: false }, context);
    expect(handlers.setSelectedTagId).toHaveBeenCalledWith("t2");
  });

  it("expand writes only the category keys whose collapsed value changed", () => {
    const { context, setCollapsedCategories, bridge } = fakeContext({
      collapsedCategories: { c1: false, c2: false },
    });
    dispatchRssSidebarAction({ type: "expand", blockId: "feeds", expanded: ["cat:c1"] }, context);
    expect(bridge!.set).toHaveBeenCalledTimes(1);
    expect(bridge!.set).toHaveBeenCalledWith(collapsedKey("res1", "c2"), "true");
    expect(setCollapsedCategories).toHaveBeenCalledWith({ c1: false, c2: true });
    expect(bridge!.set).not.toHaveBeenCalledWith(collapsedKey("res1", "c1"), expect.anything());
  });

  it("expand writes false when a category changes from collapsed to expanded", () => {
    const { context, setCollapsedCategories, bridge } = fakeContext({
      collapsedCategories: { c1: true, c2: false },
    });
    dispatchRssSidebarAction({ type: "expand", blockId: "feeds", expanded: ["cat:c1", "cat:c2"] }, context);
    expect(bridge!.set).toHaveBeenCalledTimes(1);
    expect(bridge!.set).toHaveBeenCalledWith(collapsedKey("res1", "c1"), "false");
    expect(setCollapsedCategories).toHaveBeenCalledWith({ c1: false, c2: false });
  });

  it("does not update state when no category collapse value changed", () => {
    const { context, setCollapsedCategories, bridge } = fakeContext({
      collapsedCategories: { c1: false, c2: false },
    });
    dispatchRssSidebarAction({ type: "expand", blockId: "feeds", expanded: ["cat:c1", "cat:c2"] }, context);
    expect(bridge!.set).not.toHaveBeenCalled();
    expect(setCollapsedCategories).not.toHaveBeenCalled();
  });

  it("presents feed and tag menus from the corresponding model ids", () => {
    const { handlers, context, presentMenu, menuItems } = fakeContext();
    dispatchRssSidebarAction({ type: "contextMenu", token: "t1", blockId: "feeds", id: "feed:f1", ids: ["feed:f1"] }, context);
    expect(handlers.buildFeedMenuItems).toHaveBeenCalledWith(feeds[0]);
    expect(presentMenu).toHaveBeenCalledWith("t1", menuItems);
    dispatchRssSidebarAction({ type: "contextMenu", token: "t2", blockId: "tags", id: "tag:t1", ids: ["tag:t1"] }, context);
    expect(handlers.buildTagMenuItems).toHaveBeenCalledWith(tagsList[0]);
    expect(presentMenu).toHaveBeenLastCalledWith("t2", menuItems);
    dispatchRssSidebarAction({ type: "contextMenu", token: "t3", blockId: "feeds", id: "all", ids: ["all"] }, context);
    expect(presentMenu).toHaveBeenCalledTimes(2);
  });
});
