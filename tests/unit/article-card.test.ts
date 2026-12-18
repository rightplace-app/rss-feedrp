import { describe, expect, it } from "vitest";
import { cardExcerpt, firstImageSrc } from "../../page/lib/article-card.js";

describe("cardExcerpt", () => {
  it("decodes entities and drops markup", () => {
    expect(cardExcerpt("<p>Tom &amp; Jerry&#39;s &#x41; &quot;show&quot;&nbsp;now</p>")).toBe("Tom & Jerry's A \"show\" now");
  });
  it("drops script, style, noscript and figcaption text", () => {
    expect(cardExcerpt("<script>x()</script><style>p{}</style><noscript>n</noscript><figure><img src=\"a\"><figcaption>cap</figcaption></figure>Hi")).toBe("Hi");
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
