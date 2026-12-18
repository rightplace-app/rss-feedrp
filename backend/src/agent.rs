//! Agent methods that were `not_implemented` in TypeScript
//! (`../src/methods/extras.ts`), and the background refresh schedule.
//! Shapes follow the signed schemas in `applet.json`. Everything here uses
//! the same `feed.db` tables and host operations as the rest of the crate.

use rp_applet_guest::{Ctx, MethodError};
use serde_json::{json, Value};

use crate::{fetch_and_store, now, recount_unread, string_list, Db, ReaderBudget, ARTICLE_BOOLS, FEED_BOOLS, R};

/// The schedule declared in `applet.json` `crons`.
pub const REFRESH_SCHEDULE_ID: &str = "refresh-due";
const DAY_MS: f64 = 86_400_000.0;

/// The selected Resource. These methods name it `resource_id` in params,
/// but Core's selection is authoritative.
fn selected(ctx: &Ctx, params: &Value) -> Result<String, MethodError> {
    ctx.resource_id
        .clone()
        .or_else(|| params.get("resource_id").and_then(Value::as_str).map(str::to_owned))
        .ok_or_else(|| MethodError::invalid("no Resource is selected"))
}

/// Text of an HTML fragment: tags removed, common entities decoded,
/// whitespace collapsed, at most `max` characters.
pub fn snippet(html: &str, max: usize) -> String {
    let mut text = String::with_capacity(html.len().min(max * 2));
    let mut in_tag = false;
    for c in html.chars() {
        match c {
            '<' => in_tag = true,
            '>' if in_tag => {
                in_tag = false;
                text.push(' ');
            }
            _ if !in_tag => text.push(c),
            _ => {}
        }
    }
    let text = text
        .replace("&nbsp;", " ")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&amp;", "&");
    let collapsed = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.chars().count() <= max {
        return collapsed;
    }
    let cut: String = collapsed.chars().take(max).collect();
    format!("{}…", cut.trim_end())
}

fn article_snippet(row: &Value) -> String {
    let source = row["description"].as_str().filter(|s| !s.is_empty()).or_else(|| row["content_html"].as_str()).unwrap_or_default();
    snippet(source, 200)
}

fn text(row: &Value, key: &str) -> String {
    row[key].as_str().unwrap_or_default().to_owned()
}

/// Full-text search across every feed of the Resource.
pub fn search_articles(ctx: &Ctx, params: Value) -> R {
    let db = Db::new(ctx, &selected(ctx, &params)?);
    let limit = params.get("limit").and_then(Value::as_i64).unwrap_or(50).clamp(1, 500);
    let mut joins = String::new();
    let mut conditions: Vec<String> = Vec::new();
    let mut args: Vec<Value> = Vec::new();
    if let Some(query) = params.get("query").and_then(Value::as_str).filter(|q| !q.trim().is_empty()) {
        let pat = format!("%{}%", query.trim());
        conditions.push("(a.title LIKE ? OR a.description LIKE ? OR a.content_html LIKE ?)".into());
        args.extend([json!(pat), json!(pat), json!(pat)]);
    }
    if let Some(feed_id) = params.get("feed_id").and_then(Value::as_str) {
        conditions.push("a.feed_id = ?".into());
        args.push(json!(feed_id));
    }
    if let Some(category_id) = params.get("category_id").and_then(Value::as_str) {
        joins.push_str(" JOIN feeds f ON f.id = a.feed_id");
        conditions.push("f.category_id = ?".into());
        args.push(json!(category_id));
    }
    if let Some(tag) = params.get("tag").and_then(Value::as_str) {
        joins.push_str(" JOIN article_tags at ON at.article_id = a.id JOIN tags t ON t.id = at.tag_id");
        conditions.push("t.name = ?".into());
        args.push(json!(tag));
    }
    if params.get("unread_only").and_then(Value::as_bool).unwrap_or(false) {
        conditions.push("a.is_read = 0".into());
    }
    if params.get("starred_only").and_then(Value::as_bool).unwrap_or(false) {
        conditions.push("a.is_starred = 1".into());
    }
    if let Some(since) = params.get("since").and_then(Value::as_f64) {
        // `pub_date` is in seconds; a value this large is milliseconds.
        let seconds = if since > 1e11 { since / 1000.0 } else { since };
        conditions.push("a.pub_date >= ?".into());
        args.push(json!(seconds as i64));
    }
    let filter = if conditions.is_empty() { String::new() } else { format!(" WHERE {}", conditions.join(" AND ")) };
    // One extra row tells whether the result was cut.
    args.push(json!(limit + 1));
    let sql = format!("SELECT a.* FROM articles a{joins}{filter} ORDER BY a.pub_date DESC LIMIT ?");
    let mut rows = db.query(&sql, Value::Array(args))?;
    let truncated = rows.len() as i64 > limit;
    rows.truncate(limit as usize);
    let matches: Vec<Value> = rows
        .iter()
        .map(|row| {
            json!({
                "id": text(row, "id"),
                "feed_id": text(row, "feed_id"),
                "title": text(row, "title"),
                "url": text(row, "link"),
                "snippet": article_snippet(row),
                "published_at": row["pub_date"].as_i64(),
                "unread": row["is_read"].as_i64() != Some(1),
                "starred": row["is_starred"].as_i64() == Some(1),
            })
        })
        .collect();
    Ok(json!({ "ok": true, "matches": matches, "truncated": truncated }))
}

