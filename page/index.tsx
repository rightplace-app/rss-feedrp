// The page entry. The host loader imports the built module and reads
// `entities`, `events` and `mount` off it; `mount` (see `./mount.tsx`) routes
// between ArticlesPage and ManagePage by `ctx.tabPath`.

import * as entities from "./entities/index.js";
import * as events from "./events.js";

export const RSS_APPLET_ID = "@rightplace/rss-feed" as const;

export {
  entities,
  events,
};

// Feeds are refreshed by the method schedule `refresh-due` (applet.json
// `crons`, Rust `refreshDue`), which runs without the page.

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
