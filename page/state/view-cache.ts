// What the page keeps between mounts of the same feed Resource (the host's applet data cache).
// A tab switch unmounts the page; without this the lists reload from empty and a narrow reader
// falls back from the article to the list.

import { useCallback } from "react";
import { useAppletQuery, type AppletCtx } from "@rightplace/applet-sdk/v2";

const MAX_ENTRIES = 40;

/** How one article was being read when the page was last left: where it was scrolled and which view it showed. */
export interface ReadingMemory {
  scrollTop: number;
  selected: "summary" | "stats" | null;
  bodyLanguage?: string;
  summaryLanguage: string | null;
}

/** The reading memory of the last article read, kept in the Resource's applet state, so it
 *  survives a page that is fully unloaded on a tab switch (the iframe tier has no data cache). */
export interface ReadingPosition extends ReadingMemory {
  articleId: string;
}

export class RssViewCache {
  private readonly entries = new Map<string, unknown>();
  private readonly reading = new Map<string, ReadingMemory>();
  /** The narrow layout was showing the article (not the list) when the page was last left. */
  narrowReadingOpen = false;
  /** The page was in the narrow layout, so the first frame of the next mount already is. */
  narrow: boolean | undefined;

  get<T>(key: string): T | undefined {
    return this.entries.get(key) as T | undefined;
  }

  set(key: string, value: unknown): void {
    this.entries.delete(key);
    this.entries.set(key, value);
    if (this.entries.size > MAX_ENTRIES) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
  }

  /** The reading memory of one article, created on first use; the oldest is dropped past the limit. */
  readingFor(articleId: string): ReadingMemory {
    let memory = this.reading.get(articleId);
    if (memory) {
      this.reading.delete(articleId);
    } else {
      memory = { scrollTop: 0, selected: null, summaryLanguage: null };
    }
    this.reading.set(articleId, memory);
    if (this.reading.size > MAX_ENTRIES) {
      const oldest = this.reading.keys().next().value;
      if (oldest !== undefined) this.reading.delete(oldest);
    }
    return memory;
  }

  dispose(): void {
    this.entries.clear();
    this.reading.clear();
  }
}

/**
 * `useAppletQuery` that shows the last result for `key` from an earlier mount while the new read
 * runs, instead of an empty page. The read still happens on every mount, so a change made
 * meanwhile replaces the kept result.
 */
export function useCachedAppletQuery<T>(
  ctx: AppletCtx,
  cache: RssViewCache | undefined,
  key: string,
  load: () => Promise<T>,
  options?: { enabled?: boolean },
) {
  const remember = useCallback(async () => {
    const data = await load();
    cache?.set(key, data);
    return data;
  }, [load, cache, key]);
  const query = useAppletQuery(ctx, remember, options);
  const kept = query.data === undefined ? cache?.get<T>(key) : undefined;
  const data = query.data ?? kept;
  return { ...query, data, isLoading: query.isLoading && data === undefined };
}