/// Unread articles grouped by feed or by category, with recent samples.
pub fn unread_digest(ctx: &Ctx, params: Value) -> R {
    let db = Db::new(ctx, &selected(ctx, &params)?);
    let by_category = params.get("group_by").and_then(Value::as_str) == Some("category");
    let max = params.get("max_per_group").and_then(Value::as_i64).unwrap_or(5).clamp(0, 50);
    let groups_sql = if by_category {
        "SELECT COALESCE(c.id, '') AS key, COALESCE(c.name, 'Uncategorized') AS label, COUNT(a.id) AS unread_count \
         FROM articles a JOIN feeds f ON f.id = a.feed_id LEFT JOIN categories c ON c.id = f.category_id \
         WHERE a.is_read = 0 GROUP BY COALESCE(c.id, '') ORDER BY label ASC"
    } else {
        "SELECT f.id AS key, f.title AS label, COUNT(a.id) AS unread_count \
         FROM articles a JOIN feeds f ON f.id = a.feed_id \
         WHERE a.is_read = 0 GROUP BY f.id ORDER BY f.title ASC"
    };
    let mut groups = Vec::new();
    for group in db.query(groups_sql, json!([]))? {
        let key = text(&group, "key");
        let samples = if max == 0 {
            Vec::new()
        } else {
            let sql = if by_category {
                "SELECT a.* FROM articles a JOIN feeds f ON f.id = a.feed_id \
                 WHERE a.is_read = 0 AND COALESCE(f.category_id, '') = ? ORDER BY a.pub_date DESC LIMIT ?"
            } else {
                "SELECT a.* FROM articles a WHERE a.is_read = 0 AND a.feed_id = ? ORDER BY a.pub_date DESC LIMIT ?"
            };
            db.query(sql, json!([key, max]))?
                .iter()
                .map(|row| json!({ "id": text(row, "id"), "title": text(row, "title"), "snippet": article_snippet(row), "published_at": row["pub_date"].as_i64() }))
                .collect()
        };
        groups.push(json!({
            "key": key,
            "label": text(&group, "label"),
            "unread_count": group["unread_count"].as_i64().unwrap_or(0),
            "samples": samples,
        }));
    }
    Ok(json!({ "ok": true, "groups": groups }))
}

fn placeholders(n: usize) -> String {
    vec!["?"; n].join(", ")
}

