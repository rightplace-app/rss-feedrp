// applets/rss-feed/src/components/ArticleContent.tsx
//
// Renders a chunk of article HTML (RSS-supplied or Mozilla Readability
// output) as a real React subtree. Replaces the previous iframe-srcdoc
// pattern, which forced regex-based image-URL rewriting and tripped CSP
// while images were being acquired.
//
// Pipeline:
//   1. DOMPurify sanitizes the HTML (drops <script>, on*= handlers,
//      javascript: URLs, etc.) before any parsing happens.
//   2. `html-react-parser` walks the sanitized DOM and emits React.
//   3. Custom `replace` swaps:
//        <img>  → <RemoteMedia src=... resourceId=... kind="image" />
//        <a>    → <ArticleLink href=... /> — opens via ctx.sdk.openExternal
//      Everything else passes through (ul/li, blockquote, pre, code, etc.).
//
// Trade-off vs the iframe sandbox: this component runs the article markup
// in the same JS context as the host. The DOMPurify pass is therefore
// non-negotiable — never render raw feed HTML without it.
import { useMemo, type ReactNode } from "react";
import parse, { domToReact, type DOMNode, type HTMLReactParserOptions } from "html-react-parser";
import DOMPurify from "dompurify";
import { RemoteMedia } from "@rightplace/ui";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";

interface ArticleContentProps {
  ctx: AppletCtx;
  /** Resource id used by the remote-media cache to scope refs. Article id. */
  resourceId: string;
  /** Raw article HTML — sanitized before render. */
  html: string;
  className?: string;
}

export function ArticleContent({
  ctx,
  resourceId,
  html,
  className,
}: ArticleContentProps) {
  // DOMPurify + html-react-parser cost 100-500ms on a long article. Keep
  // the heavy work inside `useMemo` so toolbar toggles / focus changes /
  // parent re-renders don't redo it. Re-parses only when (html,
  // resourceId, ctx) actually change.
  const tree = useMemo(() => {
    const safe = DOMPurify.sanitize(html, {
      USE_PROFILES: { html: true },
      // The base profile already strips on*= handlers; we additionally
      // forbid <iframe>/<form>/<input>/<style>/<link> etc. — RSS articles
      // never need them and they only widen the attack surface.
      FORBID_TAGS: ["iframe", "form", "input", "button", "select", "textarea", "style", "link"],
      FORBID_ATTR: ["style"],
    });

    // `node.type === "tag"` is more robust than `instanceof Element` —
    // bundling can produce two `Element` classes from the same domhandler
    // version, breaking the instanceof check across module boundaries.
    const options: HTMLReactParserOptions = {
      replace: (node) => {
        if (!isTagNode(node)) return undefined;
        const name = node.name?.toLowerCase();

        if (name === "img") {
          const src = (node.attribs?.src ?? "").trim();
          if (!src) return <></>;
          const alt = node.attribs?.alt ?? "";
          const w = node.attribs?.width ? Number(node.attribs.width) : undefined;
          const h = node.attribs?.height ? Number(node.attribs.height) : undefined;
          console.log("[ArticleContent] swap <img> -> RemoteMedia", { src, resourceId });
          return (
            <RemoteMedia
              src={src}
              resourceId={resourceId}
              kind="image"
              alt={alt}
              width={Number.isFinite(w) ? w : undefined}
              height={Number.isFinite(h) ? h : undefined}
              className="comp-rss-article__img"
            />
          );
        }

        if (name === "a") {
          const href = (node.attribs?.href ?? "").trim();
          const children = node.children
            ? domToReact(node.children as DOMNode[], options)
            : null;
          return (
            <ArticleLink ctx={ctx} href={href}>
              {children}
            </ArticleLink>
          );
        }

        return undefined;
      },
    };

    return parse(safe, options);
  }, [html, resourceId, ctx]);

  return (
    <div
      className={["comp-rss-article", className].filter(Boolean).join(" ")}
    >
      {tree}
    </div>
  );
}

interface TagNode {
  type: "tag";
  name?: string;
  attribs?: Record<string, string>;
  children?: unknown[];
}

function isTagNode(node: unknown): node is TagNode {
  return typeof node === "object"
    && node !== null
    && (node as { type?: string }).type === "tag";
}

function ArticleLink({
  ctx,
  href,
  children,
}: {
  ctx: AppletCtx;
  href: string;
  children: ReactNode;
}) {
  const safe = isSafeHref(href);
  if (!safe) {
    // Drop the anchor; render the visible label so reading flow isn't
    // broken when a feed includes a `javascript:`/`data:` link.
    return <span className="comp-rss-article__dead-link">{children}</span>;
  }
  return (
    <a
      href={href}
      onClick={(e) => {
        e.preventDefault();
        void ctx.sdk.openExternal?.(href);
      }}
      className="comp-rss-article__link"
    >
      {children}
    </a>
  );
}

/** Allow only http(s), mailto, and protocol-relative URLs through to the
 *  click handler. Everything else (`javascript:`, `data:`, `vbscript:`)
 *  gets rendered as plain text. */
function isSafeHref(href: string): boolean {
  if (!href) return false;
  const t = href.trim().toLowerCase();
  if (t.startsWith("//")) return true;
  if (t.startsWith("http://") || t.startsWith("https://")) return true;
  if (t.startsWith("mailto:")) return true;
  if (t.startsWith("#") || t.startsWith("/")) return true;
  return false;
}
