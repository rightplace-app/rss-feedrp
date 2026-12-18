import { useCallback, useMemo, useState } from "react";
import { ChartColumn, CircleAlert, FileText, Languages, ListCollapse } from "lucide-react";
import {
  Button, SegmentedToggle, Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@rightplace/ui";
import { useAppletQuery, type AppletCtx } from "@rightplace/applet-sdk/v2";
import type { Statistics } from "@rightplace/text-insights";
import { htmlEscape, useReaderSource, type ReaderSource, type ReaderStore } from "./readerSource.js";
import { useArticleAnalysis, type AnalysisBody } from "./useArticleAnalysis.js";
import { ArticleContent } from "./ArticleContent.js";
import { mergeByLanguage, translationSourceFor } from "../lib/insight-sources.js";

const NO_ROWS: never[] = [];
import type { ReadingMemory } from "../state/reading-position.js";

export type ArticleViewMode = "article" | "reader";
type ReadingView = "article" | "summary" | "stats";
type Source = "rss" | "reader";
type Language = { language: string };

interface Stats {
  original_language: string | null;
  word_count: number | null;
  reading_time_seconds: number | null;
  paragraph_count: number | null;
  image_count: number | null;
}

interface Insights {
  article_id: string;
  source: Source;
  content_hash: string;
  summaries: Array<Language & { summary: string }>;
  translations: Language[];
  stats: Stats | null;
  translation: (Language & { title: string | null; content_html: string }) | null;
}

interface Props {
  ctx: AppletCtx;
  articleId: string;

  url?: string;
  onScrollReset: () => void;
  /** Where this article's view choices are kept between mounts; absent without the host's data cache. */
  memory?: ReadingMemory;
  /** Called after a view choice changes, so it can be persisted. */
  onMemoryChange?: () => void;
  rawHtml: string;
  title: string;
}

const ORIGINAL = "original";

function languageName(language: string) {
  try {
    return new Intl.DisplayNames([language], { type: "language" }).of(language) ?? language;
  } catch {
    return language;
  }
}

export function ArticleInsightsView({
  ctx, articleId, url, onScrollReset, rawHtml, title, memory, onMemoryChange,
}: Props) {
  // Kept in `memory` too, so a tab switch comes back to the same view of the article.
  const [selected, setSelectedState] = useState<"summary" | "stats" | null>(memory?.selected ?? null);
  const [bodyLanguage, setBodyLanguageState] = useState(memory?.bodyLanguage ?? ORIGINAL);
  const [summaryLanguage, setSummaryLanguageState] = useState<string | null>(memory?.summaryLanguage ?? null);
  const setSelected = (value: "summary" | "stats" | null) => {
    if (memory) memory.selected = value;
    setSelectedState(value);
    onMemoryChange?.();
  };
  const setBodyLanguage = (value: string) => {
    if (memory) memory.bodyLanguage = value;
    setBodyLanguageState(value);
    onMemoryChange?.();
  };
  const setSummaryLanguage = (value: string | null) => {
    if (memory) memory.summaryLanguage = value;
    setSummaryLanguageState(value);
    onMemoryChange?.();
  };
  // Reader first: the publisher page's extraction; the feed's own text is the fallback while it
  // loads, when it fails, and for an article with no address.
  const readerStore = useMemo<ReaderStore | undefined>(() => {
    if (!ctx.resourceId) return undefined;
    let contentHash: string | undefined;
    return {
      load: async () => {
        const kept = await ctx.methods["@rightplace/rss-feed.getReaderContent"]({ article_id: articleId }) as {
          content_hash: string;
          content: { title: string | null; language: string | null; content_html: string } | null;
        };
        contentHash = kept.content_hash;
        return kept.content
          ? { html: kept.content.content_html, title: kept.content.title ?? "", language: kept.content.language ?? undefined }
          : null;
      },
      save: (article) => {
        if (!contentHash) return;
        void ctx.methods["@rightplace/rss-feed.setReaderContent"]({
          article_id: articleId,
          content_hash: contentHash,
          content_html: article.html,
          ...(article.title ? { title: article.title.slice(0, 2048) } : {}),
          ...(article.language && /^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$/.test(article.language) ? { language: article.language } : {}),
        }).catch(() => { /* Not kept: the next open reads the publisher's page again. */ });
      },
    };
  }, [ctx, articleId]);
  const reader = useReaderSource(ctx.sdk.http, url, Boolean(url), readerStore);
  const readerFailed = Boolean(url) && Boolean(reader.error);
  const source: Source = url && !reader.error ? "reader" : "rss";
  const read = useCallback(() => ctx.methods["@rightplace/rss-feed.getArticleInsights"]({
    article_id: articleId, source,
  }) as Promise<Insights>, [ctx, articleId, source]);
  const insightQuery = useAppletQuery(ctx, read, { enabled: Boolean(ctx.resourceId) });
  const candidate = insightQuery.data;
  const insights = candidate?.source === source && candidate.article_id === articleId ? candidate : undefined;
  // A summary belongs to one source (RSS or Reader), but the Summary tab must not go blank
  // because the other tab was last used: it also reads the other source and uses its summaries
  // for languages the current source has none in.
  const otherSource: Source = source === "rss" ? "reader" : "rss";
  const readOther = useCallback(() => ctx.methods["@rightplace/rss-feed.getArticleInsights"]({
    article_id: articleId, source: otherSource,
  }) as Promise<Insights>, [ctx, articleId, otherSource]);
  const otherQuery = useAppletQuery(ctx, readOther, { enabled: Boolean(ctx.resourceId) });
  const otherCandidate = otherQuery.data;
  const other = otherCandidate?.source === otherSource && otherCandidate.article_id === articleId
    ? otherCandidate : undefined;
  const summaries = mergeByLanguage(insights?.summaries ?? NO_ROWS, other?.summaries ?? NO_ROWS);
  // Translations of both sources are offered: one saved for the RSS text must not disappear
  // because the page is shown from Reader.
  const ownTranslations = insights?.translations ?? NO_ROWS;
  const otherTranslations = other?.translations ?? NO_ROWS;
  const translations = mergeByLanguage(ownTranslations, otherTranslations);
  const stats = insights?.stats;
  const originalLanguage = stats?.original_language || (source === "reader" ? reader.article?.language : undefined);
  const view: ReadingView = selected ?? "article";
  // Until this article's saved details have arrived the languages it has are not known, so the
  // chosen language is kept as it is; falling back to Original then would flash Original
  // before the choice comes back.
  const known = (Boolean(insights) || Boolean(insightQuery.error))
    && (Boolean(other) || Boolean(otherQuery.error));
  const currentBodyLanguage = !known || translations.some(row => row.language === bodyLanguage) ? bodyLanguage : ORIGINAL;
  const chooseSummary = selected === "summary";
  const summaryOptions = Array.from(new Set([
    ORIGINAL,
    ...(!known && summaryLanguage ? [summaryLanguage] : []),
    ...translations.map(row => row.language),
    ...summaries.map(row => row.language).filter(language => language !== originalLanguage),
  ])).sort((a, b) => a === ORIGINAL ? -1 : b === ORIGINAL ? 1 : a < b ? -1 : a === b ? 0 : 1);
  const originalAvailable = Boolean((reader.article?.html || rawHtml)
    || summaries.some(row => row.language === originalLanguage));
  const defaultSummaryLanguage = currentBodyLanguage !== ORIGINAL ? currentBodyLanguage
    : originalAvailable ? ORIGINAL : summaryOptions[1] ?? ORIGINAL;
  const currentSummaryLanguage = summaryLanguage && summaryOptions.includes(summaryLanguage)
    ? summaryLanguage : defaultSummaryLanguage;
  const activeLanguage = chooseSummary ? currentSummaryLanguage : currentBodyLanguage;
  const needsTranslation = !chooseSummary && currentBodyLanguage !== ORIGINAL;
  const translationSource = translationSourceFor(activeLanguage, source, ownTranslations, otherTranslations);
  const translationHash = translationSource === source ? insights?.content_hash : other?.content_hash;
  const readTranslation = useCallback(() => ctx.methods["@rightplace/rss-feed.getArticleInsights"]({
    article_id: articleId, source: translationSource, language: activeLanguage,
  }) as Promise<Insights>, [ctx, articleId, translationSource, activeLanguage]);
  const translationQuery = useAppletQuery(ctx, readTranslation, { enabled: Boolean(ctx.resourceId) && needsTranslation });
  const translated = translationQuery.data;
  const translation = needsTranslation && translated?.article_id === articleId && translated.source === translationSource
    && translated.content_hash === translationHash
    && translated.translation?.language === activeLanguage ? translated.translation : null;
  const translationPending = needsTranslation && !translation && !translationQuery.error
    && (translationQuery.isLoading || translated?.article_id !== articleId || translated.source !== translationSource
      || translated.translation?.language !== activeLanguage);
  const translatedTitle = translation?.title || "";
  const translatedHtml = translation?.content_html;
  const readerHtml = reader.article?.html;
  const readerTitle = reader.article?.title;
  const body = useMemo<AnalysisBody | undefined>(() => {
    if (activeLanguage !== ORIGINAL) {
      if (!translatedHtml) return undefined;
      // A Reader extraction starts with its own <h1> title, and a translation keeps it: add the
      // translated title as a heading only when the body has none, or it shows twice.
      const startsWithHeading = /^\s*(<(address|header|div)\b[^>]*>\s*)*<h1\b/i.test(translatedHtml);
      const heading = translatedTitle && !startsWithHeading ? `<h1>${htmlEscape(translatedTitle)}</h1>` : "";
      return { html: heading + translatedHtml, title: translatedTitle, language: activeLanguage };
    }
    // The Reader extraction when it is ready; until then, and when it fails, the feed's text.
    const html = readerHtml || rawHtml;
    return html ? { html, title: readerHtml ? readerTitle ?? title : title, language: originalLanguage || "und" } : undefined;
  }, [activeLanguage, translatedTitle, translatedHtml, rawHtml, readerHtml, title, readerTitle, originalLanguage]);

  const savedSummary = summaries.find(row => row.language === (activeLanguage === ORIGINAL ? originalLanguage : activeLanguage));
  const statsScope = [ctx.resourceId, articleId, source, currentBodyLanguage].join(":");
  const analysisState = useArticleAnalysis(statsScope, body, selected === "stats");
  const automatic = analysisState.data;
  const activeStats = currentBodyLanguage === ORIGINAL ? stats : null;

  const selectView = (next: ReadingView) => {
    if (next === "summary" || next === "stats") {
      if (next === "summary" && currentBodyLanguage !== ORIGINAL) setSummaryLanguage(currentBodyLanguage);
      setSelected(next);
    } else {
      setSelected(null);
    }
    onScrollReset();
  };
  const options = chooseSummary ? summaryOptions : Array.from(new Set([
    ORIGINAL,
    ...(!known && bodyLanguage !== ORIGINAL ? [bodyLanguage] : []),
    ...translations.map(row => row.language),
  ]));

  return (
    <>
      <div className="comp-rss-reading__view-tools">
        <SegmentedToggle<ReadingView>
          aria-label="Article view"
          value={view}
          onChange={selectView}
          options={[
            { value: "article", label: <ViewLabel icon={FileText}>Article</ViewLabel>, title: "Article" },
            { value: "summary", label: <ViewLabel icon={ListCollapse}>Summary</ViewLabel> },
            { value: "stats", label: <ViewLabel icon={ChartColumn}>Stats</ViewLabel> },
          ]}
        />
      </div>
      {insightQuery.error && <p className="comp-rss-reading__insights-status" role="status">Saved article details could not be loaded.</p>}
      {selected !== "stats" && (
        <div className="comp-rss-reading__language">
          <Languages size={15} aria-hidden="true" />
          <Select
            value={chooseSummary ? currentSummaryLanguage : currentBodyLanguage}
            onValueChange={value => {
              // One language choice for the article: it stays when the view tab changes.
              setSummaryLanguage(value);
              setBodyLanguage(value);
            }}
          >
            <SelectTrigger aria-label={chooseSummary ? "Summary language" : "Article language"}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {options.map(language => (
                <SelectItem value={language} key={language}>{language === ORIGINAL ? "Original" : languageName(language)}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
      {selected === "stats" && analysisState.error && (
        <p className="comp-rss-reading__insights-status" role="status">Local analysis could not be completed.</p>
      )}
      {selected === "stats" && automatic?.analysis.coverage === "partial" && (
        <p className="comp-rss-reading__insights-status">Analyzed {automatic.analysis.analyzedBlocks} of {automatic.analysis.totalBlocks} text blocks.</p>
      )}
      {selected === "summary" ? (
        savedSummary ? (
          <p className="comp-rss-article comp-rss-reading__summary" lang={savedSummary.language} dir="auto">
            {savedSummary.summary}
          </p>
        ) : insightQuery.isLoading || otherQuery.isLoading ? null : (
          <p className="comp-rss-reading__insights-status" role="status">No summary has been saved in this language yet.</p>
        )
      ) : selected === "stats" ? (
        <>
          {automatic && (automatic.analysis.statistics.sentences > 0 || automatic.imageCount > 0) && (
            <LocalStats stats={automatic.analysis.statistics} images={automatic.imageCount} language={body?.language} />
          )}
          {activeStats && (
            <>
              <p className="comp-rss-reading__metrics-label">Saved original statistics</p>
              <ArticleStats stats={activeStats} />
            </>
          )}
        </>
      ) : body ? (
        <>
          {readerFailed && !readerHtml && <FeedTextNotice ctx={ctx} url={url} reader={reader} />}
          <div lang={body.language === "und" ? undefined : body.language} dir="auto">
            <ArticleContent ctx={ctx} resourceId={articleId} html={body.html} baseUrl={url} />
          </div>
        </>
      ) : needsTranslation ? (
        <p className="comp-rss-reading__insights-status" role="status">
          {translationPending ? "Loading translation…" : "Translation could not be loaded. Select Original to return to the article."}
        </p>
      ) : readerFailed ? (
        <ReaderStatus ctx={ctx} url={url} reader={reader} />
      ) : null}
    </>
  );
}

function LocalStats({ stats, images, language }: { stats: Statistics; images: number; language?: string }) {
  const format = new Intl.NumberFormat();
  return (
    <>
      <p className="comp-rss-reading__metrics-label">
        {language && language !== "und" ? `Computed from ${languageName(language)} text` : "Computed from displayed text"}
      </p>
      <dl className="comp-rss-reading__stats">
        {stats.words !== undefined && <div><dt>Words</dt><dd>{format.format(stats.words)}</dd></div>}
        <div><dt>Sentences</dt><dd>{format.format(stats.sentences)}</dd></div>
        <div><dt>Paragraphs</dt><dd>{format.format(stats.paragraphs)}</dd></div>
        <div><dt>Images</dt><dd>{format.format(images)}</dd></div>
        {stats.readingTimeSeconds !== undefined && (
          <div><dt>Estimated reading time</dt><dd>{stats.readingTimeSeconds < 60 ? "< 1 min" : `${format.format(Math.ceil(stats.readingTimeSeconds / 60))} min`}</dd></div>
        )}
      </dl>
    </>
  );
}


function ViewLabel({ icon: Icon, children }: { icon: typeof FileText; children: string }) {
  return <span className="comp-rss-reading__view-label"><Icon size={13} aria-hidden="true" />{children}</span>;
}

function ArticleStats({ stats }: { stats: Stats }) {
  const format = new Intl.NumberFormat();
  const time = stats.reading_time_seconds;
  const metrics = [
    ["Words", stats.word_count === null ? null : format.format(stats.word_count)],
    ["Reading time", time === null ? null : time === 0 ? "0 min" : time < 60 ? "< 1 min" : `${format.format(Math.ceil(time / 60))} min`],
    ["Paragraphs", stats.paragraph_count === null ? null : format.format(stats.paragraph_count)],
    ["Images", stats.image_count === null ? null : format.format(stats.image_count)],
    ["Original language", stats.original_language ? languageName(stats.original_language) : null],
  ];
  return (
    <dl className="comp-rss-reading__stats">
      {metrics.map(([label, value]) => value === null ? null : (
        <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
      ))}
    </dl>
  );
}

/** Shown above the feed's text when the publisher page could not be read. */
function FeedTextNotice({ ctx, url, reader: { retry } }: { ctx: AppletCtx; url?: string; reader: ReaderSource }) {
  return (
    <div className="comp-rss-reading__fallback flex flex-wrap items-center gap-2 opacity-70" role="status">
      <span className="comp-rss-reading__fallback-text">Showing the feed's text: the page could not be read.</span>
      {url && ctx.sdk.http && (
        <Button className="comp-rss-reading__retry" variant="ghost" size="sm" onClick={retry}>Try again</Button>
      )}
      {url && (
        <Button className="comp-rss-reading__open-original" variant="ghost" size="sm" onClick={() => { void ctx.sdk.openExternal?.(url); }}>
          Open original
        </Button>
      )}
    </div>
  );
}

function ReaderStatus({ ctx, url, reader: { error, retry } }: {
  ctx: AppletCtx; url?: string; reader: ReaderSource;
}) {
  if (error) {
    return (
      <div className="comp-rss-reading__error rounded-md border border-border p-4">
        <div className="comp-rss-reading__error-message flex gap-2" role="alert">
          <CircleAlert size={18} aria-hidden="true" className="comp-rss-reading__error-icon mt-0.5 shrink-0 text-destructive" />
          <div className="comp-rss-reading__error-copy">
            <p className="comp-rss-reading__error-title font-semibold">Couldn’t open Reader mode</p>
            <p className="comp-rss-reading__error-detail mt-1 opacity-70">{error}</p>
          </div>
        </div>
        <div className="comp-rss-reading__error-actions mt-3 flex flex-wrap gap-2">
          {url && ctx.sdk.http && (
            <Button className="comp-rss-reading__retry" variant="outline" onClick={retry}>Try again</Button>
          )}
          {url && (
            <Button className="comp-rss-reading__open-original" variant="ghost" onClick={() => {
              void ctx.sdk.openExternal?.(url);
            }}>Open original</Button>
          )}
        </div>
      </div>
    );
  }
  // No message while the Reader extraction runs: it reruns on every mount (a tab switch
  // reloads the page), and a flashing "Extracting article…" read as a page reload (owner, 2026-12-12).
  return null;
}
