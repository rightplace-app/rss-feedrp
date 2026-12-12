// Page entry through the SDK's `defineApplet` factory, which builds `ctx` in
// the isolation frame and wraps the Confirm and Toast providers.

import { createElement, Suspense } from "react";
import { defineApplet, useAppletData, type AppletCtx } from "@rightplace/applet-sdk/v2";

import App from "./App.js";
import { RssViewCache } from "./state/view-cache.js";
import * as appletEntities from "./entities/index.js";
import * as appletEvents from "./events.js";

const APPLET_ID = "@rightplace/rss-feed";
const BUNDLE_ID = "rightplace-core-applets";

function CachedApp({ ctx, tabPath }: { ctx: AppletCtx; tabPath?: string }) {
  const viewCache = useAppletData<RssViewCache>();
  return createElement(App, { ctx, tabPath, viewCache });
}

// A new Resource is initialised by the backend (applet.json
// `portable.triggers`), also when no page is open.
export const { mount, registerMethods } = defineApplet({
  id: APPLET_ID,
  bundleId: BUNDLE_ID,
  methods: [], // backend methods: applet.json + Rust Wasm module
  entities: Object.values(appletEntities),
  events: Object.values(appletEvents),
  resourceTypes: ["rss_feed"],
  // Kept by the host while the Resource is open, so a tab switch does not reload the page.
  dataCache: {
    mode: "resource",
    load: async () => new RssViewCache(),
    onEvict: (cache: RssViewCache) => cache.dispose(),
  },
  render: ({ ctx, tabPath }) => {
    if (tabPath === "settings" || tabPath === "agent" || tabPath === "automate") return null;
    if (!ctx.sdk.dataCache) return createElement(App, { ctx, tabPath });
    return createElement(Suspense, { fallback: null }, createElement(CachedApp, { ctx, tabPath }));
  },
});
