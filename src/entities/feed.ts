// applets/rss-feed/src/entities/feed.ts
//
// `feeds` table — schema parity with the in-binary Rust implementation
// (rss_feed/store.rs). All column names use snake_case (per spec §0.1 Q2:
// schema parity, zero migration).
//
// `is_muted` is declared as `z.boolean()` even though SQLite stores it
// as INTEGER 0/1 — both the browser SDK's storage adapter
// (storage-sqlite.ts) and the sidecar's `ctx.entity` find/findById
// coerce SQLite integers back to JS booleans before zod validation.
// Method bodies pass plain JS booleans on the write side.

import { defineEntity } from "@rightplace/applet-sdk/v2";
import { z } from "zod";

export const Feed = defineEntity({
  name: "feeds",
  storage: "sqlite",
  // Project-tier per-resource sqlite path: <resource-folder>/feed.db.
  // Matches the existing in-binary path so existing user data opens unchanged.
  filename: "feed.db",
  primaryKey: "id",
  schema: z.object({
    id:                  z.string().uuid(),
    title:               z.string(),
    url:                 z.string().url(),
    site_url:            z.string().nullable(),
    description:         z.string().nullable(),
    favicon_data:        z.string().nullable(),
    category_id:         z.string().uuid().nullable(),
    fetch_interval_secs: z.number().int().min(60).default(1800),
    last_fetched_at:     z.number().int().nullable(),
    last_error:          z.string().nullable(),
    article_count:       z.number().int().default(0),
    unread_count:        z.number().int().default(0),
    is_muted:            z.boolean().default(false),
    created_at:          z.number().int(),
    updated_at:          z.number().int(),
  }),
  indexes: [
    // url has UNIQUE in the SQL DDL; keeping the explicit index here so the
    // SDK's auto-DDL path also creates it for any fresh-from-empty-folder
    // open (idempotent — `CREATE UNIQUE INDEX IF NOT EXISTS`).
    { on: ["url"], unique: true },
  ],
  // Mirrors SCHEMA_MIGRATIONS::feeds.category_id REFERENCES categories(id)
  // ON DELETE SET NULL.
  references: [
    { column: "category_id", table: "categories", refColumn: "id", onDelete: "SET NULL" },
  ],
});
