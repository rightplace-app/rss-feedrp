//! What the person is asked before an agent, or another Applet, deletes something for good
//! (`approval: "check"`). It only reads. `state` holds what the person has put there
//! themselves (stars, tags, summaries, translations): a change to it after the question stops
//! the call. New articles of a feed do not; they come all the time.

use crate::{resource, Db, R};
use rp_applet_guest::{Ctx, MethodError};
use serde_json::{json, Value};

fn refuse(reason: &str) -> Value {
    json!({ "answer": "refuse", "reason": reason })
}

fn question(action: &str, label: &str, title: String, items: Vec<String>, warning: &str, state: Value) -> Value {
    json!({
        "answer": "ask", "action": action, "actionLabel": label, "title": title,
        "itemCount": items.len(), "items": items, "warning": warning, "state": state.to_string(),
    })
}

fn first(db: &Db, sql: &str, params: Value) -> Result<Value, MethodError> {
    Ok(db.query(sql, params)?.into_iter().next().unwrap_or(Value::Null))
}

fn text<'a>(row: &'a Value, key: &str) -> &'a str {
    row[key].as_str().unwrap_or_default()
}

pub fn check_approval(ctx: &Ctx, params: Value) -> R {
    let call = &params["params"];
    // The Resource the call itself acts on.
    let db = Db::new(ctx, &resource(ctx, call)?);
    match params["method"].as_str().unwrap_or_default().strip_prefix("@rightplace/rss-feed.") {
        Some("removeFeed") => feed(&db, &call["feed_id"]),
        Some("deleteCategory") => category(&db, &call["id"]),
        Some("deleteTag") => tag(&db, &call["tag_id"]),
        Some("deleteArticleInsights") => insights(&db, call),
        _ => Ok(refuse("RSS asks for nothing else.")),
    }
}

fn feed(db: &Db, id: &Value) -> R {
    let feed = first(db, "SELECT id, title, url FROM feeds WHERE id = ?", json!([id]))?;
    if feed.is_null() {
        return Ok(refuse("There is no such feed."));
    }
    let count = |sql: &str| Ok::<i64, MethodError>(first(db, sql, json!([id]))?["n"].as_i64().unwrap_or(0));
    let articles = count("SELECT COUNT(*) AS n FROM articles WHERE feed_id = ?")?;
    let starred = count("SELECT COUNT(*) AS n FROM articles WHERE feed_id = ? AND is_starred = 1")?;
    let tagged = count("SELECT COUNT(DISTINCT t.article_id) AS n FROM article_tags t JOIN articles a ON a.id = t.article_id WHERE a.feed_id = ?")?;
    let summaries = count("SELECT COUNT(*) AS n FROM article_summaries s JOIN articles a ON a.id = s.article_id WHERE a.feed_id = ?")?;
    let translations = count("SELECT COUNT(*) AS n FROM article_translations s JOIN articles a ON a.id = s.article_id WHERE a.feed_id = ?")?;
    let title = text(&feed, "title");
    Ok(question(
        "removeFeed",
        "Remove feeds",
        format!("Remove the feed \"{title}\" and its articles"),
        vec![
            format!("Articles: {articles}"),
            format!("Starred articles: {starred}"),
            format!("Articles with a tag: {tagged}"),
            format!("Summaries: {summaries}"),
            format!("Translations: {translations}"),
        ],
        "The articles kept here, with their stars, tags, summaries and translations, are deleted for good.",
        json!([feed, starred, tagged, summaries, translations]),
    ))
}

fn category(db: &Db, id: &Value) -> R {
    let category = first(db, "SELECT id, name FROM categories WHERE id = ?", json!([id]))?;
    if category.is_null() {
        return Ok(refuse("There is no such category."));
    }
    let feeds = db.query("SELECT id, title FROM feeds WHERE category_id = ? ORDER BY id", json!([id]))?;
    let mut items = vec![format!("Feeds in it: {}. They stay, in no category.", feeds.len())];
    items.extend(feeds.iter().map(|feed| text(feed, "title").to_owned()));
    Ok(question(
        "deleteCategory",
        "Delete categories",
        format!("Delete the category \"{}\"", text(&category, "name")),
        items,
        "The category cannot be brought back.",
        json!([category, feeds.iter().map(|feed| &feed["id"]).collect::<Vec<_>>()]),
    ))
}

fn tag(db: &Db, id: &Value) -> R {
    let tag = first(db, "SELECT id, name FROM tags WHERE id = ?", json!([id]))?;
    if tag.is_null() {
        return Ok(refuse("There is no such tag."));
    }
    let used = first(db, "SELECT COUNT(*) AS n FROM article_tags WHERE tag_id = ?", json!([id]))?["n"].as_i64().unwrap_or(0);
    Ok(question(
        "deleteTag",
        "Delete tags",
        format!("Delete the tag \"{}\"", text(&tag, "name")),
        vec![format!("Articles that have it: {used}. They stay.")],
        "The tag goes from every article and cannot be brought back.",
        json!([tag, used]),
    ))
}

