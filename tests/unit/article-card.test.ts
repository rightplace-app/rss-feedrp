import { describe, expect, it } from "vitest";
import { authorPortrait, cardExcerpt, firstImageSrc, readerPreview } from "../../page/lib/article-card.js";

describe("cardExcerpt", () => {
  it("decodes entities and drops markup", () => {
    expect(cardExcerpt("<p>Tom &amp; Jerry&#39;s &#x41; &quot;show&quot;&nbsp;now</p>")).toBe("Tom & Jerry's A \"show\" now");
  });
  it("drops script, style, noscript and figcaption text", () => {
    expect(cardExcerpt("<script>x()</script><style>p{}</style><noscript>n</noscript><figure><img src=\"a\"><figcaption>cap</figcaption></figure>Hi")).toBe("Hi");
  });
  it("adds no space for inline tags inside a sentence", () => {
    expect(cardExcerpt('<p>번역된 <a href="x">본문</a>입니다.</p><p>Next</p>')).toBe("번역된 본문입니다. Next");
  });
    it("collapses whitespace", () => {
    expect(cardExcerpt("  a \n\n <br> b ")).toBe("a b");
  });
  it("cuts long text on a word boundary with an ellipsis", () => {
    const out = cardExcerpt("word ".repeat(140));
    expect(out.length).toBeLessThanOrEqual(601);
    expect(out.endsWith("…")).toBe(true);
    expect(out.endsWith(" …")).toBe(false);
  });
  it("returns an empty string for missing input", () => {
    expect(cardExcerpt(null)).toBe("");
    expect(cardExcerpt(undefined)).toBe("");
  });
});

describe("firstImageSrc", () => {
  it("returns the first http(s) image", () => {
    expect(firstImageSrc('<img src="data:x"><img alt="" src="https://e/a.jpg?x=1&amp;y=2">')).toBe("https://e/a.jpg?x=1&y=2");
  });
  it("returns null without an image", () => {
    expect(firstImageSrc("<p>none</p>")).toBeNull();
    expect(firstImageSrc(null)).toBeNull();
  });
});

describe("authorPortrait", () => {
  const html = '<h1>T</h1><img src="https://e/hero.jpg" alt=""><p><a href="/a"><img alt="Stevie Bonifield" width="36" src="https://e/s.jpg?a=1&amp;b=2"></a></p>';
  it("finds the image named after the author", () => {
    expect(authorPortrait(html, " stevie bonifield ")).toBe("https://e/s.jpg?a=1&b=2");
  });
  it("returns null for another author, a data address or no author", () => {
    expect(authorPortrait(html, "Someone Else")).toBeNull();
    expect(authorPortrait('<img alt="A" src="data:x">', "A")).toBeNull();
    expect(authorPortrait(html, "")).toBeNull();
  });
});

describe("readerPreview", () => {
  it("skips the title and byline and does not take the portrait as the image", () => {
    const html = '<h1>T</h1><address>Jane Doe · Site</address><p><img alt="Jane Doe" src="https://e/jane.jpg"><img src="https://e/hero.jpg">Body &amp; more</p>';
    expect(readerPreview(html, "Jane Doe")).toEqual({ excerpt: "Body & more", image: "https://e/hero.jpg", authorImage: "https://e/jane.jpg" });
  });
});
