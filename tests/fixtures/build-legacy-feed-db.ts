// applets/rss-feed/tests/fixtures/build-legacy-feed-db.ts
//
// SP3 Batch 5 (Task 10) — programmatic generator for `legacy-feed.db`,
// the binary fixture the schema-parity regression test opens. Mirrors the
// SP2.1 in-binary Rust schema (apps/rightplace-core/src-tauri/src/
// rss_feed/store.rs::init_schema) so opening a SP2.1-shaped DB through
// the bundle's entity surface returns identical rows.
//
// Run with:
//   pnpm tsx applets/rss-feed/tests/fixtures/build-legacy-feed-db.ts
//
// Output: tests/fixtures/legacy-feed.db (committed to repo as binary).
// Re-running is idempotent — the script removes any existing file first.

import Database from "better-sqlite3";
import { existsSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Match `init_schema` in src-tauri/src/rss_feed/store.rs character-for-character
// (modulo the trailing `is_muted` ALTER which is folded into the CREATE here —
// equivalent end state).
const LEGACY_SCHEMA = `
CREATE TABLE IF NOT EXISTS categories (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    sort_order  INTEGER NOT NULL DEFAULT 0,
    created_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS feeds (
    id                  TEXT PRIMARY KEY,
    title               TEXT NOT NULL,
    url                 TEXT NOT NULL UNIQUE,
    site_url            TEXT,
    description         TEXT,
    favicon_data        TEXT,
    category_id         TEXT REFERENCES categories(id) ON DELETE SET NULL,
    fetch_interval_secs INTEGER NOT NULL DEFAULT 1800,
    last_fetched_at     INTEGER,
    last_error          TEXT,
    article_count       INTEGER NOT NULL DEFAULT 0,
    unread_count        INTEGER NOT NULL DEFAULT 0,
    is_muted            INTEGER NOT NULL DEFAULT 0,
    created_at          INTEGER NOT NULL,
    updated_at          INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS articles (
    id            TEXT PRIMARY KEY,
    feed_id       TEXT NOT NULL REFERENCES feeds(id) ON DELETE CASCADE,
    guid          TEXT,
    title         TEXT,
    link          TEXT,
    author        TEXT,
    description   TEXT,
    content_html  TEXT,
    pub_date      INTEGER,
    is_read       INTEGER NOT NULL DEFAULT 0,
    is_starred    INTEGER NOT NULL DEFAULT 0,
    fetched_at    INTEGER NOT NULL,
    UNIQUE(feed_id, guid)
);

CREATE TABLE IF NOT EXISTS tags (
    id   TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS article_tags (
    article_id TEXT NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
    tag_id     TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    PRIMARY KEY (article_id, tag_id)
);

CREATE TABLE IF NOT EXISTS feed_meta (
    key   TEXT PRIMARY KEY,
    value TEXT
);

CREATE INDEX IF NOT EXISTS idx_articles_feed     ON articles(feed_id);
CREATE INDEX IF NOT EXISTS idx_articles_pub_date ON articles(pub_date DESC);
CREATE INDEX IF NOT EXISTS idx_articles_starred  ON articles(is_starred) WHERE is_starred = 1;
`;

// Deterministic UUIDs so the fixture is byte-identical across rebuilds.
function uuid(prefix: string, n: number): string {
  const tail = `${n}`.padStart(12, "0");
  return `${prefix}-0000-0000-0000-${tail}`;
}

export function buildLegacyFeedDb(outPath: string): {
  feeds: number;
  articles: number;
  categories: number;
  tags: number;
  articleTags: number;
} {
  if (existsSync(outPath)) rmSync(outPath);
  const db = new Database(outPath);
  db.exec(LEGACY_SCHEMA);

  const NOW = 1735689600000; // 2026-01-01T00:00:00Z — frozen so rows are stable.

  // 2 categories
  const cat1 = uuid("cccccccc", 1);
  const cat2 = uuid("cccccccc", 2);
  const insertCat = db.prepare(
    "INSERT INTO categories (id, name, sort_order, created_at) VALUES (?, ?, ?, ?)"
  );
  insertCat.run(cat1, "Tech", 0, NOW);
  insertCat.run(cat2, "Science", 1, NOW);

  // 3 feeds — first two share `cat1`, third has `cat2`. Mix muted / unmuted.
  const feeds = [
    {
      id: uuid("ffffffff", 1),
      title: "Hacker News",
      url: "https://hnrss.org/frontpage",
      category_id: cat1,
      is_muted: 0,
    },
    {
      id: uuid("ffffffff", 2),
      title: "Lobsters",
      url: "https://lobste.rs/rss",
      category_id: cat1,
      is_muted: 1,
    },
    {
      id: uuid("ffffffff", 3),
      title: "Quanta Magazine",
      url: "https://www.quantamagazine.org/feed/",
      category_id: cat2,
      is_muted: 0,
    },
  ];
  const insertFeed = db.prepare(
    `INSERT INTO feeds (
       id, title, url, site_url, description, favicon_data, category_id,
       fetch_interval_secs, last_fetched_at, last_error,
       article_count, unread_count, is_muted, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  for (const f of feeds) {
    insertFeed.run(
      f.id, f.title, f.url, null, null, null, f.category_id,
      1800, NOW, null, 10, 5, f.is_muted, NOW, NOW
    );
  }

  // 30 articles — 10 per feed. Half read, ~third starred. pub_date staggered.
  const insertArt = db.prepare(
    `INSERT INTO articles (
       id, feed_id, guid, title, link, author, description, content_html,
       pub_date, is_read, is_starred, fetched_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  let unreadCount = 0;
  for (let f = 0; f < feeds.length; f++) {
    for (let i = 0; i < 10; i++) {
      const id = uuid(`aaaa${f}aaa`, i + 1);
      const isRead = i % 2 === 0 ? 1 : 0;
      const isStarred = i % 3 === 0 ? 1 : 0;
      if (!isRead) unreadCount++;
      insertArt.run(
        id,
        feeds[f].id,
        `guid-${f}-${i}`,
        `Article ${f}-${i}`,
        `https://example.com/${f}/${i}`,
        i % 2 === 0 ? "Alice" : "Bob",
        `Description ${f}-${i}`,
        `<p>Body ${f}-${i}</p>`,
        NOW + i * 60000,
        isRead,
        isStarred,
        NOW
      );
    }
  }

  // 5 tags + 10 article_tags (some articles tagged twice).
  const tags = [
    { id: uuid("dddddddd", 1), name: "rust" },
    { id: uuid("dddddddd", 2), name: "ai" },
    { id: uuid("dddddddd", 3), name: "math" },
    { id: uuid("dddddddd", 4), name: "physics" },
    { id: uuid("dddddddd", 5), name: "linux" },
  ];
  const insertTag = db.prepare("INSERT INTO tags (id, name) VALUES (?, ?)");
  for (const t of tags) insertTag.run(t.id, t.name);

  const insertArtTag = db.prepare(
    "INSERT INTO article_tags (article_id, tag_id) VALUES (?, ?)"
  );
  // 10 (article, tag) edges — pick deterministic pairs.
  const artTagPairs: [number, number][] = [
    [0, 0], [0, 1], [1, 0], [2, 2], [3, 3],
    [4, 4], [5, 1], [6, 2], [7, 0], [8, 3],
  ];
  for (const [aIdx, tIdx] of artTagPairs) {
    // article ids — we wrote 30 articles with the (f, i) loop above. Map
    // a flat 0..29 index to (f=floor/10, i=mod 10).
    const f = Math.floor(aIdx / 10);
    const i = aIdx % 10;
    const articleId = uuid(`aaaa${f}aaa`, i + 1);
    insertArtTag.run(articleId, tags[tIdx].id);
  }

  db.close();

  return {
    feeds: feeds.length,
    articles: 30,
    categories: 2,
    tags: tags.length,
    articleTags: artTagPairs.length,
    // Stash unreadCount for the test to assert against.
    ...({ __unreadCount: unreadCount } as object),
  };
}

// CLI entry — `pnpm tsx applets/rss-feed/tests/fixtures/build-legacy-feed-db.ts`.
const isMain =
  import.meta.url === `file://${process.argv[1]}` ||
  // pnpm tsx wraps argv[1] differently on some platforms; tolerate both.
  fileURLToPath(import.meta.url) === process.argv[1];

if (isMain) {
  const here = dirname(fileURLToPath(import.meta.url));
  const out = join(here, "legacy-feed.db");
  const counts = buildLegacyFeedDb(out);
  console.log(`Wrote ${out}`);
  console.log(`Counts: ${JSON.stringify(counts)}`);
}
