use super::{now, resource, str_param, with_schema, Db, R};
use rp_applet_guest::{Ctx, MethodError};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

struct ArticleSource {
    article: Value,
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
        content_hash,
    })
}

/// The content hash of one source of an article row. Writes are bound to the applet's
/// retained article: the publisher page may change at the same address and is not retained.
pub(super) fn source_hash(source: &str, article: &Value) -> String {
    let identity = json!([source, article["link"], article["title"], rss_html(article)]);
    format!("{:x}", Sha256::digest(identity.to_string()))
}

/// The article's one body (owner, 2026-12-18, decision P1): the kept Reader extraction made
/// from the article as it is now, else the feed's RSS text. Summaries, translations and stats are
/// written for this body only; agents never choose a source.
pub(super) struct Canonical {
    pub(super) article: Value,
    pub(super) source: &'static str,
    pub(super) html: String,
    pub(super) hash: String,
}

/// The hash a write binds to: the body itself, so a new Reader extraction or a changed feed
/// text makes earlier insights not current.
pub(super) fn body_hash(source: &str, article: &Value, html: &str) -> String {
    let identity = json!(["body", source, article["link"], article["title"], html]);
    format!("{:x}", Sha256::digest(identity.to_string()))
}

fn canonical_of(article: Value, reader_html: Option<String>) -> Canonical {
    let (source, html) = match reader_html {
        Some(html) => ("reader", html),
        None => ("rss", rss_html(&article).to_owned()),
    };
    let hash = body_hash(source, &article, &html);
    Canonical { article, source, html, hash }
}

/// The canonical body of `params.article_id` (`source`, if given, is ignored).
pub(super) fn canonical(db: &Db<'_>, params: &Value) -> Result<Canonical, MethodError> {
    let article = db
        .find_by_id("articles", &[], str_param(params, "article_id")?)?
        .ok_or_else(|| MethodError::invalid("Article does not exist in this RSS resource"))?;
    let has_link = article["link"].as_str().is_some_and(|link| !link.is_empty());
    let reader_html = if has_link {
        let input = ArticleSource {
            content_hash: source_hash("reader", &article),
            article: article.clone(),
        };
        kept_reader(db, &input)?.and_then(|row| row["content_html"].as_str().map(str::to_owned))
    } else {
        None
    };
    Ok(canonical_of(article, reader_html))
}

fn checked_canonical(db: &Db<'_>, params: &Value) -> Result<Canonical, MethodError> {
    let body = canonical(db, params)?;
    if str_param(params, "content_hash")? != body.hash {
        return Err(MethodError::invalid(
            "The article body changed. Read getArticleContent again and use its content_hash",
        ));
    }
    Ok(body)
}

fn content_json(body: &Canonical) -> Value {
    json!({
        "article_id": body.article["id"], "source": body.source,
        "content_hash": body.hash, "content_html": body.html,
        "title": body.article["title"], "url": body.article["link"]
    })
}

/// How a saved row relates to the canonical body: 0 the current body; 1 a 0.6.x row for the
/// Reader extraction; 2 a 0.6.x row for the RSS text (both still read, rule 36); None stale.
fn rank(row: &Value, body: &Canonical) -> Option<u8> {
    let (source, hash) = (row["source"].as_str()?, row["content_hash"].as_str()?);
    if source == body.source && hash == body.hash {
        return Some(0);
    }
    match source {
        "reader" if hash == source_hash("reader", &body.article) => Some(1),
        "rss" if hash == source_hash("rss", &body.article) => Some(2),
        _ => None,
    }
}

/// The best row per language (current body first, then 0.6.x Reader, then 0.6.x RSS), sorted by
/// language, each marked `current`.
fn best_per_language(rows: Vec<Value>, body: &Canonical) -> Vec<Value> {
    let mut best: std::collections::BTreeMap<String, (u8, Value)> = std::collections::BTreeMap::new();
    for row in rows {
        let (Some(order), Some(language)) = (rank(&row, body), row["language"].as_str().map(str::to_owned)) else {
            continue;
        };
        if best.get(&language).is_none_or(|(kept, _)| order < *kept) {
            best.insert(language, (order, row));
        }
    }
    best.into_values().map(|(order, row)| finish(order, row)).collect()
}

/// A ranked row as callers see it: `current` instead of the internal source and hash.
fn finish(order: u8, mut row: Value) -> Value {
    if let Some(fields) = row.as_object_mut() {
        fields.remove("source");
        fields.remove("content_hash");
        fields.remove("article_id");
    }
    row["current"] = json!(order == 0);
    row
}

fn best_row(rows: Vec<Value>, body: &Canonical) -> Option<Value> {
    rows.into_iter()
        .filter_map(|row| rank(&row, body).map(|order| (order, row)))
        .min_by_key(|(order, _)| *order)
        .map(|(order, row)| finish(order, row))
}

