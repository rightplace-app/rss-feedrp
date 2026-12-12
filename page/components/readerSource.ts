import { useEffect, useState } from "react";
import { Readability } from "../vendor/@mozilla/readability/index.js";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";

export interface ReaderArticle {
  html: string;
  title: string;
  language?: string;
}

export interface ReaderSource {
  article?: ReaderArticle;
  error?: string;
  retry: () => void;
}

/** Where a Reader extraction is kept, so an article opened again draws without the publisher's page. */
export interface ReaderStore {
  /** The kept extraction of this article, or null. */
  load(): Promise<ReaderArticle | null>;
  save(article: ReaderArticle): void;
}

interface LoadState {
  url: string;
  attempt: number;
  article?: ReaderArticle;
  error?: string;
}

export function useReaderSource(
  http: AppletCtx["sdk"]["http"],
  url: string | undefined,
  enabled: boolean,
  store?: ReaderStore,
): ReaderSource {
  const [state, setState] = useState<LoadState>();
  const [attempt, setAttempt] = useState(0);
  const current = state?.url === url && state?.attempt === attempt ? state : undefined;
  const loaded = Boolean(current);
  useEffect(() => {
    if (!enabled || !url || loaded) return;
    let active = true;
    const finish = (result: Pick<LoadState, "article" | "error">) => {
      if (active) setState({ url, attempt, ...result });
    };
    if (!http) {
      finish({ error: "This view cannot load the publisher’s page." });
      return;
    }
    void (async () => {
      // A kept extraction draws at once; "Try again" (attempt > 0) reads the publisher's page.
      if (store && attempt === 0) {
        const kept = await store.load().catch(() => null);
        if (!active) return;
        if (kept) {
          finish({ article: kept });
          return;
        }
      }
      try {
        const response = await http.request(url, { responseType: "text" }) as { ok?: boolean; status?: number; body?: unknown } | undefined;
        if (!active) return;
        if (!response?.ok || typeof response.body !== "string" || !response.body.trim()) {
          finish({ error: response?.status === 401 || response?.status === 403 || response?.status === 429
            ? "The publisher limited access to this page. Try opening the original article."
            : "The publisher’s page is unavailable. Try again or open the original article." });
          return;
        }
        const doc = new DOMParser().parseFromString(response.body, "text/html");
        const language = doc.documentElement.lang || undefined;
        const base = doc.createElement("base");
        base.href = url;
        doc.head.prepend(base);
        const hero = doc.querySelector('meta[property="og:image"], meta[name="twitter:image"], meta[itemprop="image"]')
          ?.getAttribute("content");
        const article = new Readability(doc).parse();
        if (!article?.content) {
          finish({ error: "We could not find readable article text on the publisher’s page." });
          return;
        }
        const meta = [article.byline, article.siteName].filter(Boolean).join(" · ");
        const title = article.title || "";
        const heroHtml = hero && !article.content.includes(hero) ? `<img src="${htmlEscape(hero)}" alt="" />` : "";
        const metaHtml = meta ? `<address style="font-style: normal">${htmlEscape(meta)}</address>` : "";
        const extracted = { html: `<h1>${htmlEscape(title)}</h1>${metaHtml}${heroHtml}${article.content}`, title, language };
        finish({ article: extracted });
        if (active) store?.save(extracted);
      } catch {
        finish({ error: "RightPlace could not reach the publisher’s page. Try again or open the original article." });
      }
    })();
    return () => { active = false; };
    // `store` is rebuilt per article with `url`; its identity does not restart a load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [http, url, enabled, attempt, loaded]);
  return { article: current?.article, error: current?.error, retry: () => setAttempt(value => value + 1) };
}

export function htmlEscape(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}