fn feeds_of(db: &Db, ids: &[String]) -> Result<Vec<String>, MethodError> {
    Ok(db
        .query(&format!("SELECT DISTINCT feed_id FROM articles WHERE id IN ({})", placeholders(ids.len())), json!(ids))?
        .iter()
        .filter_map(|row| row["feed_id"].as_str().map(str::to_owned))
        .collect())
}

fn rows_affected(result: &Value) -> i64 {
    result["rowsAffected"].as_i64().unwrap_or(0)
}

/// Mark many articles read or unread in one call.
pub fn bulk_mark_read(ctx: &Ctx, params: Value) -> R {
    let db = Db::new(ctx, &selected(ctx, &params)?);
    let ids = string_list(&params, "article_ids");
    if ids.is_empty() {
        return Err(MethodError::invalid("`article_ids` must not be empty"));
    }
    let read = params.get("read").and_then(Value::as_bool).unwrap_or(true);
    let mut args = vec![json!(read as i64)];
    args.extend(ids.iter().map(|id| json!(id)));
    let result = db.execute(
        &format!("UPDATE articles SET is_read = ? WHERE is_read <> ? AND id IN ({})", placeholders(ids.len())),
        Value::Array([vec![json!(read as i64), json!(read as i64)], ids.iter().map(|id| json!(id)).collect()].concat()),
    )?;
    let _ = args;
    let updated = rows_affected(&result);
    recount_unread(&db, &feeds_of(&db, &ids)?)?;
    Ok(json!({ "ok": true, "updated": updated }))
}

/// The ID of the tag with this name, created when `create` and missing.
fn tag_id(db: &Db, name: &str, create: bool) -> Result<Option<String>, MethodError> {
    let existing = db.find("tags", &[], &[("name", json!(name))], None, None)?;
    if let Some(id) = existing.first().and_then(|tag| tag["id"].as_str()) {
        return Ok(Some(id.to_owned()));
    }
    if !create {
        return Ok(None);
    }
    let id = rp_applet_guest::uuid_v4();
    db.insert("tags", &[("id", json!(id)), ("name", json!(name)), ("color", Value::Null)])?;
    Ok(Some(id))
}

/// Add or remove one tag on many articles. The tag is created by name, as
/// `tagArticle` does.
pub fn bulk_tag(ctx: &Ctx, params: Value) -> R {
    let db = Db::new(ctx, &selected(ctx, &params)?);
    let ids = string_list(&params, "article_ids");
    let name = params.get("tag").and_then(Value::as_str).filter(|t| !t.is_empty()).ok_or_else(|| MethodError::invalid("`tag` is required"))?;
    let remove = params.get("action").and_then(Value::as_str) == Some("remove");
    let Some(tag) = tag_id(&db, name, !remove)? else {
        return Ok(json!({ "ok": true, "updated": 0 }));
    };
    let mut updated = 0;
    for id in &ids {
        let result = if remove {
            db.execute("DELETE FROM article_tags WHERE article_id = ? AND tag_id = ?", json!([id, tag]))?
        } else {
            // Only existing articles are tagged.
            db.execute(
                "INSERT OR IGNORE INTO article_tags (article_id, tag_id) SELECT id, ? FROM articles WHERE id = ?",
                json!([tag, id]),
            )?
        };
        updated += rows_affected(&result);
    }
    Ok(json!({ "ok": true, "updated": updated }))
}

