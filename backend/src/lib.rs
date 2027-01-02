//! `@rightplace/rss-feed` methods in Rust (profile `portable-wasm-v1`,
//! desktop-design.md §21).
//!
//! A port of the TypeScript methods in `../src/methods/` and
//! `../src/lib/fetch-feed.ts`. Every host access is the operation the
//! portable JavaScript path sent through `host-ctx.ts`, with the same
//! parameters: `dbQuery`, `dbExecute`, `dbBatch`, `dbMigrate`, `eventEmit`,
//! `http.request`, `parseRss` and `remoteMedia.*`. The SQL is the SQL the
//! TypeScript entity layer generated. The params and result shapes are the
//! signed schemas in `applet.json`, which Core checks on both sides.
//!
//! Intended differences from the portable JavaScript path, which had defects:
//! - `listArticles` honours `offset` (the JavaScript entity `find` ignored it).
//! - `listArticles` with `search` runs the LIKE query (the JavaScript path
//!   called an entity `raw` builder that the portable context does not have).
//! - The seven agent methods that answered `not_implemented` are implemented
//!   (agent.rs), and feeds are refreshed by the method schedule `refresh-due`
//!   instead of the page's per-row cron, which passed the wrong arguments and
//!   ran only while the page was open.

mod agent;
mod approval;
mod lock;
mod reader;
mod segments;
mod schema;

mod insights;
use insights::{
    delete_article_insights, fetch_reader_content, get_article_content, get_article_insights, get_article_segments, get_reader_content,
    set_article_stats, set_article_summary, set_article_translation, set_reader_content,
};

use approval::check_approval;
use rp_applet_guest::{Ctx, MethodError};
use serde_json::{json, Map, Value};

rp_applet_guest::methods! {
    getResourceContext => get_resource_context,
    health => health,
    initResource => init_resource,
    onResourceCreated => on_resource_created,
    addFeed => add_feed,
    listFeeds => list_feeds,
    updateFeed => update_feed,
    removeFeed => remove_feed,
    setMuted => set_muted,
    fetchFeed => fetch_feed,
    fetchAll => fetch_all,
    listArticles => list_articles,
    getArticle => get_article,
    getArticleContent => get_article_content,
    getArticleSegments => get_article_segments,
    getArticleInsights => get_article_insights,
    setArticleSummary => set_article_summary,
    setArticleTranslation => set_article_translation,
    setArticleStats => set_article_stats,
    deleteArticleInsights => delete_article_insights,
    fetchReaderContent => fetch_reader_content,
    getReaderContent => get_reader_content,
    setReaderContent => set_reader_content,
    markRead => mark_read,
    markStarred => mark_starred,
    markAllRead => mark_all_read,
    listCategories => list_categories,
    createCategory => create_category,
    updateCategory => update_category,
    deleteCategory => delete_category,
    listTags => list_tags,
    listTagsWithCount => list_tags_with_count,
    listArticlesByTag => list_articles_by_tag,
    listArticleTags => list_article_tags,
    tagArticle => tag_article,
    untagArticle => untag_article,
    updateTag => update_tag,
    deleteTag => delete_tag,
    checkApproval => check_approval,
    searchArticles => search_articles,
    unreadDigest => unread_digest,
    bulkMarkRead => bulk_mark_read,
    bulkTag => bulk_tag,
    feedHealth => feed_health,
    importOpml => import_opml,
    exportOpml => export_opml,
    refreshDue => refresh_due,
}

const APPLET_ID: &str = "@rightplace/rss-feed";
const FEED_DB: &str = "feed.db";
pub(crate) const FEED_BOOLS: &[&str] = &["is_muted"];
pub(crate) const ARTICLE_BOOLS: &[&str] = &["is_read", "is_starred"];

pub(crate) type R = Result<Value, MethodError>;

// ---------------------------------------------------------------------------
// Host access, mirroring host-ctx.ts.

pub(crate) fn now() -> i64 {
    rp_applet_guest::now_ms() as i64
}

/// The per-resource `feed.db`, as `ctx.projectDb({ resourceId, filename })`.
pub(crate) struct Db<'a> {
    ctx: &'a Ctx,
    resource_id: String,
}

impl<'a> Db<'a> {
    pub(crate) fn new(ctx: &'a Ctx, resource_id: &str) -> Self {
        Self { ctx, resource_id: resource_id.to_owned() }
    }

    pub(crate) fn query(&self, sql: &str, params: Value) -> Result<Vec<Value>, MethodError> {
        let rows = self.ctx.op(
            "dbQuery",
            json!({ "appletId": APPLET_ID, "resourceId": self.resource_id, "filename": FEED_DB, "sql": sql, "params": params }),
        )?;
        Ok(match rows {
            Value::Array(rows) => rows,
            _ => Vec::new(),
        })
    }

    pub(crate) fn execute(&self, sql: &str, params: Value) -> Result<Value, MethodError> {
        Ok(self.ctx.op(
            "dbExecute",
            json!({ "appletId": APPLET_ID, "resourceId": self.resource_id, "filename": FEED_DB, "sql": sql, "params": params }),
        )?)
    }

    fn batch(&self, statements: Vec<Value>) -> Result<(), MethodError> {
        self.ctx.op(
            "dbBatch",
            json!({ "appletId": APPLET_ID, "resourceId": self.resource_id, "filename": FEED_DB, "statements": statements }),
        )?;
        Ok(())
    }

    fn migrate(&self) -> Result<(), MethodError> {
        let migrations: Vec<Value> = schema::MIGRATIONS.iter().map(|(id, sql)| json!({ "id": id, "sql": sql })).collect();
        // L1: `schemaReady` (`index.node.ts`) and `ensurePromises` (`tags.ts`)
        // kept concurrent first calls from running `dbMigrate` together (its
        // `ALTER TABLE` raced: "duplicate column name"). The lock is per Resource.
        lock::with_lock(self.ctx, &format!("schema:{}", self.resource_id), || {
            self.ctx.op(
                "dbMigrate",
                json!({ "appletId": APPLET_ID, "resourceId": self.resource_id, "filename": FEED_DB, "migrations": migrations }),
            )?;
            Ok(())
        })
    }

    // Entity helpers, with the SQL the TypeScript entity layer generated.

    pub(crate) fn find(&self, table: &str, bools: &[&str], wheres: &[(&str, Value)], order_by: Option<&str>, limit_offset: Option<(i64, i64)>) -> Result<Vec<Value>, MethodError> {
        let mut sql = format!("SELECT * FROM {table}");
        if !wheres.is_empty() {
            let clauses: Vec<String> = wheres.iter().map(|(k, _)| format!("{k} = ?")).collect();
            sql.push_str(&format!(" WHERE {}", clauses.join(" AND ")));
        }
        if let Some(order) = order_by {
            sql.push_str(&format!(" ORDER BY {order}"));
        }
        let mut params: Vec<Value> = wheres.iter().map(|(_, v)| write_value(v)).collect();
        if let Some((limit, offset)) = limit_offset {
            sql.push_str(" LIMIT ? OFFSET ?");
            params.push(json!(limit));
            params.push(json!(offset));
        }
        Ok(self.query(&sql, Value::Array(params))?.into_iter().map(|row| coerce(row, bools)).collect())
    }

    pub(crate) fn find_by_id(&self, table: &str, bools: &[&str], id: &str) -> Result<Option<Value>, MethodError> {
        let rows = self.query(&format!("SELECT * FROM {table} WHERE id = ? LIMIT 1"), json!([id]))?;
        Ok(rows.into_iter().next().map(|row| coerce(row, bools)))
    }

    pub(crate) fn insert(&self, table: &str, row: &[(&str, Value)]) -> Result<(), MethodError> {
        let cols: Vec<&str> = row.iter().map(|(k, _)| *k).collect();
        let marks = vec!["?"; cols.len()].join(", ");
        let params: Vec<Value> = row.iter().map(|(_, v)| write_value(v)).collect();
        self.execute(&format!("INSERT INTO {table} ({}) VALUES ({marks})", cols.join(", ")), Value::Array(params))?;
        Ok(())
    }

    /// `entity.update`: the UPDATE, then the full row re-read.
    fn update(&self, table: &str, bools: &[&str], id: &str, patch: &[(&str, Value)]) -> Result<Value, MethodError> {
        let sets: Vec<String> = patch.iter().map(|(k, _)| format!("{k} = ?")).collect();
        let mut params: Vec<Value> = patch.iter().map(|(_, v)| write_value(v)).collect();
        params.push(json!(id));
        self.execute(&format!("UPDATE {table} SET {} WHERE id = ?", sets.join(", ")), Value::Array(params))?;
        Ok(match self.find_by_id(table, bools, id)? {
            Some(row) => row,
            None => {
                let mut row = Map::new();
                row.insert("id".into(), json!(id));
                for (k, v) in patch {
                    row.insert((*k).into(), v.clone());
                }
                Value::Object(row)
            }
        })
    }

    fn delete(&self, table: &str, id: &str) -> Result<(), MethodError> {
        self.execute(&format!("DELETE FROM {table} WHERE id = ?"), json!([id]))?;
        Ok(())
    }

    fn count(&self, table: &str, wheres: &[(&str, Value)]) -> Result<i64, MethodError> {
        let clauses: Vec<String> = wheres.iter().map(|(k, _)| format!("{k} = ?")).collect();
        let mut sql = format!("SELECT COUNT(*) AS n FROM {table}");
        if !clauses.is_empty() {
            sql.push_str(&format!(" WHERE {}", clauses.join(" AND ")));
        }
        let params: Vec<Value> = wheres.iter().map(|(_, v)| write_value(v)).collect();
        let rows = self.query(&sql, Value::Array(params))?;
        Ok(rows.first().and_then(|row| row["n"].as_i64()).unwrap_or(0))
    }
}

/// SQLite stores booleans as INTEGER 0/1.
/// Largest serialized size of one `dbBatch` chunk: under the op's 4 MiB
/// request limit with room for the envelope.
const BATCH_BYTES: usize = 3 << 20;

/// `entity.insert` as a `dbBatch` statement.
fn insert_statement(table: &str, row: &[(&str, Value)]) -> Value {
    let cols: Vec<&str> = row.iter().map(|(k, _)| *k).collect();
    let marks = vec!["?"; cols.len()].join(", ");
    let params: Vec<Value> = row.iter().map(|(_, v)| write_value(v)).collect();
    json!({ "sql": format!("INSERT INTO {table} ({}) VALUES ({marks})", cols.join(", ")), "params": params })
}

/// `last_error` of a feed whose first fetch has not finished (D13).
const ADDING_UNFINISHED: &str = "Adding the feed's articles did not finish. Refresh the feed to try again.";

fn write_value(value: &Value) -> Value {
    match value {
        Value::Bool(b) => json!(if *b { 1 } else { 0 }),
        other => other.clone(),
    }
}

/// Map 0/1 back to booleans for the schema's boolean fields.
fn coerce(mut row: Value, fields: &[&str]) -> Value {
    if let Value::Object(map) = &mut row {
        for field in fields {
            if let Some(value) = map.get_mut(*field) {
                let coerced = match value {
                    Value::Null | Value::Bool(_) => continue,
                    Value::Number(n) => n.as_i64() == Some(1),
                    Value::String(s) => s == "1" || s == "true",
                    _ => false,
                };
                *value = Value::Bool(coerced);
            }
        }
    }
    row
}

fn emit(ctx: &Ctx, name: &str, payload: Value) -> Result<(), MethodError> {
    ctx.op("eventEmit", json!({ "name": name, "payload": payload, "appletId": APPLET_ID, "manifestId": APPLET_ID }))?;
    Ok(())
}

