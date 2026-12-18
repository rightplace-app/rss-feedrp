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

import { useEffect } from "react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";

import ArticlesPage from "./pages/ArticlesPage.js";
import ManagePage from "./pages/ManagePage.js";
import SettingsPage from "./pages/SettingsPage.js";
import { useRssAppletState } from "./state/use-rss-applet-state.js";
import { usePreferredLanguage } from "./state/use-preferred-language.js";

interface Props {
  ctx: AppletCtx;
  tabPath?: string;
}

export default function App({ ctx, tabPath }: Props) {
  const resourceKey = ctx.resourceId ?? "_";
  const state = useRssAppletState(ctx, `rss:${resourceKey}`);
  // Article images are cached for 90 days. Core keeps the policy once set.
  useEffect(() => {
    void ctx.sdk.remoteMedia?.registerCachePolicy("article", 90).catch(() => {
      // best-effort
    });
  }, [ctx]);
  return (
    <state.Provider>
      <Routes ctx={ctx} tabPath={tabPath} state={state} />
    </state.Provider>
  );
}

// Inside the Provider: the state hooks read this Applet's own store only there.
function Routes({ ctx, tabPath, state }: Props & { state: ReturnType<typeof useRssAppletState> }) {
  const setPreferredLanguage = usePreferredLanguage(ctx, state);
  return tabPath === "manage" ? (
    <ManagePage ctx={ctx} />
  ) : tabPath === "language" ? (
    <SettingsPage state={state} onPreferredLanguage={setPreferredLanguage} />
  ) : (
    <ArticlesPage ctx={ctx} state={state} stateHydrated={state.hydrated} />
  );
}
