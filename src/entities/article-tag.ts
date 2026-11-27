// applets/rss-feed/src/entities/article-tag.ts
//
// `article_tags` junction table — schema parity with rss_feed/store.rs.
//
// ── Composite PK workaround (SDK gap) ─────────────────────────────────
// The SP2.1 SDK's `defineEntity` declares `primaryKey: keyof T & string` —
// a SINGLE column name (apps/rightplace-applet-sdk/src/v2/entity.ts L46).
// The source SQL has `PRIMARY KEY (article_id, tag_id)`. Since the
// hand-rolled SCHEMA_MIGRATIONS (lib/schema.ts) creates the table with
// the composite PK before the SDK's auto-DDL runs, the on-disk constraint
// is correct — SDK's `CREATE TABLE IF NOT EXISTS ... PRIMARY KEY ("article_id")`
// becomes a no-op against the existing correctly-shaped table.
//
// However, the SDK's `findById`, `update`, `delete`, `upsert` only key on
// the declared single PK — those methods are not safe to use against
// `article_tags` because (article_id, X) is not unique. The hooks layer
// must use `Article.find({ where: { article_id, tag_id } })` and `raw()`
// for inserts/deletes against this junction. SP2.1 should grow real
// composite-PK support before this entity gets typed CRUD; tracked as a
// follow-up SDK extension.
// ────────────────────────────────────────────────────────────────────

import { defineEntity } from "@rightplace/applet-sdk/v2";
import { z } from "zod";

export const ArticleTag = defineEntity({
  name: "article_tags",
  storage: "sqlite",
  filename: "feed.db",
  // Workaround: declared PK is `article_id` to satisfy the SDK's single-PK
  // constraint. Real PK on disk is composite (article_id, tag_id) per
  // SCHEMA_MIGRATIONS. See block comment above. Junction-row mutations
  // must go through Article.raw() until SDK gains composite-PK support.
  primaryKey: "article_id",
  schema: z.object({
    article_id: z.string().uuid(),
    tag_id:     z.string().uuid(),
  }),
  indexes: [],
  // Mirrors SCHEMA_MIGRATIONS — both columns cascade-delete from their
  // parent tables. See block comment above re: composite-PK SDK gap.
  references: [
    { column: "article_id", table: "articles", refColumn: "id", onDelete: "CASCADE" },
    { column: "tag_id",     table: "tags",     refColumn: "id", onDelete: "CASCADE" },
  ],
});