/// A notice sent after the method's writes succeeded: a failure is logged and
/// the method still returns its result.
fn after_writes(ctx: &Ctx, what: &str, result: Result<(), MethodError>) {
    if let Err(error) = result {
        ctx.log(&format!("{what} notice not sent: {}", error.message));
    }
}

pub(crate) fn activity(ctx: &Ctx, resource_id: &str, title: String) -> Result<(), MethodError> {
    emit(ctx, "activity.log", json!({ "title": title, "severity": "info", "resourceId": resource_id }))
}

/// `ctx.sdk.http.request(url, { GET, UA, 30 s })`, then `parseRss`.
///
/// D11: the body crosses as one base64 string (`responseType: "base64"`,
/// `parseRss { base64 }`), about 1.3x the feed, instead of a JSON array of
/// numbers that cost many times the feed inside the invocation memory limit.
fn fetch_parsed(ctx: &Ctx, url: &str) -> Result<Value, MethodError> {
    let mut response = http_get(ctx, url, "base64")?;
    // An error page can carry a valid feed body (an address that is gone may
    // answer 404 with an Atom document titled "Not Found"): parsing it would
    // add an empty feed, or replace a feed's details, with no error shown.
    if let Some(status) = response["status"].as_i64().filter(|status| !(200..300).contains(status)) {
        return Err(MethodError::new(format!("The feed address answered HTTP {status}.")));
    }
    let encoded = match response.get_mut("body").map(Value::take) {
        Some(encoded @ Value::String(_)) => encoded,
        _ => json!(""),
    };
    drop(response);
    Ok(ctx.op("parseRss", json!({ "appletId": APPLET_ID, "base64": encoded }))?)
}

fn http_get(ctx: &Ctx, url: &str, response_type: &str) -> Result<Value, MethodError> {
    Ok(ctx.op(
        "http.request",
        json!({
            "url": url,
            "method": "GET",
            "headers": { "User-Agent": "RightPlace/1.0 (RSS Reader)" },
            "body": null,
            "timeout": 30_000,
            "responseType": response_type,
            "resourceId": null,
            "originProfileId": null,
            "maxResponseBytes": 8 * 1024 * 1024,
            "appletId": APPLET_ID,
            "manifestId": APPLET_ID,
        }),
    )?)
}

fn remote_media(ctx: &Ctx, operation: &str, owner_key: &str, urls: Option<&[String]>) -> Result<(), MethodError> {
    let mut params = json!({ "ownerKey": owner_key, "appletId": APPLET_ID, "manifestId": APPLET_ID });
    if let Some(urls) = urls {
        params["resourceType"] = json!("article");
        params["urls"] = json!(urls);
    }
    ctx.op(&format!("remoteMedia.{operation}"), params)?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Params.

fn str_param<'p>(params: &'p Value, key: &str) -> Result<&'p str, MethodError> {
    params.get(key).and_then(Value::as_str).ok_or_else(|| MethodError::invalid(format!("`{key}` is required")))
}

/// The selected Resource: Core already checked that `resourceId` in params
/// equals it.
fn resource(ctx: &Ctx, params: &Value) -> Result<String, MethodError> {
    params
        .get("resourceId")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .or_else(|| ctx.resource_id.clone())
        .ok_or_else(|| MethodError::invalid("`resourceId` is required"))
}

/// `index.portable.ts` applied the feed schema before every call.
fn ensure_schema(ctx: &Ctx, params: &Value) -> Result<(), MethodError> {
    let resource_id = params.get("resourceId").and_then(Value::as_str).map(str::to_owned).or_else(|| ctx.resource_id.clone());
    match resource_id {
        Some(id) if !id.is_empty() => Db::new(ctx, &id).migrate(),
        _ => Ok(()),
    }
}

/// Run `body` after the schema, as every portable call did.
fn with_schema(ctx: &Ctx, params: Value, body: impl FnOnce(&Ctx, Value) -> R) -> R {
    ensure_schema(ctx, &params)?;
    body(ctx, params)
}

fn ok_true() -> R {
    Ok(json!({ "ok": true }))
}

// ---------------------------------------------------------------------------
// Feeds (methods/feeds.ts, lib/fetch-feed.ts).

/// `<img src>` URLs with an http(s) scheme, in first-seen order
/// (lib/extract-images.ts).
pub fn extract_image_urls(html: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let lower = html.to_ascii_lowercase();
    let bytes = html.as_bytes();
    let mut at = 0;
    while let Some(found) = lower[at..].find("<img") {
        let start = at + found;
        let after = start + 4;
        // `<img\b`: the next character must not continue the tag name.
        if lower.as_bytes().get(after).is_some_and(|c| c.is_ascii_alphanumeric() || *c == b'_') {
            at = after;
            continue;
        }
        let end = lower[after..].find('>').map(|i| after + i).unwrap_or(lower.len());
        let tag = &lower[after..end];
        let mut search = 0;
        let mut url: Option<String> = None;
        while let Some(i) = tag[search..].find("src") {
            let pos = search + i;
            let boundary = pos == 0 || !tag.as_bytes()[pos - 1].is_ascii_alphanumeric() && tag.as_bytes()[pos - 1] != b'_';
            let mut j = pos + 3;
            let rest = tag.as_bytes();
            while j < rest.len() && rest[j].is_ascii_whitespace() {
                j += 1;
            }
            if boundary && j < rest.len() && rest[j] == b'=' {
                j += 1;
                while j < rest.len() && rest[j].is_ascii_whitespace() {
                    j += 1;
                }
                let base = after + j;
                let value = match bytes.get(base) {
                    Some(b'"') => html[base + 1..].find('"').map(|k| &html[base + 1..base + 1 + k]),
                    Some(b'\'') => html[base + 1..].find('\'').map(|k| &html[base + 1..base + 1 + k]),
                    Some(_) => {
                        let len = html[base..].find(|c: char| c.is_whitespace() || c == '>').unwrap_or(html.len() - base);
                        Some(&html[base..base + len])
                    }
                    None => None,
                };
                url = value.filter(|v| !v.is_empty()).map(str::to_owned);
                break;
            }
            search = pos + 3;
        }
        if let Some(url) = url {
            let scheme = url.to_ascii_lowercase();
            if (scheme.starts_with("http://") || scheme.starts_with("https://")) && !out.contains(&url) {
                out.push(url);
            }
        }
        at = end.max(after);
    }
    out
}

fn opt_str(value: &Value, key: &str) -> Value {
    match value.get(key) {
        Some(Value::String(s)) => json!(s),
        Some(Value::Number(n)) => json!(n),
        _ => Value::Null,
    }
}

/// lib/fetch-feed.ts::fetchAndStoreArticles.
/// How many Reader extractions of new articles one method call may still do, and until when
/// (ms). A fetch keeps the publisher pages of its newest new articles; the rest fall back to
/// the RSS content until the Feed view fills them.
pub(crate) struct ReaderBudget {
    left: usize,
    until: i64,
}

/// Reader extractions per method call (fetchFeed, fetchAll, addFeed, a scheduled refresh).
const READER_PER_CALL: usize = 10;

impl ReaderBudget {
    pub(crate) fn for_ms(ms: i64) -> Self {
        Self { left: READER_PER_CALL, until: now() + ms }
    }
}

/// Keeps Reader extractions of new articles with a publisher address, newest first, within
/// the budget. A page that fails is skipped: the article falls back to its RSS content.
fn fill_reader(ctx: &Ctx, db: &Db, mut new: Vec<(String, i64)>, budget: &mut ReaderBudget) -> i64 {
    new.sort_by(|a, b| b.1.cmp(&a.1));
    let mut kept = 0;
    for (id, _) in new {
        if budget.left == 0 || now() > budget.until {
            break;
        }
        budget.left -= 1;
        if insights::extract_and_keep(ctx, db, &id).is_ok() {
            kept += 1;
        }
    }
    kept
}

pub(crate) fn fetch_and_store(ctx: &Ctx, resource_id: &str, feed_id: &str, budget: &mut ReaderBudget) -> R {
    store_fetched(ctx, resource_id, feed_id, None, budget)
}

/// `fetch_and_store` with the feed already fetched and parsed by the caller
/// (addFeed): one download and one parse per call keeps a large feed within
/// the invocation memory limit (D11).
fn store_fetched(ctx: &Ctx, resource_id: &str, feed_id: &str, fetched: Option<Value>, budget: &mut ReaderBudget) -> R {
    let db = Db::new(ctx, resource_id);
    let Some(feed) = db.find_by_id("feeds", FEED_BOOLS, feed_id)? else {
        return Ok(json!({ "inserted": 0, "failed": "feed not found" }));
    };
    let url = feed["url"].as_str().unwrap_or_default().to_owned();
    let mut fetched = fetched;
    let attempt = (|| -> R {
        let parsed = match fetched.take() {
            Some(parsed) => parsed,
            None => fetch_parsed(ctx, &url)?,
        };
        let fetched_at = now();
        // D13: one read of the feed's GUIDs, then the new articles in dbBatch
        // chunks (one op each, not one per article). UNIQUE(feed_id, guid): a
        // duplicate is skipped, as before; entries without a GUID are inserted
        // every time, as before. Each chunk raises the feed's counts in the
        // same transaction, so a stopped call never leaves counts behind rows.
        let mut seen: std::collections::HashSet<String> = db
            .query("SELECT guid FROM articles WHERE feed_id = ? AND guid IS NOT NULL", json!([feed_id]))?
            .into_iter()
            .filter_map(|row| row["guid"].as_str().map(str::to_owned))
            .collect();
        let mut inserted = 0i64;
        let mut linked: Vec<(String, i64)> = Vec::new();
        let mut chunk: Vec<Value> = Vec::new();
        let mut chunk_media: Vec<(String, Vec<String>)> = Vec::new();
        let mut chunk_bytes = 0usize;
        let flush = |chunk: &mut Vec<Value>, chunk_media: &mut Vec<(String, Vec<String>)>, chunk_bytes: &mut usize| -> Result<(), MethodError> {
            if chunk.is_empty() {
                return Ok(());
            }
            let count = chunk.len() as i64;
            let mut statements = std::mem::take(chunk);
            statements.push(json!({
                "sql": "UPDATE feeds SET article_count = article_count + ?, unread_count = unread_count + ? WHERE id = ?",
                "params": [count, count, feed_id],
            }));
            db.batch(statements)?;
            for (id, urls) in chunk_media.drain(..) {
                if remote_media(ctx, "syncResource", &id, Some(&urls)).is_ok() {
                    let _ = remote_media(ctx, "prefetch", &id, Some(&urls));
                }
            }
            *chunk_bytes = 0;
            Ok(())
        };
        for entry in parsed["entries"].as_array().into_iter().flatten() {
            if let Some(guid) = entry["guid"].as_str() {
                if !seen.insert(guid.to_owned()) {
                    continue;
                }
            }
            let id = rp_applet_guest::uuid_v4();
            let row = [
                ("id", json!(id)),
                ("feed_id", json!(feed_id)),
                ("guid", opt_str(entry, "guid")),
                ("title", opt_str(entry, "title")),
                ("link", opt_str(entry, "link")),
                ("author", opt_str(entry, "author")),
                ("description", opt_str(entry, "description")),
                ("content_html", opt_str(entry, "contentHtml")),
                ("pub_date", entry.get("pubDate").filter(|v| v.is_number()).cloned().unwrap_or(Value::Null)),
                ("is_read", json!(false)),
                ("is_starred", json!(false)),
                ("fetched_at", json!(fetched_at)),
            ];
            let statement = insert_statement("articles", &row);
            let size = statement.to_string().len();
            if !chunk.is_empty() && chunk_bytes + size > BATCH_BYTES {
                flush(&mut chunk, &mut chunk_media, &mut chunk_bytes)?;
            }
            chunk.push(statement);
            chunk_bytes += size;
            inserted += 1;
            if entry["link"].as_str().is_some_and(|link| !link.is_empty()) {
                linked.push((id.clone(), entry["pubDate"].as_i64().unwrap_or(0)));
            }
            let urls = extract_image_urls(entry["contentHtml"].as_str().unwrap_or_default());
            if !urls.is_empty() {
                chunk_media.push((id, urls));
            }
        }
        flush(&mut chunk, &mut chunk_media, &mut chunk_bytes)?;
        db.update(
            "feeds",
            FEED_BOOLS,
            feed_id,
            &[
                ("last_fetched_at", json!(fetched_at)),
                ("last_error", Value::Null),
                ("updated_at", json!(fetched_at)),
            ],
        )?;
        let reader_kept = fill_reader(ctx, &db, linked, budget);
        if let Some(refreshed) = db.find_by_id("feeds", FEED_BOOLS, feed_id)? {
            let _ = emit(ctx, "@rightplace/rss-feed.feedUpdated", json!({ "feed": refreshed, "newCount": inserted }));
        }
        Ok(json!({ "inserted": inserted, "readerKept": reader_kept }))
    })();
    match attempt {
        Ok(value) => Ok(value),
        Err(error) => {
            let _ = db.update("feeds", FEED_BOOLS, feed_id, &[("last_error", json!(error.message)), ("updated_at", json!(now()))]);
            Ok(json!({ "inserted": 0, "failed": error.message }))
        }
    }
}

