import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { createFeedRefreshQueue, REFRESH_CONCURRENCY } from "../../page/lib/feed-refresh.js";

/** A fetch per feed that ends only when the test says so. */
function heldFetches() {
  const held = new Map<string, { resolve: (value: { inserted: number; failed?: string }) => void; reject: (error: Error) => void }>();
  const started: string[] = [];
  const fetchFeed = vi.fn((id: string) => {
    started.push(id);
    return new Promise<{ inserted: number; failed?: string }>((resolve, reject) => { held.set(id, { resolve, reject }); });
  });
  return { held, started, fetchFeed };
}
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("createFeedRefreshQueue", () => {
  it("runs three feeds at a time and starts the next one as each ends", async () => {
    const { held, started, fetchFeed } = heldFetches();
    const active: string[][] = [];
    const queue = createFeedRefreshQueue(fetchFeed, (ids) => active.push([...ids]));
    const done = queue.refresh(["a", "b", "c", "d", "e"]);
    expect(REFRESH_CONCURRENCY).toBe(3);
    expect(started).toEqual(["a", "b", "c"]);
    held.get("b")!.resolve({ inserted: 1 });
    await settle();
    expect(started).toEqual(["a", "b", "c", "d"]);
    expect(active.at(-1)).toEqual(["a", "c", "d"]);
    for (const id of ["a", "c", "d"]) held.get(id)!.resolve({ inserted: 0 });
    await settle();
    held.get("e")!.resolve({ inserted: 0 });
    await done;
    expect(active.at(-1)).toEqual([]);
  });

  it("goes on after a feed that fails, and reports each result", async () => {
    const queue = createFeedRefreshQueue(async (id) => {
      if (id === "thrown") throw new Error("timed out");
      return id === "refused" ? { inserted: 0, failed: "HTTP 403" } : { inserted: 2 };
    }, () => {});
    expect(await queue.refresh(["thrown", "refused", "ok"])).toEqual([
      { id: "thrown", error: "timed out" },
      { id: "refused", error: "HTTP 403" },
      { id: "ok", error: null },
    ]);
  });

  it("fetches a feed once when it is asked for again while waiting or loading", async () => {
    const { held, started, fetchFeed } = heldFetches();
    const queue = createFeedRefreshQueue(fetchFeed, () => {});
    const all = queue.refresh(["a", "b", "c", "d"]);
    const again = queue.refresh(["a"]);
    const waiting = queue.refresh(["d"]);
    for (const id of ["a", "b", "c"]) held.get(id)!.resolve({ inserted: 0 });
    await again;
    await settle();
    held.get("d")!.resolve({ inserted: 0 });
    await Promise.all([all, waiting]);
    expect(started).toEqual(["a", "b", "c", "d"]);
  });

  it("puts a single feed ahead of the feeds still waiting", async () => {
    const { held, started, fetchFeed } = heldFetches();
    const queue = createFeedRefreshQueue(fetchFeed, () => {});
    void queue.refresh(["a", "b", "c", "d", "e"]);
    void queue.refresh(["e"], { first: true });
    held.get("a")!.resolve({ inserted: 0 });
    await settle();
    expect(started).toEqual(["a", "b", "c", "e"]);
  });
});

describe("refresh methods in the manifest", () => {
  const manifest = JSON.parse(readFileSync("applet.json", "utf8")) as { methods: { name: string; timeoutMs?: number }[] };
  const timeout = (verb: string) => manifest.methods.find((method) => method.name === `@rightplace/rss-feed.${verb}`)?.timeoutMs;

  it("declares a time limit above the host's 30 seconds", () => {
    // fetchFeed: a 30 s download, then up to 45 s of Reader pages and the last one's own 30 s.
    expect(timeout("fetchFeed")).toBe(120_000);
    expect(timeout("fetchAll")).toBe(600_000);
  });
});
