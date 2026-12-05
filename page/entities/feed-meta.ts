// applets/rss-feed/src/entities/feed-meta.ts
//
// `feed_meta` key-value store — schema parity with rss_feed/store.rs.

import { defineEntity } from "@rightplace/applet-sdk/v2";
import { z } from "zod";

export const FeedMeta = defineEntity({
  name: "feed_meta",
  storage: "sqlite",
  filename: "feed.db",
  primaryKey: "key",
  schema: z.object({
    key:   z.string(),
    value: z.string().nullable(),
  }),
  indexes: [],
});
