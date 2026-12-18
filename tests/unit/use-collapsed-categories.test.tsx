// @vitest-environment jsdom
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { useCollapsedCategories } from "../../page/lib/use-collapsed-categories.js";

const bridge = { get: async () => null };
const CAP = 200;

async function rendersWith(stateBridge: typeof bridge | null) {
  let renders = 0;
  function Page() {
    renders += 1;
    // Stop a runaway loop so the test fails instead of hanging.
    if (renders > CAP) throw new Error("render loop");
    // As ArticlesPage: a failed listCategories leaves `data` undefined, so the default is a new [] each render.
    const { data: categories = [] } = { data: undefined as { id: string }[] | undefined };
    useCollapsedCategories(stateBridge, categories, "r1");
    return null;
  }
  const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
  const root = createRoot(document.createElement("div"), { onUncaughtError: () => {} });
  root.render(createElement(Page));
  await new Promise((resolve) => setTimeout(resolve, 300));
  root.unmount();
  quiet.mockRestore();
  return renders;
}

describe("useCollapsedCategories", () => {
  it("settles when the category list is a new empty array each render (methods refused)", async () => {
    expect(await rendersWith(bridge)).toBeLessThan(10);
  });
  it("settles without a state bridge", async () => {
    expect(await rendersWith(null)).toBeLessThan(10);
  });
});
