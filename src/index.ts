// applets/rss-feed/src/index.ts
//
// Multi-applet bundle entry — the host loader imports this single file and
// reads `entities`, `events`, `cron`, `mount`, `registerLifecycle`
// off of it. Batch 4 swaps the placeholder `mount()` for the real React
// mount that delegates to `./mount.tsx` (routes between ArticlesPage and
// ManagePage by `ctx.tabPath`).

import * as entities from "./entities/index.js";
import * as events from "./events.js";
import { registerLifecycle } from "./lifecycle.js";

export const RSS_APPLET_ID = "@rightplace/rss-feed" as const;

export {
  entities,
  events,
  registerLifecycle,
};

// Feeds are refreshed by the method schedule `refresh-due` (applet.json
// `crons`, Rust `refreshDue`), which runs without the page.

export { default as WidgetPanel } from "./components/WidgetPanel.js";

// Convenience re-exports — keep direct imports working for callers that
// referenced them before the barrel landed.
export {
  Feed,
  Article,
  Category,
  Tag,
  ArticleTag,
  FeedMeta,
} from "./entities/index.js";

export { SCHEMA_MIGRATIONS } from "./lib/schema.js";
export type { SchemaMigration } from "./lib/schema.js";

// Real mount — `./mount.tsx` builds the React root and routes pages by
// `ctx.tabPath`. The host loader resolves this export via the
// `frontend.mount` field in `applet.json`.
//
// `registerMethods` — bootstrap-driven method-registration entry. Host's
// `bootstrapAppletMethods` calls this once at app boot so methods are
// addressable from the agent / `rprp call` without the user opening the
// rss-feed UI.
// Spec: docs/superpowers/specs/2026-05-04-hidden-applet-host-design.md
export { mount, registerMethods } from "./mount.js";
