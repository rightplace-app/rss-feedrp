// @vitest-environment jsdom
// Preferred language moved from each page's applet-state snapshot to one Applet-wide shared
// setting (RSS 0.7.4). A person who chose a language in 0.6.x to 0.7.3 must keep it.
import { createElement, act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { useRssAppletState } from "../../page/state/use-rss-applet-state.js";
import { usePreferredLanguage } from "../../page/state/use-preferred-language.js";
import { preferredLanguageAtom } from "../../page/state/atoms.js";

const SHARED = "shared-setting:preferredLanguage";

/** One Core: applet-state rows keyed as Core keys them (scope key), and one event bus. */
function core(rows = new Map<string, string>()) {
  const bus = new Map<string, Set<(payload: unknown) => void>>();
  const sets: string[] = [];
  const ctx = (resourceId: string) => ({
    resourceId,
    sdk: {
      appletState: {
        get: vi.fn(async (a: { scopeKey: string }) => rows.get(a.scopeKey) ?? null),
        set: vi.fn(async (a: { scopeKey: string; valueJson: string }) => {
          rows.set(a.scopeKey, a.valueJson);
          sets.push(a.scopeKey);
        }),
      },
      events: {
        emit: vi.fn(async (name: string, payload: unknown) => { bus.get(name)?.forEach((cb) => cb(payload)); }),
        listen: vi.fn(async (name: string, cb: (payload: unknown) => void) => {
          if (!bus.has(name)) bus.set(name, new Set());
          bus.get(name)!.add(cb);
          return () => { bus.get(name)!.delete(cb); };
        }),
      },
    },
  }) as unknown as AppletCtx;
  return { rows, sets, ctx };
}

const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));
const roots: Array<() => void> = [];
afterEach(() => { while (roots.length) roots.pop()!(); });

/** Mount a page as App does: the hook runs inside the state Provider. */
async function mount(ctx: AppletCtx, onRender?: (language: string | null) => void) {
  let save: (language: string | null) => void = () => {};
  function Inner({ state }: { state: ReturnType<typeof useRssAppletState> }) {
    save = usePreferredLanguage(ctx, state);
    onRender?.(state.useAtomValue(preferredLanguageAtom));
    return null;
  }
  function Page() {
    const state = useRssAppletState(ctx, `rss:${ctx.resourceId}`);
    return createElement(state.Provider, null, createElement(Inner, { state }));
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => { root.render(createElement(Page)); });
  await settle();
  roots.push(() => act(() => root.unmount()));
  return { save: (language: string | null) => save(language) };
}

/** An RSS 0.7.3 snapshot row holding `language`, written by the real state code. */
async function oldSnapshot(language: string | null): Promise<Map<string, string>> {
  const old = core();
  const { save } = await mount(old.ctx("r1"));
  await act(async () => { save(language); });
  // The snapshot is saved on its debounce or when the page goes away.
  roots.pop()!();
  await settle();
  const row = old.rows.get("rss:r1");
  const rows = new Map<string, string>();
  // The old version had no shared row; keep only its snapshot.
  if (row) rows.set("rss:r1", row);
  return rows;
}

describe("usePreferredLanguage", () => {
  it("carries a 0.7.3 snapshot language into the shared row once", async () => {
    const rows = await oldSnapshot("ko");
    expect(rows.get("rss:r1")).toContain('"ko"');
    const page = core(rows);
    const seen: Array<string | null> = [];
    await mount(page.ctx("r1"), (language) => seen.push(language));
    expect(page.rows.get(SHARED)).toBe('"ko"');
    expect(page.sets.filter((key) => key === SHARED)).toHaveLength(1);
    expect(seen.at(-1)).toBe("ko");
  });

  it("writes nothing when the snapshot holds no language", async () => {
    const rows = await oldSnapshot(null);
    const page = core(rows);
    await mount(page.ctx("r1"));
    expect(page.rows.has(SHARED)).toBe(false);
  });

  it("keeps a saved Original over an old snapshot language", async () => {
    const rows = await oldSnapshot("ko");
    rows.set(SHARED, "null");
    const page = core(rows);
    const seen: Array<string | null> = [];
    await mount(page.ctx("r1"), (language) => seen.push(language));
    expect(page.rows.get(SHARED)).toBe("null");
    expect(seen.at(-1)).toBe(null);
  });

  it("a Resource without a language does not overwrite one carried from another", async () => {
    const rows = await oldSnapshot("ko");
    const page = core(rows);
    await mount(page.ctx("r1"));
    await mount(page.ctx("r2"), undefined);
    expect(page.rows.get(SHARED)).toBe('"ko"');
  });

  it("a change on one page reaches another without a reload", async () => {
    const page = core();
    const seen: Array<string | null> = [];
    const settings = await mount(page.ctx("r1"));
    await mount(page.ctx("r1"), (language) => seen.push(language));
    await act(async () => { settings.save("ja"); });
    await settle();
    expect(seen.at(-1)).toBe("ja");
  });
});
