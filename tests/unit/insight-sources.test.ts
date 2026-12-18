import { describe, expect, it } from "vitest";
import { mergeByLanguage, translationSourceFor } from "../../page/lib/insight-sources.js";

describe("insight sources", () => {
  it("offers translations of both sources, the shown source first", () => {
    const own = [{ language: "ja" }];
    const other = [{ language: "ko" }, { language: "ja" }];
    expect(mergeByLanguage(own, other).map((row) => row.language)).toEqual(["ja", "ko"]);
  });

  it("reads a translation from the shown source, else from the other one", () => {
    const own = [{ language: "ja" }];
    const other = [{ language: "ko" }];
    expect(translationSourceFor("ja", "reader", own, other)).toBe("reader");
    // A Korean translation saved for the RSS text still shows when Reader is the shown source.
    expect(translationSourceFor("ko", "reader", own, other)).toBe("rss");
    expect(translationSourceFor("fr", "reader", own, other)).toBe("reader");
  });
});
