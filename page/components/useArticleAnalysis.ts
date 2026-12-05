import { useEffect, useRef, useState } from "react";
import { ALGORITHM_VERSION, analyzeAsync, type Analysis } from "@rightplace/text-insights";
import { projectReaderText } from "@rightplace/ui";

export interface AnalysisBody {
  html: string;
  title: string;
  language: string;
}

interface Derived {
  analysis: Analysis;
  imageCount: number;
}

type State = { body: AnalysisBody; scope: string; data?: Derived; error?: boolean };

async function revisionKey(serialized: string): Promise<string> {
  if (!globalThis.crypto?.subtle) return serialized;
  try {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(serialized));
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  } catch {
    return serialized;
  }
}

/** Bounded, disposable cache for bodies examined in the current article. */
export function useArticleAnalysis(scope: string, body: AnalysisBody | undefined, enabled: boolean) {
  const [state, setState] = useState<State>();
  const cache = useRef(new Map<string, Derived>());
  useEffect(() => {
    if (!enabled || !body) return;
    const abort = new AbortController();
    void (async () => {
      try {
        await new Promise<void>(resolve => setTimeout(resolve, 0));
        if (abort.signal.aborted) return;
        const { blocks, imageCount } = projectReaderText(document, body.html);
        const serialized = JSON.stringify([scope, ALGORITHM_VERSION, body.language, body.title, blocks, imageCount]);
        const key = await revisionKey(serialized);
        if (abort.signal.aborted) return;
        let data = cache.current.get(key);
        if (!data) {
          const analysis = await analyzeAsync({ revision: key, language: body.language, title: body.title, blocks }, { maxSentences: 0, maxKeywords: 0 }, {
            signal: abort.signal,
            yieldControl: () => new Promise(resolve => setTimeout(resolve, 0)),
          });
          data = { analysis, imageCount };
          if (abort.signal.aborted) return;
          if (cache.current.size >= 8) {
            const oldest = cache.current.keys().next();
            if (!oldest.done) cache.current.delete(oldest.value);
          }
          cache.current.set(key, data);
        }
        if (!abort.signal.aborted) setState({ body, scope, data });
      } catch {
        if (!abort.signal.aborted) setState({ body, scope, error: true });
      }
    })();
    return () => abort.abort();
  }, [scope, body, enabled]);
  const current = state?.body === body && state?.scope === scope ? state : undefined;
  return { data: current?.data, error: current?.error, loading: enabled && Boolean(body) && !current };
}
