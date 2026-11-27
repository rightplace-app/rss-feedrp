// applets/rss-feed/src/App.tsx
//
// Applet shell — sets up the `defineAppletState` slot via
// `useRssAppletState`, wraps children in `<state.Provider>`, and routes
// to ArticlesPage / ManagePage by `tabPath`.
//
// Pattern C (defineAppletState) — atoms persist as one snapshot row keyed
// `rss:<resourceId>`; cascade-deletes with the resource. Pattern A (UI
// primitives' `stateId`) handles filterMode / per-category collapse /
// reading scroll separately via the AppletStateBridge auto-installed by
// `defineApplet`.

import type { AppletCtx } from "@rightplace/applet-sdk/v2";

import ArticlesPage from "./pages/ArticlesPage.js";
import ManagePage from "./pages/ManagePage.js";
import { useRssAppletState } from "./state/use-rss-applet-state.js";

interface Props {
  ctx: AppletCtx;
  tabPath?: string;
}

export default function App({ ctx, tabPath }: Props) {
  const resourceKey = ctx.resourceId ?? "_";
  const state = useRssAppletState(ctx, `rss:${resourceKey}`);
  return (
    <state.Provider>
      {tabPath === "manage" ? (
        <ManagePage ctx={ctx} />
      ) : (
        <ArticlesPage ctx={ctx} state={state} />
      )}
    </state.Provider>
  );
}
