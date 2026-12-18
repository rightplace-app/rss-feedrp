// Text and image for an article card in the Feed view. String-based so it runs without a DOM.

const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " ",
  hellip: "…", mdash: "—", ndash: "–", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”",
};

function decode(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
    if (code[0] === "#") {
      const n = code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : whole;
    }
    return NAMED[code.toLowerCase()] ?? whole;
  });
}

const INLINE_TAG = /<\/?(?:a|abbr|b|bdi|bdo|cite|code|data|dfn|em|i|kbd|mark|q|s|samp|small|span|strong|sub|sup|time|u|var)\b[^>]*>/gi;

/** Plain-text start of an article's HTML, cut at `maxChars` on a word boundary. */
export function cardExcerpt(html: string | null | undefined, maxChars = 600): string {
  if (!html) return "";
  const text = decode(
    html
      .replace(/<(script|style|noscript|figcaption)\b[\s\S]*?<\/\1\s*>/gi, " ")
      // An inline tag (a link, emphasis) sits inside a sentence: no space for it.
      .replace(INLINE_TAG, "")
      .replace(/<[^>]*>/g, " "),
  ).replace(/\s+/g, " ").trim();
  if (text.length <= maxChars) return text;
  const cut = text.slice(0, maxChars);
  const space = cut.lastIndexOf(" ");
  return `${(space > maxChars / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** The `src` of the first `<img>` with an http(s) address, or null. */
export function firstImageSrc(html: string | null | undefined): string | null {
  if (!html) return null;
  for (const match of html.matchAll(/<img\b[^>]*?\ssrc\s*=\s*("([^"]*)"|'([^']*)')/gi)) {
    const src = decode(match[2] ?? match[3] ?? "").trim();
    if (/^https?:\/\//i.test(src)) return src;
  }
  return null;
}

function imgAttrs(html: string): Array<{ src: string; alt: string }> {
  const out: Array<{ src: string; alt: string }> = [];
  for (const match of html.matchAll(/<img\b([^>]*)>/gi)) {
    const attr = (name: string) => {
      const m = match[1].match(new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i"));
      return decode(m?.[2] ?? m?.[3] ?? "").trim();
    };
    out.push({ src: attr("src"), alt: attr("alt") });
  }
  return out;
}

const isWeb = (src: string) => /^https?:\/\//i.test(src);

/** The author's portrait in Reader HTML: the first http(s) image whose alt text is the author's name. */
export function authorPortrait(html: string | null | undefined, author: string | null | undefined): string | null {
  const name = author?.trim().toLowerCase();
  if (!html || !name) return null;
  return imgAttrs(html).find((img) => img.alt.toLowerCase() === name && isWeb(img.src))?.src ?? null;
}

export interface ReaderPreview {
  excerpt: string;
  image: string | null;
  authorImage: string | null;
}

/** A Feed card's preview of Reader HTML, as the backend's `reader_preview`: the text after the
 *  extraction's leading <h1> title and <address> byline, the first image that is not the
 *  author's portrait, and the portrait. */
export function readerPreview(html: string, author: string | null | undefined): ReaderPreview {
  const body = html.replace(/^\s*(?:<h1\b[\s\S]*?<\/h1\s*>\s*|<address\b[\s\S]*?<\/address\s*>\s*)*/i, "");
  const name = author?.trim().toLowerCase();
  const image = imgAttrs(html).find((img) => isWeb(img.src) && !(name && img.alt.toLowerCase() === name))?.src ?? null;
  return { excerpt: cardExcerpt(body), image, authorImage: authorPortrait(html, author) };
}
