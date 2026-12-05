// applets/rss-feed/src/events.ts
//
// Typed cross-applet events the RSS applet emits (spec §4). All three
// events are bound at applet mount via `registerAppletMethods({ events,
// eventRuntime })`. In the unit harness they are bound via
// `createTestCtx({ events: [...] })` so hook bodies under test can call
// `feedAdded.emit(...)` etc. directly.
//
// Calling `.emit` before `bindRuntime` throws "no bound runtime".
//
// `feedUpdated` carries the freshly-refreshed Feed row plus `newCount` —
// the number of newly-inserted articles in the latest fetch (zero on
// no-op refreshes). Emitted by `lib/fetch-feed.ts::fetchAndStoreArticles`
// after the article insert loop succeeds.
//
// `articleStarred` is emitted by `hooks/articles.ts::markStarred` only
// when the article transitions to is_starred = true — un-starring is
// silent.

import { defineEvent } from "@rightplace/applet-sdk/v2";
import { z } from "zod";

import { Feed, Article } from "./entities/index.js";

export const feedAdded = defineEvent(
  "@rightplace/rss-feed.feedAdded",
  z.object({ feed: Feed.schema }),
);

export const feedUpdated = defineEvent(
  "@rightplace/rss-feed.feedUpdated",
  z.object({ feed: Feed.schema, newCount: z.number().int() }),
);

export const articleStarred = defineEvent(
  "@rightplace/rss-feed.articleStarred",
  z.object({ article: Article.schema }),
);
