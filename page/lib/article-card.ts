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

/** Plain-text start of an article's HTML, cut at `maxChars` on a word boundary. */
export function cardExcerpt(html: string | null | undefined, maxChars = 600): string {
  if (!html) return "";
  const text = decode(
    html
      .replace(/<(script|style|noscript|figcaption)\b[\s\S]*?<\/\1\s*>/gi, " ")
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