/// Health of one feed or every feed. No fetch history is stored, so
/// `error_count_30d` is 1 when the latest fetch failed within 30 days and 0
/// otherwise.
pub fn feed_health(ctx: &Ctx, params: Value) -> R {
    let db = Db::new(ctx, &selected(ctx, &params)?);
    let feeds = match params.get("feed_id").and_then(Value::as_str) {
        Some(id) => db.find_by_id("feeds", FEED_BOOLS, id)?.into_iter().collect(),
        None => db.find("feeds", FEED_BOOLS, &[], Some("title ASC"), None)?,
    };
    let now_ms = now() as f64;
    let since = now_ms - 30.0 * DAY_MS;
    let mut out = Vec::new();
    for feed in feeds {
        let id = text(&feed, "id");
        // `pub_date` is in seconds and `fetched_at` in milliseconds.
        let stats = db.query(
            "SELECT COUNT(*) AS recent, (SELECT MAX(COALESCE(pub_date * 1000, fetched_at)) FROM articles WHERE feed_id = ?) AS newest \
             FROM articles WHERE feed_id = ? AND COALESCE(pub_date * 1000, fetched_at) >= ?",
            json!([id, id, since as i64]),
        )?;
        let recent = stats.first().and_then(|s| s["recent"].as_f64()).unwrap_or(0.0);
        let newest = stats.first().and_then(|s| s["newest"].as_f64());
        let failed_recently = !feed["last_error"].is_null() && feed["updated_at"].as_f64().is_some_and(|t| t >= since);
        out.push(json!({
            "feed_id": id,
            "title": text(&feed, "title"),
            "last_fetched_at": feed["last_fetched_at"].as_i64(),
            "last_error": feed["last_error"].as_str(),
            "error_count_30d": failed_recently as i64,
            "articles_per_day_avg": (recent / 30.0 * 100.0).round() / 100.0,
            "days_since_last_article": newest.map(|t| ((now_ms - t) / DAY_MS * 10.0).round() / 10.0),
        }));
    }
    Ok(json!({ "ok": true, "feeds": out }))
}

/// One feed outline of an OPML document and the group it sits in.
#[derive(Debug, PartialEq)]
pub struct OpmlFeed {
    pub url: String,
    pub title: Option<String>,
    pub site_url: Option<String>,
    pub group: Option<String>,
}

/// Feed outlines (`xmlUrl`) with the title of their nearest enclosing
/// outline that has no `xmlUrl`.
pub fn parse_opml(xml: &str) -> Result<Vec<OpmlFeed>, String> {
    use quick_xml::events::Event;
    let mut reader = quick_xml::Reader::from_str(xml);
    let mut stack: Vec<Option<String>> = Vec::new();
    let mut feeds = Vec::new();
    loop {
        let event = reader.read_event().map_err(|error| format!("OPML is not valid XML: {error}"))?;
        let (element, empty) = match &event {
            Event::Start(element) => (element, false),
            Event::Empty(element) => (element, true),
            Event::End(element) => {
                if element.name().as_ref().eq_ignore_ascii_case(b"outline") {
                    stack.pop();
                }
                continue;
            }
            Event::Eof => break,
            _ => continue,
        };
        if !element.name().as_ref().eq_ignore_ascii_case(b"outline") {
            continue;
        }
        let mut attrs = std::collections::HashMap::new();
        for attr in element.attributes().flatten() {
            let key = String::from_utf8_lossy(attr.key.as_ref()).to_ascii_lowercase();
            // Entities only: `unescape_value` of quick-xml 0.41 also normalizes
            // white space, which would change stored titles and addresses.
            let value = std::str::from_utf8(&attr.value)
                .ok()
                .and_then(|raw| quick_xml::escape::unescape(raw).ok().map(std::borrow::Cow::into_owned))
                .unwrap_or_default();
            attrs.insert(key, value);
        }
        let label = attrs.get("title").or_else(|| attrs.get("text")).filter(|t| !t.trim().is_empty()).cloned();
        match attrs.get("xmlurl").filter(|u| !u.trim().is_empty()) {
            Some(url) => {
                let group = stack.iter().rev().find_map(Clone::clone);
                feeds.push(OpmlFeed { url: url.trim().to_owned(), title: label, site_url: attrs.get("htmlurl").cloned(), group });
                if !empty {
                    stack.push(None);
                }
            }
            None => {
                if !empty {
                    stack.push(label);
                }
            }
        }
    }
    Ok(feeds)
}