fn add_feed(ctx: &Ctx, params: Value) -> R {
    with_schema(ctx, params, |ctx, params| {
        let resource_id = resource(ctx, &params)?;
        let url = str_param(&params, "url")?.to_owned();
        let category_id = params.get("category_id").cloned().unwrap_or(Value::Null);
        let db = Db::new(ctx, &resource_id);
        if !db.find("feeds", FEED_BOOLS, &[("url", json!(url))], None, None)?.is_empty() {
            return Err(MethodError::new("FEED_ALREADY_EXISTS"));
        }
        let parsed = fetch_parsed(ctx, &url)?;
        let created = now();
        let id = rp_applet_guest::uuid_v4();
        let title = parsed["title"].as_str().filter(|t| !t.is_empty()).unwrap_or(&url).to_owned();
        let row = [
            ("id", json!(id)),
            ("title", json!(title)),
            ("url", json!(url)),
            ("site_url", opt_str(&parsed, "link")),
            ("description", opt_str(&parsed, "description")),
            ("favicon_data", Value::Null),
            ("category_id", category_id.clone()),
            ("fetch_interval_secs", json!(1800)),
            ("last_fetched_at", Value::Null),
            // Cleared when the articles are stored: a call stopped by its
            // deadline leaves a visible error, not a silent half-added feed (D13).
            ("last_error", json!(ADDING_UNFINISHED)),
            ("article_count", json!(0)),
            ("unread_count", json!(0)),
            ("is_muted", json!(false)),
            ("created_at", json!(created)),
            ("updated_at", json!(created)),
        ];
        if let Err(error) = db.insert("feeds", &row) {
            if error.message.contains("UNIQUE constraint failed") && error.message.contains("feeds.url") {
                return Err(MethodError::new("FEED_ALREADY_EXISTS"));
            }
            return Err(error);
        }
        store_fetched(ctx, &resource_id, &id, Some(parsed), &mut ReaderBudget::for_ms(METHOD_READER_MS))?;
        let feed = match db.find_by_id("feeds", FEED_BOOLS, &id)? {
            Some(feed) => feed,
            None => {
                let mut map = Map::new();
                for (k, v) in row {
                    map.insert(k.into(), v);
                }
                Value::Object(map)
            }
        };
        agent::ensure_refresh_schedule(ctx);
        // The feed and its articles are written: a refused notice is logged,
        // not returned as a failure (as fetchFeed does).
        after_writes(ctx, "feedAdded", emit(ctx, "@rightplace/rss-feed.feedAdded", json!({ "feed": feed })));
        after_writes(ctx, "activity", activity(ctx, &resource_id, format!("Subscribed to {}", feed["title"].as_str().unwrap_or_default())));
        Ok(feed)
    })
}

fn list_feeds(ctx: &Ctx, params: Value) -> R {
    with_schema(ctx, params, |ctx, params| {
        let db = Db::new(ctx, &resource(ctx, &params)?);
        // Opening the page lists feeds; that keeps the schedule registered.
        agent::ensure_refresh_schedule(ctx);
        Ok(Value::Array(db.find("feeds", FEED_BOOLS, &[], Some("title ASC"), None)?))
    })
}

fn update_feed(ctx: &Ctx, params: Value) -> R {
    with_schema(ctx, params, |ctx, params| {
        let resource_id = resource(ctx, &params)?;
        let feed_id = str_param(&params, "feed_id")?;
        let db = Db::new(ctx, &resource_id);
        let mut patch: Vec<(&str, Value)> = vec![("updated_at", json!(now()))];
        for key in ["title", "category_id", "fetch_interval_secs"] {
            if let Some(value) = params.get(key) {
                patch.push((key, value.clone()));
            }
        }
        db.update("feeds", FEED_BOOLS, feed_id, &patch)?;
        if let Some(refreshed) = db.find_by_id("feeds", FEED_BOOLS, feed_id)? {
            activity(ctx, &resource_id, format!("Updated {}", refreshed["title"].as_str().unwrap_or_default()))?;
        }
        ok_true()
    })
}

fn remove_feed(ctx: &Ctx, params: Value) -> R {
    with_schema(ctx, params, |ctx, params| {
        let resource_id = resource(ctx, &params)?;
        let feed_id = str_param(&params, "feed_id")?;
        let db = Db::new(ctx, &resource_id);
        let feed = db.find_by_id("feeds", FEED_BOOLS, feed_id)?;
        let article_ids: Vec<String> = db
            .query("SELECT id FROM articles WHERE feed_id = ?", json!([feed_id]))?
            .iter()
            .filter_map(|row| row["id"].as_str().map(str::to_owned))
            .collect();
        db.delete("feeds", feed_id)?;
        // Best effort: a media-cache miss never blocks removal.
        let _ = remote_media(ctx, "releaseResource", feed_id, None);
        for id in &article_ids {
            let _ = remote_media(ctx, "releaseResource", id, None);
        }
        if let Some(feed) = feed {
            activity(ctx, &resource_id, format!("Unsubscribed from {}", feed["title"].as_str().unwrap_or_default()))?;
        }
        ok_true()
    })
}

fn set_muted(ctx: &Ctx, params: Value) -> R {
    with_schema(ctx, params, |ctx, params| {
        let db = Db::new(ctx, &resource(ctx, &params)?);
        let muted = params.get("muted").and_then(Value::as_bool).ok_or_else(|| MethodError::invalid("`muted` is required"))?;
        db.update("feeds", FEED_BOOLS, str_param(&params, "feed_id")?, &[("is_muted", json!(muted)), ("updated_at", json!(now()))])?;
        ok_true()
    })
}

fn fetch_feed(ctx: &Ctx, params: Value) -> R {
    with_schema(ctx, params, |ctx, params| {
        fetch_and_store(ctx, &resource(ctx, &params)?, str_param(&params, "feed_id")?, &mut ReaderBudget::for_ms(METHOD_READER_MS))
    })
}

fn fetch_all(ctx: &Ctx, params: Value) -> R {
    with_schema(ctx, params, |ctx, params| {
        let resource_id = resource(ctx, &params)?;
        let feeds = Db::new(ctx, &resource_id).find("feeds", FEED_BOOLS, &[("is_muted", json!(false))], None, None)?;
        let mut fetched = 0;
        // One budget for the whole call: the feeds share the Reader extractions.
        let mut budget = ReaderBudget::for_ms(METHOD_READER_MS);
        for feed in feeds {
            if let Some(id) = feed["id"].as_str() {
                if fetch_and_store(ctx, &resource_id, id, &mut budget).is_ok() {
                    fetched += 1;
                }
            }
        }
        Ok(json!({ "feedsFetched": fetched }))
    })
}

// ---------------------------------------------------------------------------
// Articles (methods/articles.ts).

fn nullable_bool(params: &Value, key: &str) -> Option<bool> {
    params.get(key).and_then(Value::as_bool)
}

fn page(params: &Value) -> (i64, i64) {
    let limit = params.get("limit").and_then(Value::as_i64).unwrap_or(50);
    let offset = params.get("offset").and_then(Value::as_i64).unwrap_or(0);
    (limit, offset)
}

fn list_articles(ctx: &Ctx, params: Value) -> R {
    with_schema(ctx, params, |ctx, params| {
        let db = Db::new(ctx, &resource(ctx, &params)?);
        let (limit, offset) = page(&params);
        let feed_id = params.get("feed_id").and_then(Value::as_str);
        let is_read = nullable_bool(&params, "is_read");
        let is_starred = nullable_bool(&params, "is_starred");
        if let Some(search) = params.get("search").and_then(Value::as_str).filter(|s| !s.is_empty()) {
            let pat = format!("%{search}%");
            let mut conditions = vec!["(title LIKE ? OR description LIKE ? OR content_html LIKE ?)".to_owned()];
            let mut args = vec![json!(pat), json!(pat), json!(pat)];
            if let Some(feed_id) = feed_id {
                conditions.push("feed_id = ?".into());
                args.push(json!(feed_id));
            }
            if let Some(flag) = is_read {
                conditions.push("is_read = ?".into());
                args.push(json!(flag as i64));
            }
            if let Some(flag) = is_starred {
                conditions.push("is_starred = ?".into());
                args.push(json!(flag as i64));
            }
            args.push(json!(limit));
            args.push(json!(offset));
            let sql = format!("SELECT * FROM articles WHERE {} ORDER BY pub_date DESC LIMIT ? OFFSET ?", conditions.join(" AND "));
            let rows = db.query(&sql, Value::Array(args))?;
            let rows = rows.into_iter().map(|row| coerce(row, ARTICLE_BOOLS)).collect();
            return with_list_summaries(&db, &params, rows);
        }
        let mut wheres: Vec<(&str, Value)> = Vec::new();
        if let Some(feed_id) = feed_id {
            wheres.push(("feed_id", json!(feed_id)));
        }
        if let Some(flag) = is_read {
            wheres.push(("is_read", json!(flag)));
        }
        if let Some(flag) = is_starred {
            wheres.push(("is_starred", json!(flag)));
        }
        let rows = db.find("articles", ARTICLE_BOOLS, &wheres, Some("pub_date DESC"), Some((limit, offset)))?;
        with_list_summaries(&db, &params, rows)
    })
}

/// Adds each row's saved summary and translated title when the caller names a `preferred_language`.
/// and each row's Reader preview when it asks for `reader_preview` (the Feed view).
/// How long a method call may spend on Reader extractions after it starts (ms).
const METHOD_READER_MS: i64 = 45_000;

fn with_list_summaries(db: &Db, params: &Value, rows: Vec<Value>) -> R {
    let rows = match insights::list_preferred_language(params)? {
        Some(language) => insights::attach_summaries(db, rows, &language)?,
        None => rows,
    };
    let rows = if params.get("reader_preview").and_then(Value::as_bool) == Some(true) {
        insights::attach_reader_preview(db, rows)?
    } else {
        rows
    };
    Ok(Value::Array(rows))
}

