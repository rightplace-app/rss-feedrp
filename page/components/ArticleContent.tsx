import { useCallback } from "react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
// Bundle the shared reader for Core UI versions whose import map predates it.
import { SafeIframe } from "@rightplace/ui";
import { openLink } from "../lib/open-link.js";

interface ArticleContentProps {
  ctx: AppletCtx;
  resourceId: string;
  html: string;
  baseUrl?: string;
}

export function ArticleContent({ ctx, resourceId, html, baseUrl }: ArticleContentProps) {
  const media = ctx.sdk.remoteMedia;
  const resolveImage = useCallback(async (url: string, signal: AbortSignal) => {
    if (!media || signal.aborted) return null;
    const result = await media.acquire(resourceId, url, "article");
    if (signal.aborted || result.status !== "ok" || !result.mime.startsWith("image/")) return null;
    return result.localUrl;
  }, [media, resourceId]);
  const openInBrowser = useCallback((url: string) => { void openLink(ctx, url); }, [ctx]);

  return (
    <SafeIframe
      className="comp-rss-article"
      title="Article content"
      html={html}
      baseUrl={baseUrl || undefined}
      resolveImage={media ? resolveImage : undefined}
      fitContent
      appearance="host"
      onOpenLink={openInBrowser}
    />
  );
}
