import { describe, expect, it } from "vitest";
import { RssViewCache } from "../../page/state/view-cache";

describe("RssViewCache", () => {
  it("keeps what a mount left and drops the oldest entry past its limit", () => {
    const cache = new RssViewCache();
    cache.narrowReadingOpen = true;
    cache.set("feeds", [1]);
    expect(cache.get("feeds")).toEqual([1]);
    expect(cache.narrowReadingOpen).toBe(true);
    for (let i = 0; i < 40; i += 1) cache.set(`articles:${i}`, i);
    expect(cache.get("feeds")).toBeUndefined();
    expect(cache.get("articles:39")).toBe(39);
    cache.dispose();
    expect(cache.get("articles:39")).toBeUndefined();
  });

  it("returns the same reading memory for an article until it is dropped", () => {
    const cache = new RssViewCache();
    const memory = cache.readingFor("a1");
    memory.scrollTop = 420;
    memory.selected = "summary";
    expect(cache.readingFor("a1")).toBe(memory);
    for (let i = 0; i < 40; i += 1) cache.readingFor(`b${i}`);
    expect(cache.readingFor("a1").scrollTop).toBe(0);
  });
});