fn list_articles_by_tag(ctx: &Ctx, params: Value) -> R {
    with_schema(ctx, params, |ctx, params| {
        let db = Db::new(ctx, &resource(ctx, &params)?);
        let (limit, offset) = page(&params);
        let mut conditions = vec!["at.tag_id = ?".to_owned()];
        let mut args = vec![json!(str_param(&params, "tag_id")?)];
        if let Some(flag) = nullable_bool(&params, "is_read") {
            conditions.push("a.is_read = ?".into());
            args.push(json!(flag as i64));
        }
        if let Some(flag) = nullable_bool(&params, "is_starred") {
            conditions.push("a.is_starred = ?".into());
            args.push(json!(flag as i64));
        }
        if let Some(search) = params.get("search").and_then(Value::as_str).filter(|s| !s.is_empty()) {
            conditions.push("(a.title LIKE ? OR a.description LIKE ? OR a.content_html LIKE ?)".into());
            let pat = format!("%{search}%");
            args.extend([json!(pat), json!(pat), json!(pat)]);
        }
        args.push(json!(limit));
        args.push(json!(offset));
        let sql = format!(
            "SELECT a.*\n         FROM articles a\n         JOIN article_tags at ON at.article_id = a.id\n        WHERE {}\n        ORDER BY a.pub_date DESC\n        LIMIT ? OFFSET ?",
            conditions.join(" AND ")
        );
        let rows = db.query(&sql, Value::Array(args))?;
        let rows = rows.into_iter().map(|row| coerce(row, ARTICLE_BOOLS)).collect();
        with_list_summaries(&db, &params, rows)
    })
}

fn get_article(ctx: &Ctx, params: Value) -> R {
    with_schema(ctx, params, |ctx, params| {
        let db = Db::new(ctx, &resource(ctx, &params)?);
        Ok(db.find_by_id("articles", ARTICLE_BOOLS, str_param(&params, "article_id")?)?.unwrap_or(Value::Null))
    })
}

pub(crate) fn recount_unread(db: &Db, feed_ids: &[String]) -> Result<(), MethodError> {
    for feed_id in feed_ids {
        let unread = db.count("articles", &[("feed_id", json!(feed_id)), ("is_read", json!(false))])?;
        db.execute("UPDATE feeds SET unread_count = ?, updated_at = ? WHERE id = ?", json!([unread, now(), feed_id]))?;
    }
    Ok(())
}

pub(crate) fn string_list(params: &Value, key: &str) -> Vec<String> {
    params.get(key).and_then(Value::as_array).into_iter().flatten().filter_map(|v| v.as_str().map(str::to_owned)).collect()
}

fn mark_read(ctx: &Ctx, params: Value) -> R {
    with_schema(ctx, params, |ctx, params| {
        let db = Db::new(ctx, &resource(ctx, &params)?);
        let ids = string_list(&params, "article_ids");
        let flag = params.get("is_read").and_then(Value::as_bool).unwrap_or(false) as i64;
        db.batch(ids.iter().map(|id| json!({ "sql": "UPDATE articles SET is_read = ? WHERE id = ?", "params": [flag, id] })).collect())?;
        let marks = vec!["?"; ids.len()].join(", ");
        let feed_ids: Vec<String> = db
            .query(&format!("SELECT DISTINCT feed_id FROM articles WHERE id IN ({marks})"), json!(ids))?
            .iter()
            .filter_map(|row| row["feed_id"].as_str().map(str::to_owned))
            .collect();
        recount_unread(&db, &feed_ids)?;
        ok_true()
    })
}

fn mark_starred(ctx: &Ctx, params: Value) -> R {
    with_schema(ctx, params, |ctx, params| {
        let db = Db::new(ctx, &resource(ctx, &params)?);
        let starred = params.get("is_starred").and_then(Value::as_bool).unwrap_or(false);
        let updated = db.update("articles", ARTICLE_BOOLS, str_param(&params, "article_id")?, &[("is_starred", json!(starred))])?;
        if starred {
            after_writes(ctx, "articleStarred", emit(ctx, "@rightplace/rss-feed.articleStarred", json!({ "article": updated })));
        }
        ok_true()
    })
}

fn mark_all_read(ctx: &Ctx, params: Value) -> R {
    with_schema(ctx, params, |ctx, params| {
        let db = Db::new(ctx, &resource(ctx, &params)?);
        match params.get("feed_id").and_then(Value::as_str) {
            Some(feed_id) => {
                db.execute("UPDATE articles SET is_read = 1 WHERE feed_id = ? AND is_read = 0", json!([feed_id]))?;
                db.execute("UPDATE feeds SET unread_count = 0, updated_at = ? WHERE id = ?", json!([now(), feed_id]))?;
            }
            None => {
                db.execute("UPDATE articles SET is_read = 1 WHERE is_read = 0", json!([]))?;
                db.execute("UPDATE feeds SET unread_count = 0, updated_at = ?", json!([now()]))?;
            }
        }
        ok_true()
    })
}

// ---------------------------------------------------------------------------
// Categories (methods/categories.ts).

fn list_categories(ctx: &Ctx, params: Value) -> R {
    with_schema(ctx, params, |ctx, params| {
        Ok(Value::Array(Db::new(ctx, &resource(ctx, &params)?).find("categories", &[], &[], Some("sort_order ASC"), None)?))
    })
}

fn create_category(ctx: &Ctx, params: Value) -> R {
    with_schema(ctx, params, |ctx, params| {
        let db = Db::new(ctx, &resource(ctx, &params)?);
        let row = [
            ("id", json!(rp_applet_guest::uuid_v4())),
            ("name", json!(str_param(&params, "name")?)),
            ("sort_order", json!(params.get("sort_order").and_then(Value::as_i64).unwrap_or(0))),
            ("created_at", json!(now())),
        ];
        db.insert("categories", &row)?;
        Ok(Value::Object(row.into_iter().map(|(k, v)| (k.to_owned(), v)).collect()))
    })
}

fn update_category(ctx: &Ctx, params: Value) -> R {
    with_schema(ctx, params, |ctx, params| {
        let db = Db::new(ctx, &resource(ctx, &params)?);
        let patch: Vec<(&str, Value)> = ["name", "sort_order"].into_iter().filter_map(|k| params.get(k).map(|v| (k, v.clone()))).collect();
        if !patch.is_empty() {
            db.update("categories", &[], str_param(&params, "id")?, &patch)?;
        }
        ok_true()
    })
}

fn delete_category(ctx: &Ctx, params: Value) -> R {
    with_schema(ctx, params, |ctx, params| {
        Db::new(ctx, &resource(ctx, &params)?).delete("categories", str_param(&params, "id")?)?;
        ok_true()
    })
}

// ---------------------------------------------------------------------------
// Tags (methods/tags.ts).

fn list_tags(ctx: &Ctx, params: Value) -> R {
    with_schema(ctx, params, |ctx, params| {
        Ok(Value::Array(Db::new(ctx, &resource(ctx, &params)?).find("tags", &[], &[], Some("name ASC"), None)?))
    })
}

fn list_tags_with_count(ctx: &Ctx, params: Value) -> R {
    with_schema(ctx, params, |ctx, params| {
        let rows = Db::new(ctx, &resource(ctx, &params)?).query(
            "SELECT t.id AS id, t.name AS name, t.color AS color,\n              COUNT(at.article_id) AS article_count\n         FROM tags t\n         JOIN article_tags at ON at.tag_id = t.id\n        GROUP BY t.id\n       HAVING article_count > 0\n        ORDER BY t.name ASC",
            json!([]),
        )?;
        Ok(Value::Array(rows))
    })
}

fn list_article_tags(ctx: &Ctx, params: Value) -> R {
    with_schema(ctx, params, |ctx, params| {
        let rows = Db::new(ctx, &resource(ctx, &params)?).query(
            "SELECT t.id AS id, t.name AS name, t.color AS color\n         FROM article_tags at\n         JOIN tags t ON t.id = at.tag_id\n        WHERE at.article_id = ?\n        ORDER BY t.name ASC",
            json!([str_param(&params, "article_id")?]),
        )?;
        Ok(Value::Array(rows))
    })
}

fn tag_article(ctx: &Ctx, params: Value) -> R {
    with_schema(ctx, params, |ctx, params| {
        let db = Db::new(ctx, &resource(ctx, &params)?);
        let name = str_param(&params, "tag_name")?;
        let color = params.get("color").filter(|v| !v.is_null()).cloned();
        let existing = db.find("tags", &[], &[("name", json!(name))], None, None)?;
        let tag_id = match existing.first().and_then(|tag| tag["id"].as_str()) {
            Some(id) => {
                if let Some(color) = &color {
                    db.execute("UPDATE tags SET color = ? WHERE id = ?", json!([color, id]))?;
                }
                id.to_owned()
            }
            None => {
                let id = rp_applet_guest::uuid_v4();
                db.insert("tags", &[("id", json!(id)), ("name", json!(name)), ("color", color.unwrap_or(Value::Null))])?;
                id
            }
        };
        db.execute("INSERT OR IGNORE INTO article_tags (article_id, tag_id) VALUES (?, ?)", json!([str_param(&params, "article_id")?, tag_id]))?;
        Ok(json!({ "tag_id": tag_id }))
    })
}

fn update_tag(ctx: &Ctx, params: Value) -> R {
    with_schema(ctx, params, |ctx, params| {
        let mut sets = Vec::new();
        let mut args = Vec::new();
        for key in ["name", "color"] {
            if let Some(value) = params.get(key) {
                sets.push(format!("{key} = ?"));
                args.push(value.clone());
            }
        }
        if sets.is_empty() {
            return ok_true();
        }
        args.push(json!(str_param(&params, "tag_id")?));
        Db::new(ctx, &resource(ctx, &params)?).execute(&format!("UPDATE tags SET {} WHERE id = ?", sets.join(", ")), Value::Array(args))?;
        ok_true()
    })
}

fn delete_tag(ctx: &Ctx, params: Value) -> R {
    with_schema(ctx, params, |ctx, params| {
        Db::new(ctx, &resource(ctx, &params)?).execute("DELETE FROM tags WHERE id = ?", json!([str_param(&params, "tag_id")?]))?;
        ok_true()
    })
}

fn untag_article(ctx: &Ctx, params: Value) -> R {
    with_schema(ctx, params, |ctx, params| {
        Db::new(ctx, &resource(ctx, &params)?).execute(
            "DELETE FROM article_tags WHERE article_id = ? AND tag_id = ?",
            json!([str_param(&params, "article_id")?, str_param(&params, "tag_id")?]),
        )?;
        ok_true()
    })
}

// ---------------------------------------------------------------------------
// Lifecycle and context (methods/init.ts, health.ts, getResourceContext.ts).

fn init_resource(ctx: &Ctx, params: Value) -> R {
    // A global method: the schema goes to the Resource named in params.
    Db::new(ctx, str_param(&params, "resourceId")?).migrate()?;
    Ok(json!({ "initialized": true }))
}

/// The `resource-created` trigger (applet.json `portable.triggers`): the new
/// Resource's schema and one activity entry, with no page open.
fn on_resource_created(ctx: &Ctx, params: Value) -> R {
    let resource_id = str_param(&params, "resourceId")?.to_owned();
    init_resource(ctx, params)?;
    activity(ctx, &resource_id, "RSS resource initialized".to_owned())?;
    Ok(json!({ "initialized": true }))
}

fn health(ctx: &Ctx, _: Value) -> R {
    // The portable script had no `process`, so it reported pid 0 and
    // "unknown"; the same values are kept.
    let applet = if ctx.applet_id.is_empty() { APPLET_ID.to_owned() } else { ctx.applet_id.clone() };
    Ok(json!({ "ok": true, "appletId": applet, "pid": 0, "nodeVersion": "unknown", "serverTs": now() }))
}

