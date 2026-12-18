// An article has saved insights for two sources: the publisher page's Reader extraction and the
// feed's RSS text. The reading pane shows Reader first, but a translation saved for either source
// is offered: a translation saved for the RSS text must not disappear because the page is shown
// from Reader (2026-12-18).

export type InsightSource = "rss" | "reader";

/** Rows of the shown source first, then the other source's rows for languages it lacks. */
export function mergeByLanguage<T extends { language: string }>(own: readonly T[], other: readonly T[]): T[] {
  return [...own, ...other.filter((row) => !own.some((mine) => mine.language === row.language))];
}

/** The source whose translation in `language` to show: the shown one when it has it, else the other. */
export function translationSourceFor(
  language: string,
  shown: InsightSource,
  own: ReadonlyArray<{ language: string }>,
  other: ReadonlyArray<{ language: string }>,
): InsightSource {
  if (own.some((row) => row.language === language)) return shown;
  if (other.some((row) => row.language === language)) return shown === "rss" ? "reader" : "rss";
  return shown;
}
