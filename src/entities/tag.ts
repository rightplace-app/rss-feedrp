// applets/rss-feed/src/entities/tag.ts
//
// `tags` table — schema parity with rss_feed/store.rs. `name` is UNIQUE
// in the source schema; we declare it as a unique index so the SDK's
// auto-DDL path produces equivalent constraints.

import { defineEntity } from "@rightplace/applet-sdk/v2";
import { z } from "zod";

export const Tag = defineEntity({
  name: "tags",
  storage: "sqlite",
  filename: "feed.db",
  primaryKey: "id",
  schema: z.object({
    id:    z.string().uuid(),
    name:  z.string(),
    color: z.string().nullable().optional(),
  }),
  indexes: [
    { on: ["name"], unique: true },
  ],
});
