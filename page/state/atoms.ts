// applets/rss-feed/src/state/atoms.ts
//
// Module-scope jotai atoms persisted via `defineAppletState` (Pattern C).
// Single applet_state row keyed `rss:<resourceId>`.
//
// Out-of-scope here (handled separately):
//   - filterMode  — `<SegmentedToggle stateId="rss:<resourceId>:filter">`
//   - per-category collapsed — `useStatefulId<boolean>("rss:<resourceId>:cat:<id>:collapsed")`
//
// Those use Pattern A (UI primitives' `stateId`), wired through the
// `AppletStateBridge` the SDK auto-installs around every applet's render.

import { atom } from "jotai";

import type { ArticleViewMode } from "../components/ArticleReadingPane.js";
import type { ReadingPosition } from "./reading-position.js";

export const sidebarWidthAtom = atom<number>(220);
export const articleListWidthAtom = atom<number>(360);
export const selectedFeedIdAtom = atom<string | null>(null);
export const expandedArticleIdAtom = atom<string | null>(null);

/** Article list layout: social-style feed cards (default) or compact inbox rows. Persists per resource. */
export type ListView = "inbox" | "feed";
export const listViewAtom = atom<ListView>("feed");

/** The reader's preferred language (lower-case tag such as "ko"); null means Original. Set in Settings.
 *  Articles, summaries and list titles show this language when a saved one exists, else the original. */
export const preferredLanguageAtom = atom<string | null>(null);

/** Sidebar mode: list feeds vs. list tags. Persists per resource. */
export type SidebarMode = "feeds" | "tags";
export const sidebarModeAtom = atom<SidebarMode>("feeds");
/** Selected tag id when sidebarMode === "tags". Drives `listArticlesByTag`. */
export const selectedTagIdAtom = atom<string | null>(null);

/** Per-feed view mode for the reading pane. Single atom so jotai gives us
 *  atomic patches — replaces the old `setViewState({ feedViewModes: {...} })`
 *  splat which had a read-modify-write race. */
export const feedViewModesAtom = atom<Record<string, ArticleViewMode>>({});

/** Where the last article read was scrolled and which view it showed; one value, not one per article. */
export const readingPositionAtom = atom<ReadingPosition | null>(null);
