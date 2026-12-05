// applets/rss-feed/src/entities/article.ts
//
// `articles` table — schema parity with rss_feed/store.rs. Columns use
// snake_case. The composite UNIQUE(feed_id, guid) is enforced by the
// hand-written SCHEMA_MIGRATIONS (lib/schema.ts) — the SDK's auto-DDL
// would only emit per-column indexes, so the parity guarantee is provided
// by `sdk.projectDb.migrate(SCHEMA_MIGRATIONS)` running first at resource
// create.

import { defineEntity } from "@rightplace/applet-sdk/v2";
import { z } from "zod";

export const Article = defineEntity({
  name: "articles",
  storage: "sqlite",
  filename: "feed.db",
  primaryKey: "id",
  schema: z.object({
    id:           z.string().uuid(),
    feed_id:      z.string().uuid(),
    guid:         z.string().nullable(),
    title:        z.string().nullable(),
    link:         z.string().nullable(),
    author:       z.string().nullable(),
    description:  z.string().nullable(),
    content_html: z.string().nullable(),
    pub_date:     z.number().int().nullable(),
    is_read:      z.boolean().default(false),
    is_starred:   z.boolean().default(false),
    fetched_at:   z.number().int(),
  }),
  indexes: [
    // Mirror the explicit indexes in store.rs::init_schema:
    //   idx_articles_feed      on (feed_id)
    //   idx_articles_pub_date  on (pub_date DESC)        — direction omitted; SDK doesn't emit DESC
    //   idx_articles_starred   on (is_starred) WHERE 1   — partial; SDK doesn't emit WHERE
    // The hand-rolled SCHEMA_MIGRATIONS has the full DDL with DESC + partial.
    { on: ["feed_id"] },
    { on: ["pub_date"] },
    { on: ["is_starred"] },
  ],
  // Mirrors SCHEMA_MIGRATIONS::articles.feed_id REFERENCES feeds(id) ON
  // DELETE CASCADE. SDK auto-DDL is a no-op when SCHEMA_MIGRATIONS already
  // created the table; declared here for parity + so a fresh-from-empty
  // open via the SDK gets the same FK shape.
  references: [
    { column: "feed_id", table: "feeds", refColumn: "id", onDelete: "CASCADE" },
  ],
});
