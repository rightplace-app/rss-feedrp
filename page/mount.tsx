// Page entry through the SDK's `defineApplet` factory, which builds `ctx` in
// the isolation frame and wraps the Confirm and Toast providers.

import { createElement } from "react";
import { defineApplet } from "@rightplace/applet-sdk/v2";

import App from "./App.js";
import * as appletEntities from "./entities/index.js";
import * as appletEvents from "./events.js";

const APPLET_ID = "@rightplace/rss-feed";
const BUNDLE_ID = "rightplace-core-applets";

// A new Resource is initialised by the backend (applet.json
// `portable.triggers`), also when no page is open.
export const { mount, registerMethods } = defineApplet({
  id: APPLET_ID,
  bundleId: BUNDLE_ID,
  methods: [], // backend methods: applet.json + Rust Wasm module
  entities: Object.values(appletEntities),
  events: Object.values(appletEvents),
  resourceTypes: ["rss_feed"],
  render: ({ ctx, tabPath }) => {
    if (tabPath === "settings" || tabPath === "agent" || tabPath === "automate") return null;
    return createElement(App, { ctx, tabPath });
  },
});
