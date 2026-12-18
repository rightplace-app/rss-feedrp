// applets/rss-feed/src/state/use-rss-applet-state.ts
//
// Sets up the rss-feed applet's `defineAppletState` slot once per mount.
// Mirrors `shared/docs-editor/lib/use-docs-applet-state.ts` — same
// stateRef-guarded build + hydrate-on-mount + dispose-on-unmount shape.

import { useEffect, useRef, useState } from "react";
import {
  createAppletStore,
  createCtxStorage,
  defineAppletState,
  type AppletCtx,
  type AppletStateApi,
} from "@rightplace/applet-sdk/v2";

import {
  sidebarWidthAtom,
  articleListWidthAtom,
  selectedFeedIdAtom,
  expandedArticleIdAtom,
  feedViewModesAtom,
  sidebarModeAtom,
  selectedTagIdAtom,
  readingPositionAtom,
  listViewAtom,
  preferredLanguageAtom,
} from "./atoms.js";

export function useRssAppletState(
  ctx: AppletCtx,
  /** Slot identifier — becomes `applet_state.scope_key`. Stable for the
   *  life of the mount; per-resource keys are typical. */
  key: string,
): AppletStateApi & { hydrated: boolean } {
  const stateRef = useRef<AppletStateApi | null>(null);
  if (stateRef.current == null) {
    const store = ctx.appletStore ?? createAppletStore();
    stateRef.current = defineAppletState({
      store,
      storage: createCtxStorage(ctx, {}),
      key,
      atoms: {
        sidebarWidth: sidebarWidthAtom,
        articleListWidth: articleListWidthAtom,
        selectedFeedId: selectedFeedIdAtom,
        expandedArticleId: expandedArticleIdAtom,
        feedViewModes: feedViewModesAtom,
        sidebarMode: sidebarModeAtom,
        selectedTagId: selectedTagIdAtom,
        readingPosition: readingPositionAtom,
        listView: listViewAtom,
        preferredLanguage: preferredLanguageAtom,
      },
      debounceMs: 5000,
    });
  }
  const state = stateRef.current;

  // Until the saved state is read, the page does not know which article was open.
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => {
    void state.hydrate().finally(() => setHydrated(true));
    return () => { void state.dispose(); };
  }, [state]);

  return Object.assign(state, { hydrated });
}
