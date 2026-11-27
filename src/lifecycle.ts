// applets/rss-feed/src/lifecycle.ts
//
// Resource lifecycle wiring (G6, spec §8). On every `resource-created` event
// for an `rss_feed`-typed resource the host emits, we run the bundled
// SCHEMA_MIGRATIONS against the new resource's project-tier `feed.db` and
// log a single activity entry (Q9 minimal).
//
// `onResourceDelete` is intentionally a no-op — the host removes the
// resource folder, FK ON DELETE CASCADE handles in-DB cleanup, and the
// SDK's auto-unregister-on-Feed-delete arms the `defineCron` perRow
// teardown for any active per-feed cron tasks.
//
// Activity log: the v2 AppletSdk does not yet surface a typed
// `sdk.activity.log` field (Batch 2 scope). To keep the contract observable
// in tests + open the door for the future typed surface, we emit an
// `activity.log` Tauri event via `ctx.events.emit` — the host listens on
// this channel to write into the user's activity stream. Once SP2 ships
// `sdk.activity.log`, swap this for the typed call without changing
// activity-stream semantics.

import type { AppletCtx } from "@rightplace/applet-sdk/v2";

import { SCHEMA_MIGRATIONS } from "./lib/schema.js";

interface ProjectDbLike {
  migrate(
    migrations: { id: string; sql: string }[],
    opts?: { resourceId?: string; filename?: string },
  ): Promise<unknown>;
}

/**
 * Resolve a `migrate`-capable bridge from `ctx.sdk`. Production SDK splices
 * `sdk.projectDb` onto every per-resource ctx (SP2.1); the unit harness only
 * exposes `sdk.db`. Both surfaces accept the SCHEMA_MIGRATIONS shape, so we
 * pick whichever is present and pass through.
 */
function pickMigrator(ctx: AppletCtx): ProjectDbLike {
  const sdk = ctx.sdk as Record<string, unknown>;
  const projectDb = sdk.projectDb as ProjectDbLike | undefined;
  if (projectDb && typeof projectDb.migrate === "function") return projectDb;
  return ctx.sdk.db as unknown as ProjectDbLike;
}

export async function registerLifecycle(ctx: AppletCtx): Promise<void> {
  const lifecycle = ctx.sdk.lifecycle;
  if (!lifecycle) {
    // No resourceTypes declared in applet.json (or running outside a host
    // that supports lifecycle subscriptions). Nothing to wire.
    return;
  }
  await lifecycle.onResourceCreate(async (evt) => {
    const migrator = pickMigrator(ctx);
    await migrator.migrate(SCHEMA_MIGRATIONS, {
      resourceId: evt.resourceId,
      filename: "feed.db",
    });
    await ctx.events.emit("activity.log", {
      title: "RSS resource initialized",
      severity: "info",
      resourceId: evt.resourceId,
    });
  });
  // onResourceDelete: no-op (FK cascade + folder rm handle data; cron
  // perRow auto-unregisters as Feed rows go away).

  if (ctx.sdk.remoteMedia) {
    try {
      await ctx.sdk.remoteMedia.registerCachePolicy("article", 90);
    } catch {
      // best-effort
    }
  }
}
