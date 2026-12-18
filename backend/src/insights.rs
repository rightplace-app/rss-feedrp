use super::{now, resource, str_param, with_schema, Db, R};
use rp_applet_guest::{Ctx, MethodError};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

struct ArticleSource {
    article: Value,
    source: String,
    content_hash: String,
}

fn article_source(db: &Db<'_>, params: &Value) -> Result<ArticleSource, MethodError> {
    let article_id = str_param(params, "article_id")?;
    let source = str_param(params, "source")?;
    if !matches!(source, "rss" | "reader") {
        return Err(MethodError::invalid("Select the rss or reader source"));
    }
    let article = db
        .find_by_id("articles", &[], article_id)?
        .ok_or_else(|| MethodError::invalid("Article does not exist in this RSS resource"))?;
    if source == "reader"
        && article["link"]
            .as_str()
            .filter(|link| !link.is_empty())
            .is_none()
    {
        return Err(MethodError::invalid(
            "This article has no publisher address",
        ));
    }

    let content_hash = source_hash(source, &article);
    Ok(ArticleSource {
        article,
        source: source.to_owned(),
        content_hash,
    })
}

/// The content hash of one source of an article row. Writes are bound to the applet's
/// retained article: the publisher page may change at the same address and is not retained.
pub(super) fn source_hash(source: &str, article: &Value) -> String {
    let identity = json!([source, article["link"], article["title"], rss_html(article)]);
    format!("{:x}", Sha256::digest(identity.to_string()))
}

/// Sets `summary` and `translated_title` on each listed article row: the saved summary and the
/// saved translation's title in `language` whose hash matches the article as it is now, the
/// `reader` one first, then the `rss` one; else null.
pub(super) fn attach_summaries(db: &Db<'_>, mut rows: Vec<Value>, language: &str) -> Result<Vec<Value>, MethodError> {
    if rows.is_empty() {
        return Ok(rows);
    }
    let ids: Vec<Value> = rows.iter().map(|row| row["id"].clone()).collect();
    let marks = vec!["?"; ids.len()].join(", ");
    let mut args = vec![json!(language)];
    args.extend(ids);
    let saved = db.query(
        &format!(
            "SELECT article_id, source, content_hash, summary FROM article_summaries
             WHERE language = ? AND article_id IN ({marks})"
        ),
        Value::Array(args.clone()),
    )?;
    let titles = db.query(
        &format!(
            "SELECT article_id, source, content_hash, title FROM article_translations
             WHERE language = ? AND article_id IN ({marks}) AND title IS NOT NULL AND title <> ''"
        ),
        Value::Array(args),
    )?;
    for row in rows.iter_mut() {
        let pick = |kept: &[Value], field: &str| {
            ["reader", "rss"].iter().find_map(|source| {
                let hash = source_hash(source, row);
                kept.iter().find(|s| {
                    s["article_id"] == row["id"] && s["source"] == *source && s["content_hash"].as_str() == Some(hash.as_str())
                }).map(|s| s[field].clone())
            }).unwrap_or(Value::Null)
        };
        let summary = pick(&saved, "summary");
        let title = pick(&titles, "title");
        row["summary"] = summary;
        row["translated_title"] = title;
    }
    Ok(rows)
}

/// Sets the Reader preview on each listed row from its kept Reader extraction:
/// `reader_excerpt`, `reader_image` and `author_image` (the byline photo); null without one.
pub(super) fn attach_reader_preview(db: &Db<'_>, mut rows: Vec<Value>) -> Result<Vec<Value>, MethodError> {
    let ids: Vec<Value> = rows.iter().map(|row| row["id"].clone()).collect();
    let kept = if ids.is_empty() {
        Vec::new()
    } else {
        let marks = vec!["?"; ids.len()].join(", ");
        db.query(
            &format!("SELECT article_id, content_html FROM article_reader_content WHERE article_id IN ({marks})"),
            Value::Array(ids),
        )?
    };
    for row in rows.iter_mut() {
        let preview = kept
            .iter()
            .find(|k| k["article_id"] == row["id"])
            .and_then(|k| k["content_html"].as_str())
            .map(|html| super::reader::reader_preview(html, row["author"].as_str()));
        let field = |value: Option<String>| value.map_or(Value::Null, Value::String);
        let (excerpt, image, author) = match preview {
            Some(p) => (field(p.excerpt), field(p.image), field(p.author_image)),
            None => (Value::Null, Value::Null, Value::Null),
        };
        row["reader_excerpt"] = excerpt;
        row["reader_image"] = image;
        row["author_image"] = author;
    }
    Ok(rows)
}

