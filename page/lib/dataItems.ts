// What the reading pane hands to another Applet (`ctx.sdk.dataTypes`): the selected part of the
// article, or the whole article when nothing is selected, as the types the target takes.
import type { DataItem, DataWants } from "@rightplace/applet-sdk/v2";

export const TEXT_TYPE = "@rightplace/core:text";
export const URL_TYPE = "@rightplace/core:url";
export const IMAGE_URL_TYPE = "@rightplace/core:image-url";
/** The types the pane offers, as `applet.json::dataTypes.provides` declares them. */
export const ARTICLE_TYPES = [TEXT_TYPE, URL_TYPE, IMAGE_URL_TYPE];

/** One handover holds at most this many items; Core refuses more. */
const MAX_ITEMS = 50;
const LABEL_CHARS = 80;
const BLOCKS = "p,div,section,article,h1,h2,h3,h4,h5,h6,li,blockquote,pre,tr,figure,figcaption,br";

export interface ArticleSelection { text: string; html: string }
export interface HandedArticle { title: string; url: string; html: string }

const shortLabel = (text: string) => Array.from(text.replace(/\s+/g, " ").trim()).slice(0, LABEL_CHARS).join("");
const linkText = (text: string) => text.replace(/\s+/g, " ").trim().replace(/[\\[\]]/g, "\\$&");
/** An address inside `(…)`: a space or parenthesis would end it early. */
const linkTarget = (url: string) => url.replace(/[ ()<>]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

function webUrl(value: string | null, base: string): string | null {
  if (!value || value.startsWith("#")) return null;
  try {
    const url = new URL(value, base || undefined);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}

/** The HTML as an inert document, with absolute addresses and without anything that is not content. */
function parse(html: string, base: string): HTMLElement {
  const { body } = new DOMParser().parseFromString(html, "text/html");
  body.querySelectorAll("script,style,noscript,template,iframe,object,embed").forEach((el) => el.remove());
  for (const [selector, attribute] of [["a[href]", "href"], ["img[src]", "src"]] as const) {
    body.querySelectorAll(selector).forEach((el) => {
      const url = webUrl(el.getAttribute(attribute), base);
      if (url) el.setAttribute(attribute, url);
      else el.removeAttribute(attribute);
    });
  }
  return body;
}

/** Text with a line break after each block, so paragraphs do not run together. */
function plainText(body: HTMLElement): string {
  const copy = body.cloneNode(true) as HTMLElement;
  copy.querySelectorAll(BLOCKS).forEach((el) => el.after("\n"));
  return (copy.textContent ?? "").replace(/[ \t]*\n\s*/g, "\n").trim();
}

/** `toMarkdown` is the shared editor's `htmlToMarkdown`, passed in because it is loaded at the drop. */
export function articleItems(
  wants: DataWants,
  selection: ArticleSelection | null,
  article: HandedArticle,
  toMarkdown: (html: string) => string,
): DataItem[] {
  const body = parse(selection?.html ?? article.html, article.url);
  const items: DataItem[] = [];

  if (wants.markdown || wants.types.includes(TEXT_TYPE)) {
    const text = plainText(body) || (selection?.text.trim() ?? "");
    const markdown = toMarkdown(body.innerHTML);
    if (text || markdown) {
      const label = shortLabel(selection ? text : article.title || text);
      items.push({ type: TEXT_TYPE, value: text, markdown, ...(label ? { label } : {}) });
    }
  }

  if (wants.types.includes(URL_TYPE)) {
    const links = new Map<string, string>();
    body.querySelectorAll("a[href]").forEach((el) => {
      const url = el.getAttribute("href")!;
      if (!links.has(url)) links.set(url, el.textContent?.trim() || url);
    });
    const own = webUrl(article.url, "");
    if (links.size === 0 && own) links.set(own, article.title || own);
    for (const [url, name] of links) {
      items.push({ type: URL_TYPE, value: url, markdown: `[${linkText(name)}](${linkTarget(url)})`, label: shortLabel(name) });
    }
  }

  if (wants.types.includes(IMAGE_URL_TYPE)) {
    const images = new Map<string, string>();
    body.querySelectorAll("img[src]").forEach((el) => {
      const url = el.getAttribute("src")!;
      if (!images.has(url)) images.set(url, el.getAttribute("alt")?.trim() ?? "");
    });
    for (const [url, alt] of images) {
      items.push({ type: IMAGE_URL_TYPE, value: url, markdown: `![${linkText(alt)}](${linkTarget(url)})`, label: shortLabel(alt || url) });
    }
  }

  return items.slice(0, MAX_ITEMS);
}