fn get_resource_context(ctx: &Ctx, params: Value) -> R {
    with_schema(ctx, params, |ctx, params| {
        let resource_id = resource(ctx, &params)?;
        let db = Db::new(ctx, &resource_id);
        let feeds = db.find("feeds", FEED_BOOLS, &[], Some("title ASC"), None)?;
        let articles = db.find("articles", ARTICLE_BOOLS, &[], None, None)?;
        let unread = articles.iter().filter(|a| a["is_read"] != Value::Bool(true)).count();
        let mut per_feed: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
        for article in &articles {
            *per_feed.entry(article["feed_id"].as_str().unwrap_or_default().to_owned()).or_default() += 1;
        }
        let mut lines = vec![
            "# RSS Feed".to_owned(),
            String::new(),
            format!("- **Resource:** `{resource_id}`"),
            format!("- **Feeds:** {}", feeds.len()),
            format!("- **Articles:** {} ({unread} unread)", articles.len()),
            String::new(),
        ];
        if feeds.is_empty() {
            lines.push("_(no feeds added)_".into());
        } else {
            lines.push("## Feeds".into());
            lines.push(String::new());
            lines.push("| title | articles | muted | url |".into());
            lines.push("|---|---|---|---|".into());
            for feed in &feeds {
                let count = per_feed.get(feed["id"].as_str().unwrap_or_default()).copied().unwrap_or(0);
                // The TypeScript read a `muted` field the row does not have,
                // so the column was always empty; kept as it was.
                let title = feed["title"].as_str().filter(|t| !t.is_empty()).unwrap_or("(untitled)").replace('|', "\\|").replace('\n', " ");
                let url = feed["url"].as_str().unwrap_or_default().replace('|', "\\|");
                lines.push(format!("| {title} | {count} |  | {url} |"));
            }
        }
        Ok(json!({ "markdown": lines.join("\n") + "\n" }))
    })
}

// ---------------------------------------------------------------------------
// Agent methods and the refresh schedule (agent.rs), each after the schema.

fn search_articles(ctx: &Ctx, params: Value) -> R {
    with_schema(ctx, params, agent::search_articles)
}
fn unread_digest(ctx: &Ctx, params: Value) -> R {
    with_schema(ctx, params, agent::unread_digest)
}
fn bulk_mark_read(ctx: &Ctx, params: Value) -> R {
    with_schema(ctx, params, agent::bulk_mark_read)
}
fn bulk_tag(ctx: &Ctx, params: Value) -> R {
    with_schema(ctx, params, agent::bulk_tag)
}
fn feed_health(ctx: &Ctx, params: Value) -> R {
    with_schema(ctx, params, agent::feed_health)
}
fn import_opml(ctx: &Ctx, params: Value) -> R {
    with_schema(ctx, params, |ctx, params| {
        let out = agent::import_opml(ctx, params)?;
        agent::ensure_refresh_schedule(ctx);
        Ok(out)
    })
}
fn export_opml(ctx: &Ctx, params: Value) -> R {
    with_schema(ctx, params, agent::export_opml)
}
fn refresh_due(ctx: &Ctx, params: Value) -> R {
    with_schema(ctx, params, agent::refresh_due)
}

#[cfg(test)]
mod tests {
    use super::*;
    use rp_applet_guest::testing;
    use std::cell::RefCell;
    use std::rc::Rc;

    #[test]
    fn image_urls_match_the_typescript_extractor() {
        let html = r#"<p><IMG class="x" SRC="https://a/1.png"><img src='http://b/2.jpg'/><img data-src="https://no"><img src=https://c/3.gif alt=x><img src="/rel.png"><img src="https://a/1.png"><imgx src="https://no2"></p>"#;
        // `\bsrc` also matches inside `data-src`, as in the TypeScript regex.
        assert_eq!(extract_image_urls(html), vec!["https://a/1.png", "http://b/2.jpg", "https://no", "https://c/3.gif"]);
        assert!(extract_image_urls("").is_empty());
    }

    #[test]
    fn every_declared_method_is_exported() {
        let manifest: Value = serde_json::from_str(include_str!("../../applet.json")).unwrap();
        let mut declared: Vec<String> = manifest["methods"]
            .as_array()
            .unwrap()
            .iter()
            .map(|m| m["name"].as_str().unwrap().trim_start_matches("@rightplace/rss-feed.").to_owned())
            .collect();
        let mut exported: Vec<String> = RP_METHOD_VERBS.iter().map(|v| (*v).to_owned()).collect();
        declared.sort();
        exported.sort();
        assert_eq!(declared, exported);
    }

    #[test]
    fn a_created_resource_gets_its_schema_and_one_activity() {
        let calls: Rc<RefCell<Vec<(String, Value)>>> = Rc::default();
        let seen = calls.clone();
        testing::set_op_handler(move |name, params| {
            seen.borrow_mut().push((name.to_owned(), params.clone()));
            Ok(match name {
                "lock.acquire" => json!({ "lockRef": "L1" }),
                _ => json!(null),
            })
        });
        let ctx = Ctx { applet_id: APPLET_ID.into(), resource_id: Some("r1".into()) };
        let out = on_resource_created(&ctx, json!({ "resourceId": "r1", "resourceType": "rss_feed" })).unwrap();
        assert_eq!(out, json!({ "initialized": true }));
        let calls = calls.borrow();
        assert!(calls.iter().any(|(name, _)| name == "dbMigrate"));
        let logged: Vec<&Value> = calls.iter().filter(|(_, params)| params.to_string().contains("RSS resource initialized")).map(|(_, p)| p).collect();
        assert_eq!(logged.len(), 1);
    }

    #[test]
    fn list_articles_coerces_booleans_and_pages() {
        let calls: Rc<RefCell<Vec<(String, Value)>>> = Rc::default();
        let seen = calls.clone();
        testing::set_op_handler(move |name, params| {
            seen.borrow_mut().push((name.to_owned(), params.clone()));
            Ok(match name {
                "dbQuery" => json!([{ "id": "a1", "is_read": 1, "is_starred": 0 }]),
                _ => json!(null),
            })
        });
        let ctx = Ctx { applet_id: APPLET_ID.into(), resource_id: Some("r1".into()) };
        let out = list_articles(&ctx, json!({ "resourceId": "r1", "feed_id": "f1", "is_read": false, "is_starred": null, "search": null, "offset": 10, "limit": 5 })).unwrap();
        assert_eq!(out, json!([{ "id": "a1", "is_read": true, "is_starred": false }]));
        let calls = calls.borrow();
        // The schema step is wrapped in the per-Resource lock (L1).
        let names: Vec<&str> = calls.iter().map(|(n, _)| n.as_str()).collect();
        assert_eq!(names, ["lock.acquire", "dbMigrate", "lock.release", "dbQuery"]);
        assert_eq!(calls[0].1, json!({ "key": "schema:r1" }));
        assert_eq!(calls[3].1["sql"], "SELECT * FROM articles WHERE feed_id = ? AND is_read = ? ORDER BY pub_date DESC LIMIT ? OFFSET ?");
        assert_eq!(calls[3].1["params"], json!(["f1", 0, 5, 10]));
    }

    fn summary_world(summaries: Value) -> Rc<RefCell<Vec<(String, Value)>>> {
        translation_world(summaries, json!([]))
    }

    fn translation_world(summaries: Value, titles: Value) -> Rc<RefCell<Vec<(String, Value)>>> {
        let calls: Rc<RefCell<Vec<(String, Value)>>> = Rc::default();
        let seen = calls.clone();
        testing::set_op_handler(move |name, params| {
            seen.borrow_mut().push((name.to_owned(), params.clone()));
            Ok(match name {
                "dbQuery" if params["sql"].as_str().unwrap_or("").contains("article_summaries") => summaries.clone(),
                "dbQuery" if params["sql"].as_str().unwrap_or("").contains("article_translations") => titles.clone(),
                "dbQuery" => json!([
                    { "id": "a1", "link": "https://n.example/1", "title": "One", "content_html": "<p>1</p>", "is_read": 0, "is_starred": 0 },
                    { "id": "a2", "link": "https://n.example/2", "title": "Two", "content_html": "<p>2</p>", "is_read": 0, "is_starred": 0 },
                    { "id": "a3", "link": "https://n.example/3", "title": "Three", "content_html": "", "description": "d", "is_read": 0, "is_starred": 0 }
                ]),
                _ => json!(null),
            })
        });
        calls
    }

    fn row(id: &str, link: &str, title: &str, html: &str) -> Value {
        json!({ "id": id, "link": link, "title": title, "content_html": html })
    }

    #[test]
    fn list_summaries_prefer_matching_reader_then_rss() {
        let a1 = row("a1", "https://n.example/1", "One", "<p>1</p>");
        let a2 = row("a2", "https://n.example/2", "Two", "<p>2</p>");
        let summaries = json!([
            { "article_id": "a1", "source": "reader", "content_hash": insights::source_hash("reader", &a1), "summary": "D" },
            { "article_id": "a1", "source": "rss", "content_hash": insights::source_hash("rss", &a1), "summary": "R" },
            { "article_id": "a2", "source": "rss", "content_hash": "stale", "summary": "X" },
            { "article_id": "a2", "source": "reader", "content_hash": insights::source_hash("reader", &a2), "summary": "Y" }
        ]);
        let calls = summary_world(summaries);
        let ctx = Ctx { applet_id: APPLET_ID.into(), resource_id: Some("r1".into()) };
        let out = list_articles(&ctx, json!({ "resourceId": "r1", "feed_id": null, "is_read": null, "is_starred": null, "search": null, "preferred_language": "KO" })).unwrap();
        assert_eq!(out[0]["summary"], "D");
        assert_eq!(out[1]["summary"], "Y");
        assert_eq!(out[2]["summary"], Value::Null);
        let calls = calls.borrow();
        let query = calls.iter().find(|(n, p)| n == "dbQuery" && p["sql"].as_str().unwrap().contains("article_summaries")).unwrap();
        assert_eq!(query.1["params"], json!(["ko", "a1", "a2", "a3"]));
    }

    #[test]
    fn list_with_original_language_adds_no_summary() {
        let calls = summary_world(json!([]));
        let ctx = Ctx { applet_id: APPLET_ID.into(), resource_id: Some("r1".into()) };
        let out = list_articles(&ctx, json!({ "resourceId": "r1", "feed_id": null, "is_read": null, "is_starred": null, "search": null, "preferred_language": "original" })).unwrap();
        assert!(out[0].get("summary").is_none());
        assert!(!calls.borrow().iter().any(|(_, p)| p["sql"].as_str().unwrap_or("").contains("article_summaries")));
    }

    #[test]
    fn list_search_and_tag_attach_summaries() {
        let a1 = row("a1", "https://n.example/1", "One", "<p>1</p>");
        let summaries = json!([{ "article_id": "a1", "source": "rss", "content_hash": insights::source_hash("rss", &a1), "summary": "R" }]);
        let ctx = Ctx { applet_id: APPLET_ID.into(), resource_id: Some("r1".into()) };
        summary_world(summaries.clone());
        let out = list_articles(&ctx, json!({ "resourceId": "r1", "feed_id": null, "is_read": null, "is_starred": null, "search": "One", "preferred_language": "ko" })).unwrap();
        assert_eq!(out[0]["summary"], "R");
        summary_world(summaries);
        let out = list_articles_by_tag(&ctx, json!({ "resourceId": "r1", "tag_id": "t1", "preferred_language": "ko" })).unwrap();
        assert_eq!(out[0]["summary"], "R");
    }

