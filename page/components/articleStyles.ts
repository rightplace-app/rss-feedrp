// Injects article-reading stylesheet on module load. Bundle has no CSS
// pipeline yet (vite lib build emits a sibling `style.css` the trusted-
// tier loader doesn't fetch), so we ship the styles as a string and
// append a `<style id="rss-article-styles">` tag once per webview.
//
// All selectors use the `.comp-rss-article*` / `.comp-rss-reading*` BEM
// classes the components already attach — no Tailwind utilities, since
// the article subtree is sanitized HTML and DOMPurify strips any
// `class=` we don't whitelist.

const STYLE_ID = "rss-article-styles";

const CSS = `
.comp-rss-reading__title {
  font-size: 15px;
  font-weight: 600;
  letter-spacing: -0.01em;
}

/* The Scroll element fills its column edge-to-edge so the scrollbar
   sits at the far right. The inner wrapper caps line length for
   readability. */
.comp-rss-reading__body {
  width: 100%;
}
.comp-rss-reading__body-inner {
  max-width: 720px;
  margin: 0 auto;
  width: 100%;
}


.comp-rss-reading__view-tools {
  display: flex;
  justify-content: center;
  margin-bottom: 20px;
}
.comp-rss-reading__view-tools > [role="tablist"] {
  flex-wrap: wrap;
  justify-content: center;
}
.comp-rss-reading__view-label,
.comp-rss-reading__language {
  display: flex;
  align-items: center;
  gap: 6px;
}
.comp-rss-reading__language {
  margin-bottom: 16px;
  gap: 8px;
}
.comp-rss-reading__language [role="combobox"] {
  width: auto;
  min-width: 120px;
}
.comp-rss-reading__summary {
  white-space: pre-wrap;
}

.comp-rss-reading__metrics-label {
  margin-top: 14px;
  font-size: 13px;
}
.comp-rss-reading__insights-status,
.comp-rss-reading__stats dt {
  font-size: 13px;
  opacity: 0.7;
}
.comp-rss-reading__stats {
  display: flex;
  flex-wrap: wrap;
  gap: 16px 24px;
  border-block: 1px solid var(--border);
  padding-block: 14px;
}
.comp-rss-reading__stats dd {
  margin: 4px 0 0;
  font-variant-numeric: tabular-nums;
}
.comp-rss-reading__translated-title {
  margin-bottom: 12px;
  font-size: 19px;
  font-weight: 600;
}
.comp-rss-article {
  font-size: 15px;
  line-height: 1.65;
  color: color-mix(in oklch, var(--foreground), transparent 8%);
  word-wrap: break-word;
  overflow-wrap: break-word;
}

.comp-rss-article > * + * { margin-top: 1em; }

.comp-rss-article h1,
.comp-rss-article h2,
.comp-rss-article h3,
.comp-rss-article h4 {
  font-weight: 700;
  letter-spacing: -0.015em;
  line-height: 1.25;
  margin-top: 1.6em;
  margin-bottom: 0.4em;
}
.comp-rss-article h1 { font-size: 1.7em; }
.comp-rss-article h2 { font-size: 1.35em; }
.comp-rss-article h3 { font-size: 1.15em; }
.comp-rss-article h4 { font-size: 1em; }
.comp-rss-article > h1:first-child,
.comp-rss-article > h2:first-child {
  margin-top: 0;
}

.comp-rss-article p {
  margin: 0;
}
.comp-rss-article p + p {
  margin-top: 1em;
}

.comp-rss-article__meta {
  font-size: 13px;
  opacity: 0.7;
  margin-top: 0.25em !important;
  margin-bottom: 1.4em !important;
}

.comp-rss-article__img,
.comp-rss-article img {
  display: block;
  max-width: 100%;
  height: auto;
  border-radius: 6px;
  margin: 1.2em auto;
}

.comp-rss-article figure {
  margin: 1.4em 0;
}
.comp-rss-article figure img {
  margin: 0 auto;
}
.comp-rss-article figcaption {
  font-size: 13px;
  opacity: 0.7;
  text-align: center;
  margin-top: 0.5em;
}

.comp-rss-article a,
.comp-rss-article__link {
  color: var(--primary);
  text-decoration: underline;
  text-underline-offset: 2px;
  text-decoration-thickness: 1px;
}
.comp-rss-article a:hover { opacity: 0.85; }

.comp-rss-article__dead-link {
  text-decoration: line-through;
  opacity: 0.7;
}

.comp-rss-article ul,
.comp-rss-article ol {
  padding-left: 1.5em;
  margin: 1em 0;
}
.comp-rss-article li { margin: 0.35em 0; }
.comp-rss-article ul { list-style: disc; }
.comp-rss-article ol { list-style: decimal; }

.comp-rss-article blockquote {
  margin: 1.2em 0;
  padding: 0.2em 0 0.2em 1em;
  border-left: 3px solid color-mix(in oklch, var(--foreground), transparent 82%);
  opacity: 0.85;
  font-style: italic;
}

.comp-rss-article code {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.9em;
  background: color-mix(in oklch, var(--foreground), transparent 94%);
  padding: 0.12em 0.32em;
  border-radius: 4px;
}
.comp-rss-article pre {
  background: color-mix(in oklch, var(--foreground), transparent 95%);
  border: 1px solid color-mix(in oklch, var(--foreground), transparent 92%);
  padding: 0.9em 1em;
  border-radius: 6px;
  overflow-x: auto;
  font-size: 13px;
  line-height: 1.55;
}
.comp-rss-article pre code {
  background: transparent;
  padding: 0;
  font-size: inherit;
}

.comp-rss-article hr {
  border: 0;
  border-top: 1px solid color-mix(in oklch, var(--foreground), transparent 88%);
  margin: 1.8em 0;
}

.comp-rss-article table {
  width: 100%;
  border-collapse: collapse;
  margin: 1.2em 0;
  font-size: 14px;
}
.comp-rss-article th,
.comp-rss-article td {
  border: 1px solid color-mix(in oklch, var(--foreground), transparent 88%);
  padding: 0.5em 0.7em;
  text-align: left;
}
.comp-rss-article th {
  background: color-mix(in oklch, var(--foreground), transparent 96%);
  font-weight: 600;
}
`;

export function injectArticleStyles(): void {
  if (typeof document === "undefined") return;
  // Replace, don't skip — a prior bundle version may have injected an
  // older copy under the same id (CEF webview persists across applet
  // reloads in dev). Without this, CSS rule changes never reach the DOM
  // until the host process restarts.
  const existing = document.getElementById(STYLE_ID);
  if (existing) existing.remove();
  const el = document.createElement("style");
  el.id = STYLE_ID;
  el.textContent = CSS;
  document.head.appendChild(el);
}
