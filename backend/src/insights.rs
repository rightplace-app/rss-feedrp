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

    // Bind writes to the applet's retained article. The publisher page may
    // change at the same address and is not retained by the applet.
    let identity = json!([
        source,
        article["link"],
        article["title"],
        rss_html(&article)
    ]);
    let content_hash = format!("{:x}", Sha256::digest(identity.to_string()));
    Ok(ArticleSource {
        article,
        source: source.to_owned(),
        content_hash,
    })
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
        let content = if input.source == "rss" {
            json!(rss_html(&input.article))
        } else {
            Value::Null
        };
        Ok(json!({
            "article_id": input.article["id"], "source": input.source,
            "content_hash": input.content_hash, "content_html": content,
            "title": input.article["title"], "url": input.article["link"]
        }))
    })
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
        let row = db
            .query(
                "SELECT title, language, content_html, updated_at FROM article_reader_content
                 WHERE article_id = ? AND content_hash = ?",
                json!([input.article["id"], input.content_hash]),
            )?
            .into_iter()
            .next();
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
        let time = now();
        db.execute(
            "INSERT INTO article_reader_content (article_id, content_hash, title, language, content_html, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(article_id) DO UPDATE SET content_hash = excluded.content_hash, title = excluded.title,
               language = excluded.language, content_html = excluded.content_html, updated_at = excluded.updated_at",
            json!([input.article["id"], input.content_hash, title, language, html, time, time]),
        )?;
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