/// Add the feeds of an OPML document. A feed is stored with its OPML title
/// and fetched by the refresh schedule (it has never been fetched, so it is
/// due at once); an import of hundreds of feeds does not fetch them all in
/// one call.
pub fn import_opml(ctx: &Ctx, params: Value) -> R {
    let resource_id = selected(ctx, &params)?;
    let db = Db::new(ctx, &resource_id);
    let xml = params.get("opml_xml").and_then(Value::as_str).ok_or_else(|| MethodError::invalid("`opml_xml` is required"))?;
    let with_categories = params.get("create_categories_from_outlines").and_then(Value::as_bool).unwrap_or(true);
    let outlines = parse_opml(xml).map_err(MethodError::invalid)?;
    let mut categories: std::collections::HashMap<String, String> = db
        .find("categories", &[], &[], None, None)?
        .iter()
        .filter_map(|c| Some((c["name"].as_str()?.to_owned(), c["id"].as_str()?.to_owned())))
        .collect();
    let mut known: std::collections::HashSet<String> =
        db.query("SELECT url FROM feeds", json!([]))?.iter().filter_map(|r| r["url"].as_str().map(str::to_owned)).collect();
    let (mut added, mut skipped, mut created) = (0, 0, 0);
    for outline in outlines {
        let is_http = outline.url.starts_with("http://") || outline.url.starts_with("https://");
        if !is_http || !known.insert(outline.url.clone()) {
            skipped += 1;
            continue;
        }
        let category_id = match (&outline.group, with_categories) {
            (Some(group), true) => Some(match categories.get(group) {
                Some(id) => id.clone(),
                None => {
                    let id = rp_applet_guest::uuid_v4();
                    db.insert("categories", &[("id", json!(id)), ("name", json!(group)), ("sort_order", json!(0)), ("created_at", json!(now()))])?;
                    categories.insert(group.clone(), id.clone());
                    created += 1;
                    id
                }
            }),
            _ => None,
        };
        let stamp = now();
        let row = [
            ("id", json!(rp_applet_guest::uuid_v4())),
            ("title", json!(outline.title.clone().unwrap_or_else(|| outline.url.clone()))),
            ("url", json!(outline.url)),
            ("site_url", json!(outline.site_url)),
            ("description", Value::Null),
            ("favicon_data", Value::Null),
            ("category_id", json!(category_id)),
            ("fetch_interval_secs", json!(1800)),
            ("last_fetched_at", Value::Null),
            ("last_error", Value::Null),
            ("article_count", json!(0)),
            ("unread_count", json!(0)),
            ("is_muted", json!(false)),
            ("created_at", json!(stamp)),
            ("updated_at", json!(stamp)),
        ];
        match db.insert("feeds", &row) {
            Ok(()) => added += 1,
            Err(_) => skipped += 1,
        }
    }
    if added > 0 {
        crate::activity(ctx, &resource_id, format!("Imported {added} feeds from OPML"))?;
    }
    Ok(json!({ "ok": true, "feeds_added": added, "feeds_skipped": skipped, "categories_created": created }))
}

fn xml_escape(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

fn outline(feed: &Value, indent: &str) -> String {
    let title = xml_escape(feed["title"].as_str().unwrap_or_default());
    let mut line = format!("{indent}<outline type=\"rss\" text=\"{title}\" title=\"{title}\" xmlUrl=\"{}\"", xml_escape(feed["url"].as_str().unwrap_or_default()));
    if let Some(site) = feed["site_url"].as_str() {
        line.push_str(&format!(" htmlUrl=\"{}\"", xml_escape(site)));
    }
    line.push_str("/>\n");
    line
}

/// The feeds as OPML 2.0, grouped by category.
pub fn export_opml(ctx: &Ctx, params: Value) -> R {
    let db = Db::new(ctx, &selected(ctx, &params)?);
    let categories = db.find("categories", &[], &[], Some("sort_order ASC, name ASC"), None)?;
    let feeds = db.find("feeds", FEED_BOOLS, &[], Some("title ASC"), None)?;
    let mut body = String::new();
    for category in &categories {
        let id = category["id"].as_str().unwrap_or_default();
        let members: Vec<&Value> = feeds.iter().filter(|f| f["category_id"].as_str() == Some(id)).collect();
        if members.is_empty() {
            continue;
        }
        let name = xml_escape(category["name"].as_str().unwrap_or_default());
        body.push_str(&format!("    <outline text=\"{name}\" title=\"{name}\">\n"));
        for feed in members {
            body.push_str(&outline(feed, "      "));
        }
        body.push_str("    </outline>\n");
    }
    let category_ids: std::collections::HashSet<&str> = categories.iter().filter_map(|c| c["id"].as_str()).collect();
    for feed in feeds.iter().filter(|f| f["category_id"].as_str().is_none_or(|id| !category_ids.contains(id))) {
        body.push_str(&outline(feed, "    "));
    }
    let xml = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<opml version=\"2.0\">\n  <head>\n    <title>RightPlace RSS</title>\n  </head>\n  <body>\n{body}  </body>\n</opml>\n"
    );
    Ok(json!({ "ok": true, "format": "opml", "byteSize": xml.len(), "opml_xml": xml }))
}

