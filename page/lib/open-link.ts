import type { AppletCtx } from "@rightplace/applet-sdk/v2";

/** RightPlace's own Browser Applet: its project tool reads `{ url }` from its seed. */
export const IN_APP_BROWSER = "@rightplace/browser";

/**
 * Open a web address in RightPlace's Browser tool tab. A host without
 * `openAppletTool`, a device without the Browser Applet (the call is refused)
 * and a non-web link go to the system default browser instead.
 */
export async function openLink(ctx: AppletCtx, url: string): Promise<void> {
  const openTool = ctx.sdk.workspaces?.openAppletTool;
  if (openTool && /^https?:\/\//i.test(url)) {
    try {
      await openTool({ appletId: IN_APP_BROWSER, seed: { url } });
      return;
    } catch (error) {
      console.warn("[rss-feed] in-app browser unavailable, using the default browser:", error);
    }
  }
  await ctx.sdk.openExternal?.(url);
}