/// The list's `preferred_language`: none when absent, null or `original`.
pub(super) fn list_preferred_language(params: &Value) -> Result<Option<String>, MethodError> {
    match params.get("preferred_language").and_then(Value::as_str) {
        None => Ok(None),
        Some(value) if value.eq_ignore_ascii_case("original") => Ok(None),
        Some(value) => language_tag(value).map(Some),
    }
}

/// The number of `<img` tags in HTML, any letter case.
fn image_count(html: &str) -> usize {
    html.to_ascii_lowercase().matches("<img").count()
}

fn rss_html(article: &Value) -> &str {
    article["content_html"]
        .as_str()
        .filter(|html| !html.is_empty())
        .or_else(|| article["description"].as_str())
        .unwrap_or("")
}

pub(super) fn get_article_content(ctx: &Ctx, params: Value) -> R {
    with_schema(ctx, params, |ctx, params| {
        let db = Db::new(ctx, &resource(ctx, &params)?);
        let input = article_source(&db, &params)?;
        article_content(&db, &input)
    })
}

/// The retained input of one source. For Reader this is the kept extraction, or
/// null when none was kept for the article as it is now (`fetchReaderContent`
/// makes one).
fn article_content(db: &Db<'_>, input: &ArticleSource) -> R {
    let content = if input.source == "rss" {
        json!(rss_html(&input.article))
    } else {
        kept_reader(db, input)?
            .and_then(|row| row["content_html"].as_str().map(str::to_owned))
            .map_or(Value::Null, Value::String)
    };
    Ok(json!({
        "article_id": input.article["id"], "source": input.source,
        "content_hash": input.content_hash, "content_html": content,
        "title": input.article["title"], "url": input.article["link"]
    }))
}

fn kept_reader(db: &Db<'_>, input: &ArticleSource) -> Result<Option<Value>, MethodError> {
    Ok(db
        .query(
            "SELECT title, language, content_html, updated_at FROM article_reader_content
             WHERE article_id = ? AND content_hash = ?",
            json!([input.article["id"], input.content_hash]),
        )?
        .into_iter()
        .next())
}

fn keep_reader(
    db: &Db<'_>,
    input: &ArticleSource,
    html: &str,
    title: Option<&str>,
    language: Option<&str>,
) -> Result<(), MethodError> {
    let time = now();
    db.execute(
        "INSERT INTO article_reader_content (article_id, content_hash, title, language, content_html, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(article_id) DO UPDATE SET content_hash = excluded.content_hash, title = excluded.title,
           language = excluded.language, content_html = excluded.content_html, updated_at = excluded.updated_at",
        json!([input.article["id"], input.content_hash, title, language, html, time, time]),
    )?;
    Ok(())
}

/// Reader content for a caller with no browser: the kept extraction when there is one,
/// otherwise (or with `refresh`) the publisher's page, read and extracted here and kept, so the
/// page opens it at once afterwards. The result has the shape of `getArticleContent` with source reader.
pub(super) fn fetch_reader_content(ctx: &Ctx, params: Value) -> R {
    with_schema(ctx, params, |ctx, mut params| {
        params["source"] = json!("reader");
        let db = Db::new(ctx, &resource(ctx, &params)?);
        let refresh = params["refresh"].as_bool().unwrap_or(false);
        let input = keep_reader_extraction(ctx, &db, &params, refresh)?;
        article_content(&db, &input)
    })
}

