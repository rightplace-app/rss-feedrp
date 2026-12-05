// applets/rss-feed/src/lib/schema.ts
//
// Authoritative SQL schema for the RSS applet. Mirrors the existing in-binary
// implementation at apps/rightplace-core/src-tauri/src/rss_feed/store.rs::init_schema()
// byte-for-byte (modulo whitespace), per spec §0.1 Q2 (schema parity, zero
// migration). The schema-parity test in tests/unit/schema-parity.test.ts
// re-extracts CREATE TABLE blocks from store.rs and compares them to these
// statements after normalisation.
//
// PRAGMAs (journal_mode=WAL, foreign_keys=ON) are applied automatically by
// sdk.projectDb's connection cache (SP2.1) — not part of these migrations.

export interface SchemaMigration {
  /** Stable id recorded in the per-DB `_meta_migrations` ledger. */
  id: string;
  /** Multi-statement SQL applied by sdk.projectDb.migrate. */
  sql: string;
}

export const SCHEMA_MIGRATIONS: SchemaMigration[] = [
  {
    id: "001-init",
    sql: `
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

      CREATE INDEX IF NOT EXISTS idx_articles_feed      ON articles(feed_id);
      CREATE INDEX IF NOT EXISTS idx_articles_pub_date   ON articles(pub_date DESC);
      CREATE INDEX IF NOT EXISTS idx_articles_starred    ON articles(is_starred) WHERE is_starred = 1;
    `,
  },
  {
    // Tag color (nullable). Default empty = no color. Existing rows
    // get NULL automatically. Idempotent via the migrations ledger.
    id: "002-tag-color",
    sql: `ALTER TABLE tags ADD COLUMN color TEXT;`,
  },
];