fn insights(db: &Db, call: &Value) -> R {
    let (kind, table) = match call["kind"].as_str() {
        Some("summary") => ("summary", "article_summaries"),
        Some("translation") => ("translation", "article_translations"),
        Some("stats") => ("stats", "article_stats"),
        _ => return Ok(refuse("Select summary, translation or stats.")),
    };
    let article = first(db, "SELECT id, title FROM articles WHERE id = ?", json!([call["article_id"]]))?;
    let found = if kind == "stats" {
        db.query("SELECT source, content_hash, updated_at FROM article_stats WHERE article_id = ? ORDER BY source", json!([call["article_id"]]))?
    } else {
        let language = crate::insights::language_tag(call["language"].as_str().unwrap_or_default())?;
        db.query(&format!("SELECT source, language, content_hash, updated_at FROM {table} WHERE article_id = ? AND language = ? ORDER BY source"), json!([call["article_id"], language]))?
    };
    if article.is_null() || found.is_empty() {
        return Ok(refuse("There is nothing of this kind for the article."));
    }
    let language = found[0]["language"].as_str().map(|language| format!(" ({language})")).unwrap_or_default();
    Ok(question(
        "deleteArticleInsights",
        "Delete summaries, translations and stats",
        format!("Delete the {kind}{language} of an article"),
        vec![format!("Article: {}. It stays.", text(&article, "title"))],
        "It is deleted for good.",
        json!([kind, article["id"], found]),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use rp_applet_guest::testing::set_op_handler;
    use std::{cell::RefCell, rc::Rc};

    #[test]
    fn what_goes_is_shown_and_new_articles_do_not_stop_it() {
        let counts = Rc::new(RefCell::new((40, 2)));
        let now = counts.clone();
        set_op_handler(move |op, params| {
            assert_eq!(op, "dbQuery", "the check only reads");
            assert_eq!(params["resourceId"], "r1");
            let (articles, starred) = *now.borrow();
            let gone = params["params"][0] == "none";
            Ok(match params["sql"].as_str().unwrap() {
                _ if gone => json!([]),
                sql if sql.contains("FROM feeds WHERE id") => json!([{ "id": "f", "title": "News", "url": "https://n" }]),
                sql if sql.contains("FROM feeds WHERE category_id") => json!([{ "id": "f", "title": "News" }]),
                sql if sql.contains("FROM categories") => json!([{ "id": "c", "name": "Work" }]),
                sql if sql.contains("FROM tags") => json!([{ "id": "t", "name": "ai" }]),
                sql if sql.contains("FROM articles WHERE id") => json!([{ "id": "a", "title": "Hello" }]),
                sql if sql.contains("language = ?") => json!([{ "source": "rss", "language": "ko", "content_hash": "h", "updated_at": starred }]),
                sql if sql.contains("is_starred") => json!([{ "n": starred }]),
                sql if sql.contains("FROM articles WHERE feed_id") => json!([{ "n": articles }]),
                _ => json!([{ "n": 1 }]),
            })
        });
        let ctx = Ctx { applet_id: "@rightplace/rss-feed".into(), resource_id: Some("r1".into()) };
        let ask = |verb: &str, params: Value| check_approval(&ctx, json!({ "method": format!("@rightplace/rss-feed.{verb}"), "params": params, "caller": { "kind": "agent" } })).unwrap();
        let feed = ask("removeFeed", json!({ "feed_id": "f" }));
        assert_eq!((feed["title"].as_str(), feed["items"][0].as_str(), feed["items"][1].as_str()), (Some("Remove the feed \"News\" and its articles"), Some("Articles: 40"), Some("Starred articles: 2")));
        assert_eq!(ask("deleteCategory", json!({ "id": "c" }))["items"], json!(["Feeds in it: 1. They stay, in no category.", "News"]));
        assert_eq!(ask("deleteTag", json!({ "tag_id": "t" }))["title"], "Delete the tag \"ai\"");
        let summary = json!({ "article_id": "a", "kind": "summary", "language": "ko" });
        let insight = ask("deleteArticleInsights", summary.clone());
        assert_eq!(insight["title"], "Delete the summary (ko) of an article");
        *counts.borrow_mut() = (41, 2);
        assert_eq!(ask("removeFeed", json!({ "feed_id": "f" }))["state"], feed["state"]);
        *counts.borrow_mut() = (41, 3);
        assert_ne!(ask("removeFeed", json!({ "feed_id": "f" }))["state"], feed["state"]);
        assert_ne!(ask("deleteArticleInsights", summary)["state"], insight["state"]);
        for (verb, params) in [("removeFeed", json!({ "feed_id": "none" })), ("deleteCategory", json!({ "id": "none" })), ("deleteTag", json!({ "tag_id": "none" })), ("markAllRead", json!({}))] {
            assert_eq!(ask(verb, params)["answer"], "refuse");
        }
    }
}
