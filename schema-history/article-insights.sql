CREATE TABLE article_summaries (
    article_id TEXT NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
    source TEXT NOT NULL CHECK (source IN ('rss', 'reader')),
    content_hash TEXT NOT NULL,
    language TEXT NOT NULL,
    summary TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (article_id, source, language)
);

CREATE TABLE article_translations (
    article_id TEXT NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
    source TEXT NOT NULL CHECK (source IN ('rss', 'reader')),
    content_hash TEXT NOT NULL,
    language TEXT NOT NULL,
    title TEXT,
    content_html TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (article_id, source, language)
);

CREATE TABLE article_stats (
    article_id TEXT NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
    source TEXT NOT NULL CHECK (source IN ('rss', 'reader')),
    content_hash TEXT NOT NULL,
    original_language TEXT,
    word_count INTEGER,
    reading_time_seconds INTEGER,
    paragraph_count INTEGER,
    image_count INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (article_id, source)
);