/// Reads and keeps the Reader extraction of one article when none is kept (or `refresh`).
/// Shared by `fetchReaderContent` and the feed fetch, which keeps new articles' extractions.
pub(super) fn extract_and_keep(ctx: &Ctx, db: &Db<'_>, article_id: &str) -> Result<(), MethodError> {
    keep_reader_extraction(ctx, db, &json!({ "article_id": article_id, "source": "reader" }), false).map(|_| ())
}

fn keep_reader_extraction(ctx: &Ctx, db: &Db<'_>, params: &Value, refresh: bool) -> Result<ArticleSource, MethodError> {
    let input = article_source(db, params)?;
    if refresh || kept_reader(db, &input)?.is_none() {
        let url = input.article["link"].as_str().unwrap_or_default();
        let response = super::http_get(ctx, url, "text").map_err(|_| {
            MethodError::new("RightPlace could not reach the publisher’s page. Try again or open the original article.")
        })?;
        let status = response["status"].as_i64().unwrap_or(0);
        let ok = response["ok"].as_bool().unwrap_or((200..300).contains(&status));
        let body = response["body"].as_str().filter(|body| !body.trim().is_empty());
        let Some(body) = body.filter(|_| ok) else {
            return Err(MethodError::new(if matches!(status, 401 | 403 | 429) {
                "The publisher limited access to this page. Try opening the original article."
            } else {
                "The publisher’s page is unavailable. Try again or open the original article."
            }));
        };
        let extracted = super::reader::extract(body, url).ok_or_else(|| {
            MethodError::new("We could not find readable article text on the publisher’s page.")
        })?;
        if extracted.html.len() > 2_097_152 {
            return Err(MethodError::new("The readable article is too large to keep."));
        }
        let language = extracted.language.as_deref().and_then(|tag| language_tag(tag).ok());
        let title = Some(extracted.title.as_str()).filter(|title| !title.is_empty() && title.len() <= 2048);
        keep_reader(db, &input, &extracted.html, title, language.as_deref())?;
    }
    Ok(input)
}

// Case-insensitive language tags, including script and region subtags.
pub(super) fn language_tag(value: &str) -> Result<String, MethodError> {
    let (primary, rest) = value.split_once('-').unwrap_or((value, ""));
    let valid = (2..=8).contains(&primary.len())
        && primary.bytes().all(|c| c.is_ascii_alphabetic())
        && (!value.contains('-')
            || rest.split('-').all(|s| {
                (1..=8).contains(&s.len()) && s.bytes().all(|c| c.is_ascii_alphanumeric())
            }));
    if !valid || value.len() > 63 {
        return Err(MethodError::invalid(
            "Use a language tag such as en, ko or zh-Hant",
        ));
    }
    Ok(value.to_ascii_lowercase())
}

pub(super) fn get_article_insights(ctx: &Ctx, params: Value) -> R {
    with_schema(ctx, params, |ctx, params| {
        let db = Db::new(ctx, &resource(ctx, &params)?);
        let input = article_source(&db, &params)?;
        let key = json!([input.article["id"], input.source, input.content_hash]);
        let summaries = db.query(
            "SELECT language, summary, updated_at FROM article_summaries
             WHERE article_id = ? AND source = ? AND content_hash = ? ORDER BY language",
            key.clone(),
        )?;
        let translations = db.query(
            "SELECT language, updated_at FROM article_translations
             WHERE article_id = ? AND source = ? AND content_hash = ? ORDER BY language",
            key.clone(),
        )?;
        let stats = db.query(
            "SELECT original_language, word_count, reading_time_seconds, paragraph_count, image_count, updated_at
             FROM article_stats WHERE article_id = ? AND source = ? AND content_hash = ?",
            key,
        )?.into_iter().next();
        let translation = match params["language"].as_str() {
            Some(language) => db
                .query(
                    "SELECT language, title, content_html, updated_at FROM article_translations
                 WHERE article_id = ? AND source = ? AND content_hash = ? AND language = ?",
                    json!([
                        input.article["id"],
                        input.source,
                        input.content_hash,
                        language_tag(language)?
                    ]),
                )?
                .into_iter()
                .next(),
            None => None,
        };
        Ok(json!({
            "article_id": input.article["id"], "source": input.source, "content_hash": input.content_hash,
            "summaries": summaries, "translations": translations, "stats": stats, "translation": translation
        }))
    })
}

