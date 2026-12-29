// Refreshing feeds from the page: one `fetchFeed` call per feed, a few at a time. One call for
// every feed (`fetchAll`) runs them one after another inside a single time limit, so a long
// subscription list ended in a timeout.
import { useCallback, useMemo, useRef, useState } from "react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { formatError } from "./format-error.js";

/** Feeds loading at the same time. The host serves 8 calls per Applet at once; the rest stay free
 *  for reading while a refresh runs. */
export const REFRESH_CONCURRENCY = 3;

export interface FeedRefreshResult {
  id: string;
  /** Why the feed could not be loaded; null when it was. */
  error: string | null;
}

export interface FeedRefreshQueue {
  /** Loads these feeds and resolves when all have ended; one that fails does not stop the others.
   *  A feed already waiting or loading is not loaded twice. `first` puts them ahead of the feeds
   *  still waiting. */
  refresh(ids: string[], options?: { first?: boolean }): Promise<FeedRefreshResult[]>;
}

interface Job {
  id: string;
  done: Promise<FeedRefreshResult>;
  finish(result: FeedRefreshResult): void;
}

export function createFeedRefreshQueue(
  fetchFeed: (id: string) => Promise<{ failed?: string }>,
  onLoading: (ids: ReadonlySet<string>) => void,
): FeedRefreshQueue {
  const jobs = new Map<string, Job>();
  const loading = new Set<string>();
  let waiting: Job[] = [];

  const run = async (job: Job) => {
    let error: string | null = null;
    try {
      error = (await fetchFeed(job.id)).failed ?? null;
    } catch (err) {
      console.error("[rss] refresh feed failed:", job.id, err);
      error = formatError(err);
    }
    loading.delete(job.id);
    jobs.delete(job.id);
    job.finish({ id: job.id, error });
    pump();
  };

  const pump = () => {
    while (loading.size < REFRESH_CONCURRENCY && waiting.length > 0) {
      const job = waiting.shift()!;
      loading.add(job.id);
      void run(job);
    }
    onLoading(new Set(loading));
  };

  return {
    refresh(ids, options) {
      const added: Job[] = [];
      const asked = ids.map((id) => {
        let job = jobs.get(id);
        if (!job) {
          let finish!: Job["finish"];
          const done = new Promise<FeedRefreshResult>((resolve) => { finish = resolve; });
          job = { id, done, finish };
          jobs.set(id, job);
          added.push(job);
        }
        return job;
      });
      if (options?.first) {
        const ahead = asked.filter((job) => !loading.has(job.id));
        waiting = [...ahead, ...waiting.filter((job) => !ahead.includes(job))];
      } else {
        waiting.push(...added);
      }
      pump();
      return Promise.all(asked.map((job) => job.done));
    },
  };
}

/** The page's refresh queue, and the feeds it is loading right now. */
export function useFeedRefresh(ctx: AppletCtx): FeedRefreshQueue & { loadingFeedIds: ReadonlySet<string> } {
  const [loadingFeedIds, setLoadingFeedIds] = useState<ReadonlySet<string>>(() => new Set());
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;
  const [queue] = useState(() => createFeedRefreshQueue(
    (id) => ctxRef.current.methods.fetchFeed({ feed_id: id }) as Promise<{ failed?: string }>,
    setLoadingFeedIds,
  ));
  const refresh = useCallback<FeedRefreshQueue["refresh"]>((ids, options) => queue.refresh(ids, options), [queue]);
  return useMemo(() => ({ refresh, loadingFeedIds }), [refresh, loadingFeedIds]);
}