    #[test]
    fn list_attaches_the_reader_preview_from_kept_content() {
        testing::set_op_handler(move |name, params| {
            Ok(match name {
                "dbQuery" if params["sql"].as_str().unwrap_or("").contains("article_reader_content") => json!([
                    { "article_id": "a1", "content_html": "<h1>T</h1><img src=\"https://e/hero.jpg\"><p><img alt=\"Jane Doe\" src=\"https://e/jane.jpg\">Text</p>" }
                ]),
                "dbQuery" => json!([
                    { "id": "a1", "author": "Jane Doe", "is_read": 0, "is_starred": 0 },
                    { "id": "a2", "author": "Jane Doe", "is_read": 0, "is_starred": 0 },
                    { "id": "a3", "author": null, "is_read": 0, "is_starred": 0 }
                ]),
                _ => json!(null),
            })
        });
        let ctx = Ctx { applet_id: APPLET_ID.into(), resource_id: Some("r1".into()) };
        let out = list_articles(&ctx, json!({ "resourceId": "r1", "feed_id": null, "is_read": null, "is_starred": null, "search": null, "reader_preview": true })).unwrap();
        assert_eq!(out[0]["author_image"], "https://e/jane.jpg");
        assert_eq!(out[0]["reader_image"], "https://e/hero.jpg");
        assert_eq!(out[0]["reader_excerpt"], "Text");
        assert_eq!(out[1]["reader_excerpt"], Value::Null);
        assert_eq!(out[1]["reader_image"], Value::Null);
        assert_eq!(out[1]["author_image"], Value::Null);
        assert_eq!(out[2]["author_image"], Value::Null);
        let plain = list_articles(&ctx, json!({ "resourceId": "r1", "feed_id": null, "is_read": null, "is_starred": null, "search": null })).unwrap();
        assert!(plain[0].get("author_image").is_none());
    }

    #[test]
    fn list_attaches_the_translated_title_of_the_current_content() {
        let a1 = row("a1", "https://n.example/1", "One", "<p>1</p>");
        let titles = json!([
            { "article_id": "a1", "source": "reader", "content_hash": insights::source_hash("reader", &a1), "title": "하나" },
            { "article_id": "a2", "source": "rss", "content_hash": "stale", "title": "옛 제목" }
        ]);
        translation_world(json!([]), titles);
        let ctx = Ctx { applet_id: APPLET_ID.into(), resource_id: Some("r1".into()) };
        let out = list_articles(&ctx, json!({ "resourceId": "r1", "feed_id": null, "is_read": null, "is_starred": null, "search": null, "preferred_language": "ko" })).unwrap();
        assert_eq!(out[0]["translated_title"], "하나");
        assert_eq!(out[1]["translated_title"], Value::Null);
        assert_eq!(out[0]["summary"], Value::Null);
    }

    /// A feed world whose entries have publisher addresses; `page_status` answers every page request.
    fn reader_fetch_world(feeds: usize, entries_per_feed: usize, page_status: i64) -> Rc<RefCell<Vec<(String, Value)>>> {
        let calls: Rc<RefCell<Vec<(String, Value)>>> = Rc::default();
        let seen = calls.clone();
        let entries: Vec<Value> = (0..entries_per_feed)
            .map(|i| json!({ "guid": format!("g{i}"), "title": format!("T{i}"), "link": format!("https://n.example/{i}"), "pubDate": i }))
            .collect();
        let page = format!(
            "<html><body><article><h1>Story</h1><p>{}</p><p>{}</p></article></body></html>",
            "A long first paragraph of article text, with commas, clauses and enough words to be real. ".repeat(3),
            "A second paragraph that also carries plenty of readable words, details, and commas. ".repeat(2),
        );
        testing::set_op_handler(move |name, params| {
            seen.borrow_mut().push((name.to_owned(), params.clone()));
            let sql = params["sql"].as_str().unwrap_or("");
            Ok(match name {
                "dbQuery" if sql.contains("SELECT guid") => json!([]),
                "dbQuery" if sql.contains("article_reader_content") => json!([]),
                "dbQuery" if sql.contains("FROM articles") => {
                    let id = params["params"][0].as_str().unwrap_or("a").to_owned();
                    json!([{ "id": id, "feed_id": "f0", "title": "T", "link": format!("https://n.example/{id}"), "content_html": "", "description": "d" }])
                }
                "dbQuery" if sql.contains("FROM feeds") => {
                    let all: Vec<Value> = (0..feeds).map(|f| json!({ "id": format!("f{f}"), "url": format!("https://x/feed{f}"), "is_muted": 0 })).collect();
                    match params["params"][0].as_str() {
                        Some(id) if id.starts_with('f') => json!([{ "id": id, "url": format!("https://x/{id}"), "is_muted": 0 }]),
                        _ => json!(all),
                    }
                }
                "http.request" if params["url"].as_str().unwrap_or("").starts_with("https://x/") => json!({ "status": 200, "body": "PHJzcy8+" }),
                "http.request" => json!({ "status": page_status, "body": if page_status == 200 { page.clone() } else { String::new() } }),
                "parseRss" => json!({ "title": "X", "entries": entries }),
                "lock.acquire" => json!({ "lockRef": "L1" }),
                _ => json!(null),
            })
        });
        calls
    }

    fn page_requests(calls: &Rc<RefCell<Vec<(String, Value)>>>) -> usize {
        calls.borrow().iter().filter(|(n, p)| n == "http.request" && p["url"].as_str().unwrap_or("").starts_with("https://n.example/")).count()
    }

    #[test]
    fn fetch_keeps_reader_content_for_at_most_ten_new_articles() {
        let calls = reader_fetch_world(1, 12, 200);
        let ctx = Ctx { applet_id: APPLET_ID.into(), resource_id: Some("r1".into()) };
        let out = fetch_feed(&ctx, json!({ "resourceId": "r1", "feed_id": "f0" })).unwrap();
        assert_eq!(out, json!({ "inserted": 12, "readerKept": 10 }));
        assert_eq!(page_requests(&calls), 10);
        let kept = calls.borrow().iter().filter(|(n, p)| n == "dbExecute" && p["sql"].as_str().unwrap_or("").contains("INSERT INTO article_reader_content")).count();
        assert_eq!(kept, 10);
        // Newest first: the oldest two entries (pubDate 0 and 1) are left for the Feed view.
        let calls = calls.borrow();
        let dates: std::collections::HashMap<String, i64> = calls
            .iter()
            .filter(|(n, _)| n == "dbBatch")
            .flat_map(|(_, p)| p["statements"].as_array().cloned().unwrap_or_default())
            .filter(|st| st["sql"].as_str().unwrap_or("").starts_with("INSERT INTO articles"))
            .map(|st| (st["params"][0].as_str().unwrap().to_owned(), st["params"][8].as_i64().unwrap()))
            .collect();
        assert_eq!(dates.len(), 12);
        let extracted: Vec<i64> = calls
            .iter()
            .filter(|(n, p)| n == "dbQuery" && p["sql"].as_str().unwrap_or("").contains("FROM articles"))
            .filter_map(|(_, p)| dates.get(p["params"][0].as_str().unwrap_or("")).copied())
            .collect();
        assert!(!extracted.is_empty());
        assert!(extracted.iter().all(|date| *date >= 2), "{extracted:?}");
    }

    #[test]
    fn fetch_ignores_a_publisher_refusal() {
        let calls = reader_fetch_world(1, 1, 403);
        let ctx = Ctx { applet_id: APPLET_ID.into(), resource_id: Some("r1".into()) };
        let out = fetch_feed(&ctx, json!({ "resourceId": "r1", "feed_id": "f0" })).unwrap();
        assert_eq!(out, json!({ "inserted": 1, "readerKept": 0 }));
        let errors = calls.borrow().iter().filter(|(n, p)| n == "dbExecute" && p.to_string().contains("publisher")).count();
        assert_eq!(errors, 0);
    }

    #[test]
    fn fetch_all_shares_one_budget() {
        let calls = reader_fetch_world(2, 8, 200);
        let ctx = Ctx { applet_id: APPLET_ID.into(), resource_id: Some("r1".into()) };
        let out = fetch_all(&ctx, json!({ "resourceId": "r1" })).unwrap();
        assert_eq!(out, json!({ "feedsFetched": 2 }));
        assert_eq!(page_requests(&calls), 10);
    }

    fn save_world(rss_html: &'static str) -> Rc<RefCell<Vec<(String, Value)>>> {
        let calls: Rc<RefCell<Vec<(String, Value)>>> = Rc::default();
        let seen = calls.clone();
        testing::set_op_handler(move |name, params| {
            seen.borrow_mut().push((name.to_owned(), params.clone()));
            Ok(match name {
                "dbQuery" if params["sql"].as_str().unwrap_or("").contains("FROM articles") => {
                    json!([{ "id": "a1", "feed_id": "f1", "title": "T", "link": "https://n.example/1", "content_html": rss_html }])
                }
                _ => json!(null),
            })
        });
        calls
    }

    const SAVE_SOURCE: &str = "<figure><img src=\"https://e/a.jpg\" alt=\"Plant\"></figure><p>Read <a href=\"https://e/r\">this</a>.</p>";

    fn save_hash() -> String {
        insights::body_hash("rss", &json!({ "link": "https://n.example/1", "title": "T", "content_html": SAVE_SOURCE }), SAVE_SOURCE)
    }

    fn translation_insert(calls: &Rc<RefCell<Vec<(String, Value)>>>) -> Option<Value> {
        calls.borrow().iter()
            .find(|(n, p)| n == "dbExecute" && p["sql"].as_str().unwrap_or("").contains("INSERT INTO article_translations"))
            .map(|(_, p)| p["params"].clone())
    }

    #[test]
    fn segments_of_the_canonical_body() {
        save_world(SAVE_SOURCE);
        let ctx = Ctx { applet_id: APPLET_ID.into(), resource_id: Some("r1".into()) };
        let out = insights::get_article_segments(&ctx, json!({ "resourceId": "r1", "article_id": "a1" })).unwrap();
        assert_eq!(out["content_hash"], save_hash());
        assert_eq!(out["segments"], json!([
            { "id": "s1", "kind": "paragraph", "text": "Read <1>this</1>." },
            { "id": "a1", "kind": "alt", "text": "Plant" }
        ]));
    }

    #[test]
    fn a_translation_is_saved_from_segments_never_from_html() {
        let calls = save_world(SAVE_SOURCE);
        let ctx = Ctx { applet_id: APPLET_ID.into(), resource_id: Some("r1".into()) };
        let base = json!({ "resourceId": "r1", "article_id": "a1", "content_hash": save_hash(), "language": "ko", "title": "제목" });
        let mut html = base.clone();
        html["content_html"] = json!("<p>안녕</p>");
        let err = insights::set_article_translation(&ctx, html).unwrap_err();
        assert!(err.message.contains("getArticleSegments"), "{}", err.message);
        let mut broken = base.clone();
        broken["segments"] = json!({ "s1": "이것을 읽으세요.", "a1": "발전소" });
        let err = insights::set_article_translation(&ctx, broken).unwrap_err();
        assert!(err.message.contains("s1") && err.message.contains("<1>"), "{}", err.message);
        assert!(translation_insert(&calls).is_none());
        let mut good = base;
        good["segments"] = json!({ "s1": "<1>이것</1>을 읽으세요.", "a1": "발전소" });
        insights::set_article_translation(&ctx, good).unwrap();
        let row = translation_insert(&calls).expect("saved");
        assert_eq!(row[5], "<figure><img src=\"https://e/a.jpg\" alt=\"발전소\"></figure><p><a href=\"https://e/r\">이것</a>을 읽으세요.</p>");
    }