/// Register the Resource's refresh schedule (idempotent; Core returns the
/// live row when it exists).
pub fn ensure_refresh_schedule(ctx: &Ctx) {
    let _ = ctx.op("cron.registerMethod", json!({ "id": REFRESH_SCHEDULE_ID }));
}

/// The scheduled tick: fetch every unmuted feed whose interval has elapsed,
/// or that was never fetched. Replaces the page's per-row cron, which ran
/// only while the page was open.
pub fn refresh_due(ctx: &Ctx, params: Value) -> R {
    let resource_id = selected(ctx, &params)?;
    let db = Db::new(ctx, &resource_id);
    let now_ms = now();
    let due = db.query(
        "SELECT id FROM feeds WHERE is_muted = 0 AND (last_fetched_at IS NULL OR last_fetched_at + fetch_interval_secs * 1000 <= ?) ORDER BY last_fetched_at ASC",
        json!([now_ms]),
    )?;
    let mut refreshed = 0;
    // Reader extractions stop at 80 s so the refresh ends within the schedule's timeout.
    let mut budget = ReaderBudget::for_ms(80_000 - (now() - now_ms));
    for feed in due {
        // The schedule's timeout is 120 s; feeds left over are due on the
        // next tick, so no fetch starts after 90 s.
        if now() - now_ms > 90_000 {
            break;
        }
        if let Some(id) = feed["id"].as_str() {
            if fetch_and_store(ctx, &resource_id, id, &mut budget).is_ok() {
                refreshed += 1;
            }
        }
    }
    let _ = ARTICLE_BOOLS;
    Ok(json!({ "refreshed": refreshed }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn snippets_strip_markup_and_truncate() {
        assert_eq!(snippet("<p>Hello&nbsp;<b>world</b> &amp; you</p>", 200), "Hello world & you");
        assert_eq!(snippet("abcdef", 3), "abc…");
    }

    #[test]
    fn opml_outlines_carry_their_group() {
        let xml = r#"<?xml version="1.0"?><opml version="2.0"><body>
            <outline text="Tech"><outline type="rss" text="HN" xmlUrl="https://hnrss.org/frontpage" htmlUrl="https://news.ycombinator.com"/>
              <outline text="Nested"><outline text="Deep" xmlUrl="https://deep/feed"/></outline></outline>
            <outline title="Loose &amp; Free" xmlUrl="https://loose/rss"/></body></opml>"#;
        let feeds = parse_opml(xml).unwrap();
        assert_eq!(feeds.len(), 3);
        assert_eq!(feeds[0], OpmlFeed { url: "https://hnrss.org/frontpage".into(), title: Some("HN".into()), site_url: Some("https://news.ycombinator.com".into()), group: Some("Tech".into()) });
        assert_eq!(feeds[1].group.as_deref(), Some("Nested"));
        assert_eq!(feeds[2].title.as_deref(), Some("Loose & Free"));
        assert_eq!(feeds[2].group, None);
        assert!(parse_opml("<opml><body><outline").is_err());
    }
}
