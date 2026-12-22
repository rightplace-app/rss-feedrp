// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { htmlToMarkdown } from "@rightplace/markdown-editor/src/lib/markdownUtils";
import { articleItems } from "../../page/lib/dataItems.js";

const TEXT = "@rightplace/core:text";
const URL_TYPE = "@rightplace/core:url";
const IMAGE = "@rightplace/core:image-url";

const article = {
  title: "The title",
  url: "https://example.org/post",
  html: '<h2>Head</h2><p>First <a href="https://example.org/a">one</a> and <a href="/b">two</a>, <a href="https://example.org/a">again</a>.</p><p><img alt="A cat" src="https://example.org/cat.jpg"></p><script>alert(1)</script>',
};
const items = (wants: { types: string[]; markdown: boolean }, sel: { text: string; html: string } | null, from = article) =>
  articleItems(wants, sel, from, htmlToMarkdown);

describe("articleItems", () => {
  it("gives one text item with Markdown to a target that only takes Markdown", () => {
    const out = items({ types: [], markdown: true }, {
      text: "Read this now",
      html: '<p>Read <a href="https://example.org/a">this</a> now <img src="https://example.org/p.png" alt="pic"></p>',
    });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ type: TEXT, value: "Read this now", label: "Read this now" });
    expect(out[0].markdown).toContain("[this](https://example.org/a)");
    expect(out[0].markdown).toContain("![pic](https://example.org/p.png)");
  });

  it("uses the whole article without a selection, with absolute addresses and no script text", () => {
    const [text] = items({ types: [TEXT], markdown: false }, null);
    expect(text.markdown).toContain("[two](https://example.org/b)");
    expect(text.markdown).not.toContain("alert");
    expect(text.value).toMatch(/^Head\nFirst one and two, again\.$/);
    expect(text.label).toBe("The title");
  });

  it("gives each distinct link once", () => {
    const out = items({ types: [URL_TYPE], markdown: false }, null);
    expect(out.map((item) => item.value)).toEqual(["https://example.org/a", "https://example.org/b"]);
    expect(out[0].markdown).toBe("[one](https://example.org/a)");
  });

  it("gives the article's address when the text has no link", () => {
    const out = items({ types: [URL_TYPE], markdown: false }, { text: "plain", html: "<p>plain</p>" });
    expect(out).toEqual([{ type: URL_TYPE, value: article.url, markdown: `[The title](${article.url})`, label: "The title" }]);
  });

  it("gives each distinct image", () => {
    const out = items({ types: [IMAGE], markdown: false }, null);
    expect(out).toEqual([{ type: IMAGE, value: "https://example.org/cat.jpg", markdown: "![A cat](https://example.org/cat.jpg)", label: "A cat" }]);
  });

  it("leaves out addresses that are not web addresses", () => {
    const html = '<p><a href="javascript:x()">x</a><a href="#n">n</a><img src="data:image/png;base64,AA"></p>';
    const out = items({ types: [URL_TYPE, IMAGE], markdown: false }, { text: "xn", html }, { ...article, url: "" });
    expect(out).toEqual([]);
  });

  it("keeps to the 50 items one handover may hold", () => {
    const html = Array.from({ length: 80 }, (_, i) => `<a href="https://example.org/${i}">${i}</a>`).join(" ");
    expect(items({ types: [TEXT, URL_TYPE], markdown: false }, null, { ...article, html })).toHaveLength(50);
  });

  it("gives nothing for an empty article", () => {
    expect(items({ types: [TEXT, URL_TYPE, IMAGE], markdown: true }, null, { title: "", url: "", html: "" })).toEqual([]);
  });
});