/// Sets `summary`, `translated_title` and `translated_excerpt` (the start of the translation) on
/// each listed article row: the saved summary and the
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
    let translations = db.query(
        &format!(
            "SELECT article_id, source, content_hash, title, content_html FROM article_translations
             WHERE language = ? AND article_id IN ({marks})"
        ),
        Value::Array(args),
    )?;
    let readers = kept_readers(db, &rows)?;
    for row in rows.iter_mut() {
        let body = canonical_of(row.clone(), readers.get(row["id"].as_str().unwrap_or_default()).cloned());
        let pick = |kept: &[Value], field: &str| {
            let own: Vec<Value> = kept.iter().filter(|s| s["article_id"] == row["id"]).cloned().collect();
            best_row(own, &body).map_or(Value::Null, |s| s[field].clone())
        };
        let summary = pick(&saved, "summary");
        let title = pick(&translations, "title");
        // A card without a summary in the language shows the start of its translation (P4).
        let excerpt = pick(&translations, "content_html")
            .as_str()
            .and_then(|html| super::reader::reader_preview(html, None).excerpt)
            .map_or(Value::Null, Value::String);
        row["summary"] = summary;
        row["translated_title"] = title.as_str().filter(|title| !title.is_empty()).map_or(Value::Null, |title| json!(title));
        row["translated_excerpt"] = excerpt;
    }
    Ok(rows)
}

