import { useCallback, useState } from "react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
// Bundle the shared reader for Core UI versions whose import map predates it.
import { SafeIframe } from "@rightplace/ui/src/components/SafeIframe";

interface ArticleContentProps {
  ctx: AppletCtx;
  resourceId: string;
  html: string;
  baseUrl?: string;
}

export function ArticleContent({ ctx, resourceId, html, baseUrl }: ArticleContentProps) {
  const [height, setHeight] = useState<number>();
  const media = ctx.sdk.remoteMedia;
  const resolveImage = useCallback(async (url: string, signal: AbortSignal) => {
    if (!media || signal.aborted) return null;
    const result = await media.acquire(resourceId, url, "article");
    if (signal.aborted || result.status !== "ok" || !result.mime.startsWith("image/")) return null;
    return result.localUrl;
  }, [media, resourceId]);

  return (
    <SafeIframe
      className="comp-rss-article"
      title="Article content"
      html={html}
      baseUrl={baseUrl || undefined}
      resolveImage={media ? resolveImage : undefined}
      onHeightChange={setHeight}
      style={{ height: height ?? 150 }}
      onOpenLink={ctx.sdk.openExternal}
    />
  );
}