    /// One article (`a1`, RSS text `<p>Feed</p>`), an optional kept Reader extraction made from it,
    /// and saved summaries; records every op call.
    fn canonical_world(reader_html: Option<&'static str>, summaries: Value) -> Rc<RefCell<Vec<(String, Value)>>> {
        let calls: Rc<RefCell<Vec<(String, Value)>>> = Rc::default();
        let seen = calls.clone();
        let article = json!({ "id": "a1", "feed_id": "f1", "title": "T", "link": "https://n.example/1", "content_html": "<p>Feed</p>" });
        let reader_hash = insights::source_hash("reader", &article);
        testing::set_op_handler(move |name, params| {
            seen.borrow_mut().push((name.to_owned(), params.clone()));
            let sql = params["sql"].as_str().unwrap_or("");
            Ok(match name {
                "dbQuery" if sql.contains("FROM articles") => json!([article.clone()]),
                "dbQuery" if sql.contains("article_reader_content") => match reader_html {
                    Some(html) => json!([{ "article_id": "a1", "content_hash": reader_hash.clone(), "title": "T", "language": "en", "content_html": html, "updated_at": 1 }]),
                    None => json!([]),
                },
                "dbQuery" if sql.contains("article_summaries") => summaries.clone(),
                "dbQuery" => json!([]),
                _ => json!(null),
            })
        });
        calls
    }

    fn a1() -> Value {
        json!({ "id": "a1", "feed_id": "f1", "title": "T", "link": "https://n.example/1", "content_html": "<p>Feed</p>" })
    }

    fn inserted_summary(calls: &Rc<RefCell<Vec<(String, Value)>>>) -> Value {
        calls.borrow().iter().find(|(n, p)| n == "dbExecute" && p["sql"].as_str().unwrap_or("").contains("INSERT INTO article_summaries"))
            .map(|(_, p)| p["params"].clone()).expect("summary insert")
    }

    #[test]
    fn content_is_the_reader_extraction_when_kept_else_the_rss_text() {
        let ctx = Ctx { applet_id: APPLET_ID.into(), resource_id: Some("r1".into()) };
        canonical_world(Some("<h1>T</h1><p>Full</p>"), json!([]));
        let out = insights::get_article_content(&ctx, json!({ "resourceId": "r1", "article_id": "a1", "source": "rss" })).unwrap();
        assert_eq!(out["source"], "reader");
        assert_eq!(out["content_html"], "<h1>T</h1><p>Full</p>");
        assert_eq!(out["content_hash"], insights::body_hash("reader", &a1(), "<h1>T</h1><p>Full</p>"));
        canonical_world(None, json!([]));
        let out = insights::get_article_content(&ctx, json!({ "resourceId": "r1", "article_id": "a1" })).unwrap();
        assert_eq!(out["source"], "rss");
        assert_eq!(out["content_html"], "<p>Feed</p>");
    }

    #[test]
    fn a_write_binds_to_the_canonical_body_whatever_source_is_named() {
        let ctx = Ctx { applet_id: APPLET_ID.into(), resource_id: Some("r1".into()) };
        let calls = canonical_world(Some("<p>Full</p>"), json!([]));
        let hash = insights::body_hash("reader", &a1(), "<p>Full</p>");
        insights::set_article_summary(&ctx, json!({ "resourceId": "r1", "article_id": "a1", "source": "rss", "content_hash": hash, "language": "ko", "summary": "요약" })).unwrap();
        let row = inserted_summary(&calls);
        assert_eq!(row[1], "reader");
        assert_eq!(row[2], hash);
        // The legacy identity hash (0.6.x) is not accepted for a new write.
        canonical_world(Some("<p>Full</p>"), json!([]));
        let legacy = insights::source_hash("reader", &a1());
        let err = insights::set_article_summary(&ctx, json!({ "resourceId": "r1", "article_id": "a1", "content_hash": legacy, "language": "ko", "summary": "요약" })).unwrap_err();
        assert!(err.message.contains("getArticleContent"), "{}", err.message);
    }

    #[test]
    fn insights_prefer_the_current_body_then_saved_0_6_rows() {
        let ctx = Ctx { applet_id: APPLET_ID.into(), resource_id: Some("r1".into()) };
        let current = insights::body_hash("reader", &a1(), "<p>Full</p>");
        let summaries = json!([
            { "source": "rss", "content_hash": insights::source_hash("rss", &a1()), "language": "ko", "summary": "옛 RSS", "updated_at": 1 },
            { "source": "rss", "content_hash": insights::source_hash("rss", &a1()), "language": "ja", "summary": "古い", "updated_at": 1 },
            { "source": "reader", "content_hash": current, "language": "ko", "summary": "새 본문", "updated_at": 2 },
            { "source": "reader", "content_hash": "stale", "language": "fr", "summary": "périmé", "updated_at": 1 }
        ]);
        canonical_world(Some("<p>Full</p>"), summaries);
        let out = insights::get_article_insights(&ctx, json!({ "resourceId": "r1", "article_id": "a1" })).unwrap();
        assert_eq!(out["source"], "reader");
        let by: Vec<(String, String, bool)> = out["summaries"].as_array().unwrap().iter()
            .map(|r| (r["language"].as_str().unwrap().to_owned(), r["summary"].as_str().unwrap().to_owned(), r["current"].as_bool().unwrap()))
            .collect();
        assert_eq!(by, vec![("ja".into(), "古い".into(), false), ("ko".into(), "새 본문".into(), true)]);
    }


    #[test]
    fn list_attaches_the_start_of_the_translation_when_there_is_no_summary() {
        let a1 = row("a1", "https://n.example/1", "One", "<p>1</p>");
        let titles = json!([
            { "article_id": "a1", "source": "rss", "content_hash": insights::source_hash("rss", &a1), "title": "하나",
              "content_html": "<h1>하나</h1><p>번역된 <a href=\"https://e\">본문</a>입니다.</p>" }
        ]);
        translation_world(json!([]), titles);
        let ctx = Ctx { applet_id: APPLET_ID.into(), resource_id: Some("r1".into()) };
        let out = list_articles(&ctx, json!({ "resourceId": "r1", "feed_id": null, "is_read": null, "is_starred": null, "search": null, "preferred_language": "ko" })).unwrap();
        assert_eq!(out[0]["summary"], Value::Null);
        assert_eq!(out[0]["translated_title"], "하나");
        assert_eq!(out[0]["translated_excerpt"], "번역된 본문입니다.");
        assert_eq!(out[1]["translated_excerpt"], Value::Null);
    }

    #[test]
    fn list_rejects_an_invalid_preferred_language() {
        summary_world(json!([]));
        let ctx = Ctx { applet_id: APPLET_ID.into(), resource_id: Some("r1".into()) };
        assert!(list_articles(&ctx, json!({ "resourceId": "r1", "feed_id": null, "is_read": null, "is_starred": null, "search": null, "preferred_language": "not a tag" })).is_err());
    }

    fn lock_world(fail_migrate: bool) -> Rc<RefCell<Vec<(String, Value)>>> {
        let calls: Rc<RefCell<Vec<(String, Value)>>> = Rc::default();
        let seen = calls.clone();
        testing::set_op_handler(move |name, params| {
            seen.borrow_mut().push((name.to_owned(), params.clone()));
            match name {
                "lock.acquire" => Ok(json!({ "lockRef": "L3" })),
                "dbMigrate" if fail_migrate => Err(("failed".into(), "duplicate column name".into())),
                "dbQuery" => Ok(json!([])),
                _ => Ok(json!(null)),
            }
        });
        calls
    }

    #[test]
    fn schema_lock_wraps_dbmigrate_for_tag_methods_and_init() {
        let ctx = Ctx { applet_id: APPLET_ID.into(), resource_id: Some("r1".into()) };
        for verb in ["listTags", "listTagsWithCount", "initResource"] {
            let calls = lock_world(false);
            let handler = RP_METHODS.iter().find(|(v, _)| *v == verb).unwrap().1;
            handler(&ctx, json!({ "resourceId": "r1" })).unwrap();
            let calls = calls.borrow();
            assert_eq!(&calls[..3].iter().map(|(n, _)| n.as_str()).collect::<Vec<_>>(), &["lock.acquire", "dbMigrate", "lock.release"], "{verb}");
            assert_eq!(calls[0].1, json!({ "key": "schema:r1" }), "{verb}");
            assert_eq!(calls[2].1, json!({ "lockRef": "L3" }), "{verb}");
        }
    }

    #[test]
    fn schema_lock_is_released_when_dbmigrate_fails() {
        let ctx = Ctx { applet_id: APPLET_ID.into(), resource_id: Some("r1".into()) };
        let calls = lock_world(true);
        let error = list_tags(&ctx, json!({ "resourceId": "r1" })).unwrap_err();
        assert_eq!(error.message, "duplicate column name");
        let names: Vec<String> = calls.borrow().iter().map(|(n, _)| n.clone()).collect();
        assert_eq!(names, ["lock.acquire", "dbMigrate", "lock.release"]);
    }

    /// `fetchReaderContent`: the first call reads the publisher's page once and keeps the
    /// extraction; once it is kept, `getArticleContent` (reader) returns it with no request.
    #[test]
    fn fetch_reader_content_reads_the_page_once_and_keeps_it() {
        let calls: Rc<RefCell<Vec<(String, Value)>>> = Rc::default();
        let kept: Rc<RefCell<Option<Value>>> = Rc::default();
        let (seen, store) = (calls.clone(), kept.clone());
        let page = format!(
            "<html lang=\"en\"><head><title>Story</title></head><body><article><h1>Story</h1><p>{}</p><p>{}</p></article></body></html>",
            "A long first paragraph of article text, with commas, clauses and enough words to be real. ".repeat(3),
            "A second paragraph that also carries plenty of readable words, details, and commas. ".repeat(2),
        );
        testing::set_op_handler(move |name, params| {
            seen.borrow_mut().push((name.to_owned(), params.clone()));
            let sql = params["sql"].as_str().unwrap_or("");
            Ok(match name {
                "dbQuery" if sql.contains("FROM articles") => json!([{ "id": "a1", "feed_id": "f1", "title": "Story", "link": "https://n.example/s/1", "content_html": "", "description": "short" }]),
                "dbQuery" if sql.contains("FROM article_reader_content") => match store.borrow().as_ref() {
                    Some(row) => json!([row]),
                    None => json!([]),
                },
                "dbExecute" if sql.contains("INSERT INTO article_reader_content") => {
                    *store.borrow_mut() = Some(json!({ "title": params["params"][2], "language": params["params"][3], "content_html": params["params"][4], "updated_at": 1 }));
                    json!(null)
                }
                "http.request" => json!({ "status": 200, "body": page.clone() }),
                "lock.acquire" => json!({ "lockRef": "L1" }),
                _ => json!(null),
            })
        });
        let ctx = Ctx { applet_id: APPLET_ID.into(), resource_id: Some("r1".into()) };
        let args = json!({ "resourceId": "r1", "article_id": "a1", "source": "reader" });

        // Before a Reader extraction is kept, the canonical body is the RSS text.
        let before = get_article_content(&ctx, args.clone()).unwrap();
        assert_eq!(before["source"], json!("rss"));

        let fetched = fetch_reader_content(&ctx, json!({ "resourceId": "r1", "article_id": "a1" })).unwrap();
        let html = fetched["content_html"].as_str().expect("html");
        assert!(html.starts_with("<h1>Story</h1>") && html.contains("A long first paragraph"), "{html}");
        // After it, the body is the extraction, with its own hash: earlier insights are not current.
        assert_eq!(fetched["source"], json!("reader"));
        assert_ne!(fetched["content_hash"], before["content_hash"]);

        let again = get_article_content(&ctx, args).unwrap();
        assert_eq!(again["content_html"], fetched["content_html"]);
        assert_eq!(again["content_hash"], fetched["content_hash"]);
        fetch_reader_content(&ctx, json!({ "resourceId": "r1", "article_id": "a1" })).unwrap();
        assert_eq!(calls.borrow().iter().filter(|(name, _)| name == "http.request").count(), 1);
        assert_eq!(kept.borrow().as_ref().unwrap()["language"], json!("en"));
    }

