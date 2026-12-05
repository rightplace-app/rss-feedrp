// applets/rss-feed/src/lib/favicon.ts
//
// Best-effort favicon fetcher. Pulls `<protocol>//<host>/favicon.ico` from
// the feed's site URL and writes it to project-tier
// `<resource-folder>/favicons/<feed_id>.png` via `sdk.projectFs`. Never
// throws — favicons are decorative, so any network/parse/write error is
// swallowed.
//
// Path resolution: `sdk.projectFs.*` writes are scoped to
// `ctx.resourceFolderPath` automatically (SP2.1), so callers pass a
// folder-relative path like `favicons/<feed_id>.png`. In test ctx the
// `projectFs` bridge may be absent — we fall back to `sdk.fs` (also
// project-tier when an entity declared a `filename` on the same DB).

import type { AppletCtx } from "@rightplace/applet-sdk/v2";

interface ProjectFsLike {
  mkdir(path: string): Promise<unknown>;
  writeFileBase64(path: string, base64: string): Promise<unknown>;
}

function pickFs(ctx: AppletCtx): ProjectFsLike | null {
  const sdk = ctx.sdk as Record<string, unknown>;
  const projectFs = sdk.projectFs as ProjectFsLike | undefined;
  if (
    projectFs &&
    typeof projectFs.mkdir === "function" &&
    typeof projectFs.writeFileBase64 === "function"
  ) {
    return projectFs;
  }
  // Fallback: the v2 SDK's `fs` surface is JSON-only, so we cannot
  // round-trip binary through it. Return null and let the caller skip.
  return null;
}

export async function fetchFavicon(
  siteUrl: string,
  feedId: string,
  ctx: AppletCtx,
): Promise<void> {
  if (!ctx.sdk.http) return;
  const fs = pickFs(ctx);
  if (!fs) return;
  try {
    const url = new URL(siteUrl);
    const iconUrl = `${url.protocol}//${url.host}/favicon.ico`;
    const res = (await ctx.sdk.http.request(iconUrl, {
      method: "GET",
      timeout: 10_000,
      responseType: "binary",
      signal: ctx.signal,
    })) as { status: number; body: number[] | Uint8Array };
    if (res.status >= 200 && res.status < 300) {
      const bytes =
        res.body instanceof Uint8Array
          ? res.body
          : new Uint8Array(res.body ?? []);
      let bin = "";
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      const b64 = btoa(bin);
      await fs.mkdir("favicons");
      await fs.writeFileBase64(`favicons/${feedId}.png`, b64);
    }
  } catch {
    /* favicon best-effort — swallow all failures */
  }
}
