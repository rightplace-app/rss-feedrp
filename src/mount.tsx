// applets/rss-feed/src/mount.tsx
//
// Bundle entry — uses the SDK's `defineApplet` factory so the same source
// works in trusted-tier (host passes ctx) and iframe-tier (factory builds
// ctx from `rp:init`). The factory also wraps `ConfirmProvider` +
// `ToastProvider` automatically — no manual provider setup here.

import { createElement } from "react";
import { defineApplet } from "@rightplace/applet-sdk/v2";

import App from "./App.js";
import { registerLifecycle } from "./lifecycle.js";
import * as appletEntities from "./entities/index.js";
import * as appletEvents from "./events.js";

const APPLET_ID = "@rightplace/rss-feed";
const BUNDLE_ID = "rightplace-core-applets";

// useBootstrap: true — host's bootstrapAppletMethods() owns method
// registration + lifecycle subscription. Visible mounts here only bind
// entities/events for component code and render React.
// Spec: docs/superpowers/specs/2026-05-04-hidden-applet-host-design.md
export const { mount, registerMethods } = defineApplet({
  id: APPLET_ID,
  bundleId: BUNDLE_ID,
  useBootstrap: true,
  methods: [], // backend methods: applet.json + Rust Wasm module
  entities: Object.values(appletEntities),
  events: Object.values(appletEvents),
  resourceTypes: ["rss_feed"],
  lifecycle: (ctx) => registerLifecycle(ctx),
  render: ({ ctx, tabPath }) => {
    if (tabPath === "settings" || tabPath === "agent" || tabPath === "automate") return null;
    return createElement(App, { ctx, tabPath });
  },
});
