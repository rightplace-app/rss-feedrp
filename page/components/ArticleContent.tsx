import { useCallback, useEffect } from "react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
// Bundle the shared reader for Core UI versions whose import map predates it.
import { SafeIframe } from "@rightplace/ui";
import { openLink } from "../lib/open-link.js";
import type { ArticleSelection } from "../lib/dataItems.js";

interface ArticleContentProps {
  ctx: AppletCtx;
  resourceId: string;
  html: string;
  baseUrl?: string;
  /** The text selected in the article, or null when nothing is. */
  onSelectionChange?: (selection: ArticleSelection | null) => void;
}

export function ArticleContent({ ctx, resourceId, html, baseUrl, onSelectionChange }: ArticleContentProps) {
  const media = ctx.sdk.remoteMedia;
  const resolveImage = useCallback(async (url: string, signal: AbortSignal) => {
    if (!media || signal.aborted) return null;
    const result = await media.acquire(resourceId, url, "article");
    if (signal.aborted || result.status !== "ok" || !result.mime.startsWith("image/")) return null;
    return result.localUrl;
  }, [media, resourceId]);
  const openInBrowser = useCallback((url: string) => { void openLink(ctx, url); }, [ctx]);

  // Another body or view has no selection of this one.
  useEffect(() => () => onSelectionChange?.(null), [html, onSelectionChange]);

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
      onSelectionChange={onSelectionChange}
    />
  );
}
