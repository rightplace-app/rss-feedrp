// How an article was being read: kept in the Resource's applet state (the last article only),
// so a view that was retired or reloaded comes back to the same place and view.

export interface ReadingMemory {
  scrollTop: number;
  selected: "summary" | "stats" | null;
  bodyLanguage?: string;
  summaryLanguage: string | null;
}

export interface ReadingPosition extends ReadingMemory {
  articleId: string;
}
