import { useEffect, useState } from "react";
import { collapsedKey } from "./rss-host-sidebar.js";

interface StateBridge {
  get(key: string): Promise<string | null | undefined>;
}

function same(a: Record<string, boolean>, b: Record<string, boolean>) {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}

/** Per-category `collapsed` state of the host sidebar, read through the applet state bridge.
 *  An unchanged result keeps the same state object: a new `{}` on every run re-rendered the page,
 *  and with a category list that is new on each render (a refused listCategories) the effect ran
 *  again, without end (Linux freeze, 2026-12-18). */
export function useCollapsedCategories(
  stateBridge: StateBridge | null | undefined,
  categories: ReadonlyArray<{ id: string }>,
  resourceKey: string,
) {
  const [collapsedCategories, setCollapsedCategories] = useState<Record<string, boolean>>({});
  useEffect(() => {
    if (!stateBridge) {
      setCollapsedCategories((prev) => (same(prev, {}) ? prev : {}));
      return;
    }
    let cancelled = false;
    void Promise.all(categories.map(async (category) => {
      try {
        const raw = await stateBridge.get(collapsedKey(resourceKey, category.id));
        if (raw == null) return [category.id, false] as const;
        try {
          return [category.id, Boolean(JSON.parse(raw))] as const;
        } catch {
          return [category.id, false] as const;
        }
      } catch {
        return [category.id, false] as const;
      }
    })).then((entries) => {
      if (cancelled) return;
      const next: Record<string, boolean> = Object.fromEntries(entries);
      setCollapsedCategories((prev) => (same(prev, next) ? prev : next));
    });
    return () => { cancelled = true; };
  }, [stateBridge, categories, resourceKey]);
  return [collapsedCategories, setCollapsedCategories] as const;
}