/// The kept Reader extraction of each listed row that was made from the row as it is now.
fn kept_readers(db: &Db<'_>, rows: &[Value]) -> Result<std::collections::HashMap<String, String>, MethodError> {
    let ids: Vec<Value> = rows.iter().map(|row| row["id"].clone()).collect();
    if ids.is_empty() {
        return Ok(Default::default());
    }
    let marks = vec!["?"; ids.len()].join(", ");
    let kept = db.query(
        &format!("SELECT article_id, content_hash, content_html FROM article_reader_content WHERE article_id IN ({marks})"),
        Value::Array(ids),
    )?;
    let mut out = std::collections::HashMap::new();
    for row in rows {
        let Some(id) = row["id"].as_str() else { continue };
        let hash = source_hash("reader", row);
        if let Some(html) = kept.iter()
            .find(|k| k["article_id"].as_str() == Some(id) && k["content_hash"].as_str() == Some(hash.as_str()))
            .and_then(|k| k["content_html"].as_str())
        {
            out.insert(id.to_owned(), html.to_owned());
        }
    }
    Ok(out)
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

/// The canonical body's block and image-alt segments (decision P2): what a translation is
/// written as. Block texts carry the block's inline tags as numbered markers.
pub(super) fn get_article_segments(ctx: &Ctx, params: Value) -> R {
    with_schema(ctx, params, |ctx, params| {
        let db = Db::new(ctx, &resource(ctx, &params)?);
        let body = canonical(&db, &params)?;
        let segments: Vec<Value> = super::segments::segments(&body.html)
            .into_iter()
            .map(|segment| json!({ "id": segment.id, "kind": segment.kind, "text": segment.text }))
            .collect();
        Ok(json!({
            "article_id": body.article["id"], "source": body.source, "content_hash": body.hash,
            "title": body.article["title"], "segments": segments
        }))
    })
}

/// The article's canonical body: what summaries, translations and stats are written for.
pub(super) fn get_article_content(ctx: &Ctx, params: Value) -> R {
    with_schema(ctx, params, |ctx, params| {
        let db = Db::new(ctx, &resource(ctx, &params)?);
        Ok(content_json(&canonical(&db, &params)?))
    })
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
/// page opens it at once afterwards. The result is `getArticleContent`'s: the canonical body,
/// which is now this Reader extraction.
pub(super) fn fetch_reader_content(ctx: &Ctx, params: Value) -> R {
    with_schema(ctx, params, |ctx, mut params| {
        params["source"] = json!("reader");
        let db = Db::new(ctx, &resource(ctx, &params)?);
        let refresh = params["refresh"].as_bool().unwrap_or(false);
        keep_reader_extraction(ctx, &db, &params, refresh)?;
        Ok(content_json(&canonical(&db, &params)?))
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
        let body = canonical(&db, &params)?;
        let id = json!([body.article["id"]]);
        let summaries = best_per_language(db.query(
            "SELECT source, content_hash, language, summary, updated_at FROM article_summaries WHERE article_id = ?",
            id.clone(),
        )?, &body);
        let translations = best_per_language(db.query(
            "SELECT source, content_hash, language, updated_at FROM article_translations WHERE article_id = ?",
            id.clone(),
        )?, &body);
        let stats = best_row(db.query(
            "SELECT source, content_hash, original_language, word_count, reading_time_seconds, paragraph_count, image_count, updated_at
             FROM article_stats WHERE article_id = ?",
            id,
        )?, &body);
        let translation = match params["language"].as_str() {
            Some(language) => best_row(db.query(
                "SELECT source, content_hash, language, title, content_html, updated_at FROM article_translations
                 WHERE article_id = ? AND language = ?",
                json!([body.article["id"], language_tag(language)?]),
            )?, &body),
            None => None,
        };
        Ok(json!({
            "article_id": body.article["id"], "source": body.source, "content_hash": body.hash,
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
        let body = checked_canonical(&db, &params)?;
        let language = language_tag(str_param(&params, "language")?)?;
        let summary = required_text(&params, "summary", 16_384)?;
        let time = now();
        db.execute(
            "INSERT INTO article_summaries (article_id, source, content_hash, language, summary, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(article_id, source, language) DO UPDATE SET content_hash = excluded.content_hash,
               summary = excluded.summary, updated_at = excluded.updated_at",
            json!([body.article["id"], body.source, body.hash, language, summary, time, time]),
        )?;
        super::ok_true()
    })
}

pub(super) fn set_article_translation(ctx: &Ctx, params: Value) -> R {
    with_schema(ctx, params, |ctx, params| {
        let db = Db::new(ctx, &resource(ctx, &params)?);
        let body = checked_canonical(&db, &params)?;
        let language = language_tag(str_param(&params, "language")?)?;
        // A translation is written as segments (getArticleSegments), never as HTML: the backend
        // puts the text into the body's own markup, so no tag can be lost (decision P2).
        if params.get("content_html").is_some_and(|value| !value.is_null()) {
            return Err(MethodError::invalid(
                "content_html is no longer accepted. Read getArticleSegments and send segments: an object of segment id to translated text, keeping each segment's markers.",
            ));
        }
        let segments = params["segments"].as_object().ok_or_else(|| {
            MethodError::invalid("segments is required: an object of segment id to translated text (getArticleSegments)")
        })?;
        let mut texts = std::collections::HashMap::new();
        for (id, text) in segments {
            let text = text.as_str().ok_or_else(|| MethodError::invalid(format!("Segment {id} must be text")))?;
            texts.insert(id.clone(), text.to_owned());
        }
        let html = super::segments::rebuild(&body.html, &texts).map_err(MethodError::invalid)?;
        if html.len() > 524_288 {
            return Err(MethodError::invalid("The translated article is too large to keep"));
        }
        let html = html.as_str();
        // Rebuilt from the body's own tags, so every image stays; checked once more.
        let (expected, got) = (image_count(&body.html), image_count(html));
        if got < expected {
            return Err(MethodError::invalid(format!(
                "The translation drops {} of the source's {expected} image(s). Keep every <img> of the source content_html in place (translate only alt and caption text) and save again.",
                expected - got
            )));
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
            json!([body.article["id"], body.source, body.hash, language, title, html, time, time]),
        )?;
        super::ok_true()
    })
}

pub(super) fn set_article_stats(ctx: &Ctx, params: Value) -> R {
    with_schema(ctx, params, |ctx, params| {
        let db = Db::new(ctx, &resource(ctx, &params)?);
        let body = checked_canonical(&db, &params)?;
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
            json!([body.article["id"], body.source, body.hash, language, words, seconds, paragraphs, images, time, time]),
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

/// Deletes a summary or translation in one language, or the stats, of the article: for every
/// source, so a 0.6.x row cannot come back as the fallback.
pub(super) fn delete_article_insights(ctx: &Ctx, params: Value) -> R {
    with_schema(ctx, params, |ctx, params| {
        let db = Db::new(ctx, &resource(ctx, &params)?);
        let body = canonical(&db, &params)?;
        let kind = str_param(&params, "kind")?;
        let (sql, key) = match kind {
            "summary" | "translation" => (
                if kind == "summary" {
                    "DELETE FROM article_summaries WHERE article_id = ? AND language = ?"
                } else {
                    "DELETE FROM article_translations WHERE article_id = ? AND language = ?"
                },
                json!([body.article["id"], language_tag(str_param(&params, "language")?)?]),
            ),
            "stats" => {
                if params.get("language").is_some_and(|language| !language.is_null()) {
                    return Err(MethodError::invalid("Stats are not per language"));
                }
                ("DELETE FROM article_stats WHERE article_id = ?", json!([body.article["id"]]))
            }
            _ => return Err(MethodError::invalid("Select summary, translation or stats")),
        };
        db.execute(sql, key)?;
        super::ok_true()
    })
}
