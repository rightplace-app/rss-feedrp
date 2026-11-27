// applets/rss-feed/schema-history/feeds.migrations.ts
//
// Re-export of the canonical SCHEMA_MIGRATIONS for the RSS applet's
// `feed.db` so the SP2 build tooling can locate idempotent migrations
// alongside the per-version JSON Schema snapshots.

import { SCHEMA_MIGRATIONS } from "../src/lib/schema.js";

export default SCHEMA_MIGRATIONS;
