// applets/rss-feed/src/entities/category.ts
//
// `categories` table — schema parity with rss_feed/store.rs.

import { defineEntity } from "@rightplace/applet-sdk/v2";
import { z } from "zod";

export const Category = defineEntity({
  name: "categories",
  storage: "sqlite",
  filename: "feed.db",
  primaryKey: "id",
  schema: z.object({
    id:         z.string().uuid(),
    name:       z.string(),
    sort_order: z.number().int().default(0),
    created_at: z.number().int(),
  }),
  indexes: [],
});