    #[test]
    fn add_feed_refuses_a_subscribed_url() {
        testing::set_op_handler(|name, params| {
            Ok(match name {
                "dbQuery" if params["sql"].as_str().unwrap().contains("WHERE url = ?") => json!([{ "id": "f1" }]),
                _ => json!(null),
            })
        });
        let ctx = Ctx { applet_id: APPLET_ID.into(), resource_id: Some("r1".into()) };
        let error = add_feed(&ctx, json!({ "resourceId": "r1", "url": "https://x/feed", "category_id": null })).unwrap_err();
        assert_eq!(error.message, "FEED_ALREADY_EXISTS");
    }

    /// D11: addFeed downloads and parses the feed once and stores that result.
    #[test]
    fn add_feed_fetches_the_feed_once() {
        let calls: Rc<RefCell<Vec<(String, Value)>>> = Rc::default();
        let seen = calls.clone();
        testing::set_op_handler(move |name, params| {
            seen.borrow_mut().push((name.to_owned(), params.clone()));
            Ok(match name {
                "dbQuery" if params["sql"].as_str().unwrap().contains("WHERE url = ?") => json!([]),
                "dbQuery" => json!([{ "id": "f1", "url": "https://x/feed", "title": "X", "article_count": 0, "unread_count": 0, "is_muted": 0 }]),
                "http.request" => json!({ "status": 200, "body": "PHJzcy8+" }),
                "parseRss" => json!({ "title": "X", "entries": [{ "guid": "g1", "title": "One" }] }),
                "lock.acquire" => json!({ "lockRef": "L1" }),
                _ => json!(null),
            })
        });
        let ctx = Ctx { applet_id: APPLET_ID.into(), resource_id: Some("r1".into()) };
        add_feed(&ctx, json!({ "resourceId": "r1", "url": "https://x/feed", "category_id": null })).unwrap();
        let calls = calls.borrow();
        assert_eq!(calls.iter().filter(|(name, _)| name == "http.request").count(), 1);
        assert_eq!(calls.iter().filter(|(name, _)| name == "parseRss").count(), 1);
        let parse = calls.iter().find(|(name, _)| name == "parseRss").unwrap();
        assert_eq!(parse.1["base64"], json!("PHJzcy8+"));
        assert!(calls.iter().any(|(name, params)| name == "dbBatch" && params["statements"][0]["sql"].as_str().unwrap_or("").contains("INSERT INTO articles")));
        // D13: the row starts with a visible error that the stored articles clear.
        let feed_insert = calls.iter().find(|(n, p)| n == "dbExecute" && p["sql"].as_str().unwrap_or("").starts_with("INSERT INTO feeds")).unwrap();
        assert!(feed_insert.1["params"].as_array().unwrap().contains(&json!(ADDING_UNFINISHED)));
        let cleared = calls.iter().any(|(n, p)| n == "dbExecute"
            && p["sql"].as_str().unwrap_or("").starts_with("UPDATE feeds SET last_fetched_at = ?, last_error = ?")
            && p["params"][1].is_null());
        assert!(cleared);
    }

    /// D12: the feed is written before the notices; a refused notice is
    /// logged and addFeed still answers with the feed.
    #[test]
    fn a_refused_notice_after_the_writes_does_not_fail_add_feed() {
        let emitted: Rc<RefCell<Vec<String>>> = Rc::default();
        let seen = emitted.clone();
        testing::set_op_handler(move |name, params| {
            match name {
                "dbQuery" if params["sql"].as_str().unwrap().contains("WHERE url = ?") => Ok(json!([])),
                "dbQuery" => Ok(json!([{ "id": "f1", "url": "https://x/feed", "title": "X", "article_count": 0, "unread_count": 0, "is_muted": 0 }])),
                "http.request" => Ok(json!({ "status": 200, "body": "PHJzcy8+" })),
                "parseRss" => Ok(json!({ "title": "X", "entries": [] })),
                "lock.acquire" => Ok(json!({ "lockRef": "L1" })),
                "eventEmit" => {
                    seen.borrow_mut().push(params["name"].as_str().unwrap_or_default().to_owned());
                    Err(("permission_denied".into(), "event name is outside the Applet's namespace".into()))
                }
                _ => Ok(json!(null)),
            }
        });
        let ctx = Ctx { applet_id: APPLET_ID.into(), resource_id: Some("r1".into()) };
        let feed = add_feed(&ctx, json!({ "resourceId": "r1", "url": "https://x/feed", "category_id": null })).unwrap();
        assert_eq!(feed["id"], "f1");
        let emitted = emitted.borrow();
        assert!(emitted.iter().any(|name| name == "@rightplace/rss-feed.feedAdded"));
        assert!(emitted.iter().all(|name| name == "activity.log" || name.starts_with("@rightplace/rss-feed.")), "{emitted:?}");
    }

    /// D13: new articles go in dbBatch chunks with the feed's counts; GUIDs
    /// already stored or repeated in the feed are skipped; the inserted count
    /// is exact.
    #[test]
    fn fetch_stores_new_articles_in_batches_and_skips_known_guids() {
        let calls: Rc<RefCell<Vec<(String, Value)>>> = Rc::default();
        let seen = calls.clone();
        let big = "x".repeat(2 << 20);
        let entries = json!([
            { "guid": "old", "title": "Known" },
            { "guid": "a", "title": "A", "contentHtml": big },
            { "guid": "a", "title": "A again" },
            { "guid": "b", "title": "B", "contentHtml": big },
            { "title": "No guid" },
        ]);
        testing::set_op_handler(move |name, params| {
            seen.borrow_mut().push((name.to_owned(), params.clone()));
            Ok(match name {
                "dbQuery" if params["sql"].as_str().unwrap().contains("SELECT guid") => json!([{ "guid": "old" }]),
                "dbQuery" => json!([{ "id": "f1", "url": "https://x/feed", "article_count": 1, "unread_count": 0, "is_muted": 0 }]),
                "http.request" => json!({ "status": 200, "body": "PHJzcy8+" }),
                "parseRss" => json!({ "title": "X", "entries": entries }),
                _ => json!(null),
            })
        });
        let ctx = Ctx { applet_id: APPLET_ID.into(), resource_id: Some("r1".into()) };
        let out = fetch_feed(&ctx, json!({ "resourceId": "r1", "feed_id": "f1" })).unwrap();
        assert_eq!(out, json!({ "inserted": 3, "readerKept": 0 }));
        let calls = calls.borrow();
        let batches: Vec<&Value> = calls.iter().filter(|(n, _)| n == "dbBatch").map(|(_, p)| p).collect();
        // Two 2 MiB articles do not share a chunk.
        assert_eq!(batches.len(), 2);
        let inserted: usize = batches.iter().map(|b| b["statements"].as_array().unwrap().len() - 1).sum();
        assert_eq!(inserted, 3);
        for batch in &batches {
            let statements = batch["statements"].as_array().unwrap();
            assert!(statements.last().unwrap()["sql"].as_str().unwrap().starts_with("UPDATE feeds SET article_count"));
            assert!(batch.to_string().len() < 4 << 20);
        }
        assert!(!calls.iter().any(|(n, p)| n == "dbExecute" && p["sql"].as_str().unwrap_or("").contains("INSERT INTO articles")));
    }

    #[test]
    fn fetch_failure_stamps_last_error() {
        let calls: Rc<RefCell<Vec<(String, Value)>>> = Rc::default();
        let seen = calls.clone();
        testing::set_op_handler(move |name, params| {
            seen.borrow_mut().push((name.to_owned(), params.clone()));
            match name {
                "dbQuery" => Ok(json!([{ "id": "f1", "url": "https://x/feed", "article_count": 2, "unread_count": 1, "is_muted": 0 }])),
                "http.request" => Err(("network".into(), "connection refused".into())),
                _ => Ok(json!(null)),
            }
        });
        let ctx = Ctx { applet_id: APPLET_ID.into(), resource_id: Some("r1".into()) };
        let out = fetch_feed(&ctx, json!({ "resourceId": "r1", "feed_id": "f1" })).unwrap();
        assert_eq!(out, json!({ "inserted": 0, "failed": "connection refused" }));
        let calls = calls.borrow();
        let stamp = calls.iter().find(|(n, p)| n == "dbExecute" && p["sql"].as_str().unwrap().starts_with("UPDATE feeds SET last_error")).unwrap();
        assert_eq!(stamp.1["params"][0], "connection refused");
    }

    /// An address that is gone may answer 404 with a valid Atom body titled "Not Found".
    fn not_found_world() -> Rc<RefCell<Vec<(String, Value)>>> {
        let calls: Rc<RefCell<Vec<(String, Value)>>> = Rc::default();
        let seen = calls.clone();
        testing::set_op_handler(move |name, params| {
            seen.borrow_mut().push((name.to_owned(), params.clone()));
            Ok(match name {
                "dbQuery" if params["sql"].as_str().unwrap().contains("WHERE url = ?") => json!([]),
                "dbQuery" => json!([{ "id": "f1", "url": "https://x/feed", "title": "X", "article_count": 2, "unread_count": 1, "is_muted": 0 }]),
                "http.request" => json!({ "status": 404, "body": "PGZlZWQvPg==" }),
                "parseRss" => json!({ "title": "Not Found", "entries": [] }),
                "lock.acquire" => json!({ "lockRef": "L1" }),
                _ => json!(null),
            })
        });
        calls
    }

    #[test]
    fn add_feed_refuses_an_http_error_and_adds_nothing() {
        let calls = not_found_world();
        let ctx = Ctx { applet_id: APPLET_ID.into(), resource_id: Some("r1".into()) };
        let error = add_feed(&ctx, json!({ "resourceId": "r1", "url": "https://x/feed", "category_id": null })).unwrap_err();
        assert_eq!(error.message, "The feed address answered HTTP 404.");
        let calls = calls.borrow();
        assert!(!calls.iter().any(|(name, _)| name == "parseRss"));
        assert!(!calls.iter().any(|(n, p)| n == "dbExecute" && p["sql"].as_str().unwrap_or("").starts_with("INSERT INTO feeds")));
    }

    #[test]
    fn refresh_of_an_http_error_stamps_last_error_and_keeps_the_feed() {
        let calls = not_found_world();
        let ctx = Ctx { applet_id: APPLET_ID.into(), resource_id: Some("r1".into()) };
        let out = fetch_feed(&ctx, json!({ "resourceId": "r1", "feed_id": "f1" })).unwrap();
        assert_eq!(out, json!({ "inserted": 0, "failed": "The feed address answered HTTP 404." }));
        let calls = calls.borrow();
        assert!(!calls.iter().any(|(name, _)| name == "parseRss"));
        let stamp = calls.iter().find(|(n, p)| n == "dbExecute" && p["sql"].as_str().unwrap().starts_with("UPDATE feeds SET last_error")).unwrap();
        assert_eq!(stamp.1["params"][0], "The feed address answered HTTP 404.");
        // Nothing else about the feed or its articles changes.
        assert!(!calls.iter().any(|(n, p)| (n == "dbExecute" || n == "dbBatch")
            && p.to_string().contains("DELETE FROM articles")));
        assert!(!calls.iter().any(|(n, p)| n == "dbExecute" && p["sql"].as_str().unwrap_or("").contains("SET title")));
    }
}
