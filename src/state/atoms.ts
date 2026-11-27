// applets/rss-feed/src/state/atoms.ts
//
// Module-scope jotai atoms persisted via `defineAppletState` (Pattern C).
// Single applet_state row keyed `rss:<resourceId>`.
//
// Out-of-scope here (handled separately):
//   - filterMode  — `<SegmentedToggle stateId="rss:<resourceId>:filter">`
//   - per-category collapsed — `useStatefulId<boolean>("rss:<resourceId>:cat:<id>:collapsed")`
//   - reading-pane scroll — `<Scroll stateId="rss:<resourceId>:reading-scroll">`
//
// Those use Pattern A (UI primitives' `stateId`), wired through the
// `AppletStateBridge` the SDK auto-installs around every applet's render.

import { atom } from "jotai";

import type { ArticleViewMode } from "../components/ArticleReadingPane.js";

export const sidebarWidthAtom = atom<number>(220);
export const articleListWidthAtom = atom<number>(360);
export const selectedFeedIdAtom = atom<string | null>(null);
export const expandedArticleIdAtom = atom<string | null>(null);

/** Sidebar mode: list feeds vs. list tags. Persists per resource. */
export type SidebarMode = "feeds" | "tags";
export const sidebarModeAtom = atom<SidebarMode>("feeds");
/** Selected tag id when sidebarMode === "tags". Drives `listArticlesByTag`. */
export const selectedTagIdAtom = atom<string | null>(null);

/** Per-feed view mode for the reading pane. Single atom so jotai gives us
 *  atomic patches — replaces the old `setViewState({ feedViewModes: {...} })`
 *  splat which had a read-modify-write race. */
export const feedViewModesAtom = atom<Record<string, ArticleViewMode>>({});