fn checked_source(db: &Db<'_>, params: &Value) -> Result<ArticleSource, MethodError> {
    let input = article_source(db, params)?;
    if str_param(params, "content_hash")? != input.content_hash {
        return Err(MethodError::invalid(
            "Article source changed. Read getArticleContent again",
        ));
    }
    Ok(input)
}

fn required_text<'a>(
    params: &'a Value,
    key: &str,
    max_bytes: usize,
) -> Result<&'a str, MethodError> {
    let value = str_param(params, key)?;
    if value.trim().is_empty() || value.len() > max_bytes {
        return Err(MethodError::invalid(format!(
            "{key} must contain 1 to {max_bytes} bytes"
        )));
    }
    Ok(value)
}

pub(super) fn set_article_summary(ctx: &Ctx, params: Value) -> R {
    with_schema(ctx, params, |ctx, params| {
        let db = Db::new(ctx, &resource(ctx, &params)?);
        let input = checked_source(&db, &params)?;
        let language = language_tag(str_param(&params, "language")?)?;
        let summary = required_text(&params, "summary", 16_384)?;
        let time = now();
        db.execute(
            "INSERT INTO article_summaries (article_id, source, content_hash, language, summary, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(article_id, source, language) DO UPDATE SET content_hash = excluded.content_hash,
               summary = excluded.summary, updated_at = excluded.updated_at",
            json!([input.article["id"], input.source, input.content_hash, language, summary, time, time]),
        )?;
        super::ok_true()
    })
}

pub(super) fn set_article_translation(ctx: &Ctx, params: Value) -> R {
    with_schema(ctx, params, |ctx, params| {
        let db = Db::new(ctx, &resource(ctx, &params)?);
        let input = checked_source(&db, &params)?;
        let language = language_tag(str_param(&params, "language")?)?;
        let html = required_text(&params, "content_html", 524_288)?;
        // A translation replaces the text only: every image of the source stays (owner,
        // 2026-12-18; a saved translation had dropped the article's picture).
        let source_html = if input.source == "rss" {
            Some(rss_html(&input.article).to_owned())
        } else {
            kept_reader(&db, &input)?.and_then(|row| row["content_html"].as_str().map(str::to_owned))
        };
        if let Some(source_html) = source_html {
            let (expected, got) = (image_count(&source_html), image_count(html));
            if got < expected {
                return Err(MethodError::invalid(format!(
                    "The translation drops {} of the source's {expected} image(s). Keep every <img> of the source content_html in place (translate only alt and caption text) and save again.",
                    expected - got
                )));
            }
        }
        let title = if params["title"].is_null() {
            None
        } else {
            Some(required_text(&params, "title", 2048)?)
        };
        let time = now();
        db.execute(
            "INSERT INTO article_translations (article_id, source, content_hash, language, title, content_html, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(article_id, source, language) DO UPDATE SET content_hash = excluded.content_hash,
               title = excluded.title, content_html = excluded.content_html, updated_at = excluded.updated_at",
            json!([input.article["id"], input.source, input.content_hash, language, title, html, time, time]),
        )?;
        super::ok_true()
    })
}

pub(super) fn set_article_stats(ctx: &Ctx, params: Value) -> R {
    with_schema(ctx, params, |ctx, params| {
        let db = Db::new(ctx, &resource(ctx, &params)?);
        let input = checked_source(&db, &params)?;
        let stats = &params["stats"];
        let number = |key: &str| -> Result<Option<u32>, MethodError> {
            if stats[key].is_null() {
                return Ok(None);
            }
            stats[key]
                .as_u64()
                .and_then(|n| u32::try_from(n).ok())
                .map(Some)
                .ok_or_else(|| MethodError::invalid(format!("{key} must be a nonnegative integer")))
        };
        let language = stats["original_language"]
            .as_str()
            .map(language_tag)
            .transpose()?;
        let words = number("word_count")?;
        let seconds = number("reading_time_seconds")?;
        let paragraphs = number("paragraph_count")?;
        let images = number("image_count")?;
        if language.is_none()
            && words.is_none()
            && seconds.is_none()
            && paragraphs.is_none()
            && images.is_none()
        {
            return Err(MethodError::invalid(
                "Provide at least one article statistic",
            ));
        }
        let time = now();
        db.execute(
            "INSERT INTO article_stats (article_id, source, content_hash, original_language,
              word_count, reading_time_seconds, paragraph_count, image_count, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(article_id, source) DO UPDATE SET content_hash = excluded.content_hash,
               original_language = excluded.original_language, word_count = excluded.word_count,
               reading_time_seconds = excluded.reading_time_seconds, paragraph_count = excluded.paragraph_count,
               image_count = excluded.image_count, updated_at = excluded.updated_at",
            json!([input.article["id"], input.source, input.content_hash, language, words, seconds, paragraphs, images, time, time]),
        )?;
        super::ok_true()
    })
}

/// The kept Reader extraction of an article, when it was made from the article as it is now.
pub(super) fn get_reader_content(ctx: &Ctx, params: Value) -> R {
    with_schema(ctx, params, |ctx, mut params| {
        params["source"] = json!("reader");
        let db = Db::new(ctx, &resource(ctx, &params)?);
        let input = article_source(&db, &params)?;
        let row = kept_reader(&db, &input)?;
        Ok(json!({
            "article_id": input.article["id"], "content_hash": input.content_hash,
            "content": row
        }))
    })
}

/// Keep the Reader extraction of an article (one row per article, replaced on each save).
pub(super) fn set_reader_content(ctx: &Ctx, params: Value) -> R {
    with_schema(ctx, params, |ctx, mut params| {
        params["source"] = json!("reader");
        let db = Db::new(ctx, &resource(ctx, &params)?);
        let input = checked_source(&db, &params)?;
        let html = required_text(&params, "content_html", 2_097_152)?;
        let title = match params["title"].as_str() {
            Some(title) if !title.is_empty() => Some(required_text(&params, "title", 2048)?),
            _ => None,
        };
        let language = params["language"].as_str().map(language_tag).transpose()?;
        keep_reader(&db, &input, html, title, language.as_deref())?;
        super::ok_true()
    })
}

pub(super) fn delete_article_insights(ctx: &Ctx, params: Value) -> R {
    with_schema(ctx, params, |ctx, params| {
        let db = Db::new(ctx, &resource(ctx, &params)?);
        let input = article_source(&db, &params)?;
        let kind = str_param(&params, "kind")?;
        let sql = match kind {
            "summary" => "DELETE FROM article_summaries WHERE article_id = ? AND source = ? AND language = ?",
            "translation" => "DELETE FROM article_translations WHERE article_id = ? AND source = ? AND language = ?",
            "stats" => "DELETE FROM article_stats WHERE article_id = ? AND source = ?",
            _ => return Err(MethodError::invalid("Select summary, translation or stats")),
        };
        let key = if kind == "stats" {
            if params.get("language").is_some() {
                return Err(MethodError::invalid(
                    "Stats are scoped to the article source",
                ));
            }
            json!([input.article["id"], input.source])
        } else {
            json!([
                input.article["id"],
                input.source,
                language_tag(str_param(&params, "language")?)?
            ])
        };
        db.execute(sql, key)?;
        super::ok_true()
    })
}
