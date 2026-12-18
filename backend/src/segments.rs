//! Block segments of an article body, for structure-safe translations (owner, 2026-12-18,
//! decision P2: block-level).
//!
//! An agent never rewrites HTML. It gets each block's text (heading, paragraph, list item,
//! caption, quote, table cell) with the block's inline tags as numbered markers:
//! `<n>…</n>` for a paired tag (`<a>`, `<em>`, …) and `<n/>` for a void one (`<img>`, `<br>`).
//! Image `alt` texts are their own segments. The backend puts the translated text back into the
//! original HTML: every tag is copied byte for byte from the source, only text changes and is
//! escaped, so pictures, links and order cannot be lost.

use std::collections::{HashMap, HashSet};

/// One block's text, or one image's alt text, as an agent sees it.
#[derive(Debug, Clone)]
pub(super) struct Segment {
    pub(super) id: String,
    pub(super) kind: &'static str,
    pub(super) text: String,
}

#[derive(Debug, Clone)]
enum Tok {
    Text(usize, usize),
    Open { name: String, start: usize, end: usize, void: bool },
    Close { name: String, start: usize, end: usize },
    /// Comments, doctypes and raw elements (`<script>` … `</script>`), kept as one unit.
    Opaque(usize, usize),
}

impl Tok {
    fn span(&self) -> (usize, usize) {
        match self {
            Tok::Text(start, end) | Tok::Opaque(start, end) => (*start, *end),
            Tok::Open { start, end, .. } | Tok::Close { start, end, .. } => (*start, *end),
        }
    }
}

const VOID: &[&str] = &["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"];
const RAW: &[&str] = &["script", "style", "textarea", "svg", "math", "noscript", "template"];
const BLOCKS: &[(&str, &str)] = &[
    ("h1", "heading"), ("h2", "heading"), ("h3", "heading"), ("h4", "heading"), ("h5", "heading"), ("h6", "heading"),
    ("p", "paragraph"), ("li", "item"), ("dt", "item"), ("dd", "item"), ("figcaption", "caption"), ("caption", "caption"),
    ("blockquote", "quote"), ("td", "cell"), ("th", "cell"), ("address", "paragraph"), ("summary", "heading"),
];
const CONTAINERS: &[&str] = &[
    "article", "aside", "body", "details", "div", "dl", "fieldset", "figure", "footer", "form", "header", "html", "main",
    "nav", "ol", "pre", "section", "table", "tbody", "tfoot", "thead", "tr", "ul",
];

fn block_kind(name: &str) -> Option<&'static str> {
    BLOCKS.iter().find(|(tag, _)| *tag == name).map(|(_, kind)| *kind)
}

fn is_structural(name: &str) -> bool {
    block_kind(name).is_some() || CONTAINERS.contains(&name)
}

fn tag_end(html: &str, from: usize) -> usize {
    let mut quote: Option<u8> = None;
    for (offset, &b) in html.as_bytes()[from..].iter().enumerate() {
        match (quote, b) {
            (Some(q), b) if b == q => quote = None,
            (Some(_), _) => {}
            (None, b'"') | (None, b'\'') => quote = Some(b),
            (None, b'>') => return from + offset + 1,
            _ => {}
        }
    }
    html.len()
}

fn tag_name(html: &str, from: usize) -> String {
    html[from..]
        .chars()
        .take_while(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == ':')
        .collect::<String>()
        .to_ascii_lowercase()
}

fn tokenize(html: &str) -> Vec<Tok> {
    let lower = html.to_ascii_lowercase();
    let bytes = html.as_bytes();
    let mut toks = Vec::new();
    let mut i = 0;
    while i < html.len() {
        let Some(found) = html[i..].find('<') else {
            toks.push(Tok::Text(i, html.len()));
            break;
        };
        let lt = i + found;
        if lt > i {
            toks.push(Tok::Text(i, lt));
        }
        let rest = &lower[lt..];
        if rest.starts_with("<!--") {
            let end = rest.find("-->").map_or(html.len(), |e| lt + e + 3);
            toks.push(Tok::Opaque(lt, end));
            i = end;
        } else if rest.starts_with("<!") || rest.starts_with("<?") {
            let end = tag_end(html, lt + 1);
            toks.push(Tok::Opaque(lt, end));
            i = end;
        } else if rest.starts_with("</") && bytes.get(lt + 2).is_some_and(|b| b.is_ascii_alphabetic()) {
            let end = tag_end(html, lt + 2);
            toks.push(Tok::Close { name: tag_name(html, lt + 2), start: lt, end });
            i = end;
        } else if bytes.get(lt + 1).is_some_and(|b| b.is_ascii_alphabetic()) {
            let name = tag_name(html, lt + 1);
            let end = tag_end(html, lt + 1);
            if RAW.contains(&name.as_str()) {
                let close = lower[end..].find(&format!("</{name}")).map(|c| end + c);
                let stop = close.map_or(html.len(), |c| tag_end(html, c + 2));
                toks.push(Tok::Opaque(lt, stop));
                i = stop;
            } else {
                let void = VOID.contains(&name.as_str()) || html[lt..end].trim_end_matches('>').ends_with('/');
                toks.push(Tok::Open { name, start: lt, end, void });
                i = end;
            }
        } else {
            toks.push(Tok::Text(lt, lt + 1));
            i = lt + 1;
        }
    }
    toks
}

/// An element: its open token, the token its content ends before (its close tag, or the token
/// that closed it implicitly, or the end), its close token when written, and child elements.
struct El {
    name: String,
    open: usize,
    inner_end: usize,
    close: Option<usize>,
    children: Vec<usize>,
}

fn elements(toks: &[Tok]) -> Vec<El> {
    let mut els: Vec<El> = Vec::new();
    let mut stack: Vec<usize> = Vec::new();
    let end_at = |els: &mut Vec<El>, stack: &mut Vec<usize>, at: usize| {
        if let Some(top) = stack.pop() {
            els[top].inner_end = at;
        }
    };
    for (index, tok) in toks.iter().enumerate() {
        match tok {
            Tok::Open { name, void, .. } => {
                // A block start closes an open <p>; a new <li> closes the previous one.
                if is_structural(name) {
                    while stack.last().is_some_and(|&top| els[top].name == "p") {
                        end_at(&mut els, &mut stack, index);
                    }
                }
                if name == "li" {
                    if let Some(pos) = stack.iter().rposition(|&e| els[e].name == "li") {
                        if !stack[pos..].iter().any(|&e| matches!(els[e].name.as_str(), "ul" | "ol")) {
                            while stack.len() > pos {
                                end_at(&mut els, &mut stack, index);
                            }
                        }
                    }
                }
                let id = els.len();
                els.push(El { name: name.clone(), open: index, inner_end: index + 1, close: None, children: Vec::new() });
                if let Some(&parent) = stack.last() {
                    els[parent].children.push(id);
                }
                if !*void {
                    stack.push(id);
                }
            }
            Tok::Close { name, .. } => {
                if let Some(pos) = stack.iter().rposition(|&e| els[e].name == *name) {
                    while stack.len() > pos + 1 {
                        end_at(&mut els, &mut stack, index);
                    }
                    let id = stack.pop().unwrap_or_default();
                    els[id].inner_end = index;
                    els[id].close = Some(index);
                }
            }
            _ => {}
        }
    }
    while !stack.is_empty() {
        end_at(&mut els, &mut stack, toks.len());
    }
    els
}

fn has_structural_descendant(els: &[El], id: usize) -> bool {
    els[id].children.iter().any(|&c| is_structural(&els[c].name) || has_structural_descendant(els, c))
}

/// A marker inside a block: a paired inline tag or a void unit (a void tag, an opaque unit, an
/// unpaired tag).
#[derive(Debug, Clone, Copy)]
enum Mark {
    Pair(usize, usize),
    Void(usize),
}

struct BlockPlan {
    id: String,
    kind: &'static str,
    open: usize,
    inner_end: usize,
    marks: Vec<Mark>,
    text: String,
    lead: String,
    trail: String,
}

struct Plan {
    toks: Vec<Tok>,
    blocks: Vec<BlockPlan>,
    /// Alt segments: id → token index of the `<img>`.
    alts: Vec<(String, usize, String)>,
}

fn collapse(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn plan(html: &str) -> Plan {
    let toks = tokenize(html);
    let els = elements(&toks);
    let mut blocks = Vec::new();
    for (id, el) in els.iter().enumerate() {
        let Some(kind) = block_kind(&el.name) else { continue };
        if has_structural_descendant(&els, id) {
            continue;
        }
        let inner = (el.open + 1)..el.inner_end;
        // Pair inline tags inside the block.
        let mut pairs: HashMap<usize, usize> = HashMap::new();
        let mut open_stack: Vec<usize> = Vec::new();
        for t in inner.clone() {
            match &toks[t] {
                Tok::Open { void: false, .. } => open_stack.push(t),
                Tok::Close { name, .. } => {
                    if let Some(pos) = open_stack.iter().rposition(|&o| matches!(&toks[o], Tok::Open { name: n, .. } if n == name)) {
                        let o = open_stack.remove(pos);
                        pairs.insert(o, t);
                    }
                }
                _ => {}
            }
        }
        let closers: HashSet<usize> = pairs.values().copied().collect();
        let mut marks = Vec::new();
        let mut index_of: HashMap<usize, usize> = HashMap::new();
        let mut raw = String::new();
        for t in inner.clone() {
            match &toks[t] {
                Tok::Text(start, end) => raw.push_str(&super::reader::decode(&html[*start..*end])),
                Tok::Open { .. } if pairs.contains_key(&t) => {
                    marks.push(Mark::Pair(t, pairs[&t]));
                    index_of.insert(t, marks.len());
                    raw.push_str(&format!("<{}>", marks.len()));
                }
                _ if closers.contains(&t) => {
                    let opener = pairs.iter().find(|(_, &c)| c == t).map(|(&o, _)| o).unwrap_or_default();
                    raw.push_str(&format!("</{}>", index_of.get(&opener).copied().unwrap_or_default()));
                }
                _ => {
                    marks.push(Mark::Void(t));
                    raw.push_str(&format!("<{}/>", marks.len()));
                }
            }
        }
        let text_only: String = inner.clone().filter_map(|t| match &toks[t] {
            Tok::Text(start, end) => Some(&html[*start..*end]),
            _ => None,
        }).collect();
        if text_only.trim().is_empty() {
            continue;
        }
        let first = inner.clone().next().map(|t| &toks[t]);
        let last = inner.clone().last().map(|t| &toks[t]);
        let lead = match first {
            Some(Tok::Text(start, end)) => html[*start..*end].chars().take_while(|c| c.is_whitespace()).collect(),
            _ => String::new(),
        };
        let trail = match last {
            Some(Tok::Text(start, end)) => {
                let text = &html[*start..*end];
                text[text.trim_end().len()..].to_owned()
            }
            _ => String::new(),
        };
        blocks.push(BlockPlan { id: String::new(), kind, open: el.open, inner_end: el.inner_end, marks, text: collapse(&raw), lead, trail });
    }
    blocks.sort_by_key(|b| b.open);
    for (n, block) in blocks.iter_mut().enumerate() {
        block.id = format!("s{}", n + 1);
    }
    let mut alts = Vec::new();
    for (index, tok) in toks.iter().enumerate() {
        if let Tok::Open { name, start, end, .. } = tok {
            if name == "img" {
                if let Some(alt) = attr_value(&html[*start..*end], "alt").filter(|a| !a.trim().is_empty()) {
                    alts.push((format!("a{}", alts.len() + 1), index, super::reader::decode(alt.trim())));
                }
            }
        }
    }
    Plan { toks, blocks, alts }
}

/// The block and alt segments of `html`, blocks in document order, then alts.
pub(super) fn segments(html: &str) -> Vec<Segment> {
    let plan = plan(html);
    let mut out: Vec<Segment> = plan.blocks.iter().map(|b| Segment { id: b.id.clone(), kind: b.kind, text: b.text.clone() }).collect();
    out.extend(plan.alts.iter().map(|(id, _, alt)| Segment { id: id.clone(), kind: "alt", text: alt.clone() }));
    out
}

/// The span of an attribute's value inside a tag (without quotes), case-insensitive name.
fn attr_span(tag: &str, wanted: &str) -> Option<(usize, usize)> {
    let bytes = tag.as_bytes();
    let mut i = tag.find(|c: char| c.is_whitespace())?;
    while i < tag.len() {
        while i < tag.len() && (bytes[i].is_ascii_whitespace() || bytes[i] == b'/') {
            i += 1;
        }
        let name_start = i;
        while i < tag.len() && !bytes[i].is_ascii_whitespace() && !matches!(bytes[i], b'=' | b'>' | b'/') {
            i += 1;
        }
        let name = &tag[name_start..i];
        if name.is_empty() {
            break;
        }
        while i < tag.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i < tag.len() && bytes[i] == b'=' {
            i += 1;
            while i < tag.len() && bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            let (start, end) = if i < tag.len() && matches!(bytes[i], b'"' | b'\'') {
                let quote = bytes[i];
                let start = i + 1;
                let end = tag[start..].find(quote as char).map_or(tag.len(), |e| start + e);
                i = (end + 1).min(tag.len());
                (start, end)
            } else {
                let start = i;
                while i < tag.len() && !bytes[i].is_ascii_whitespace() && bytes[i] != b'>' {
                    i += 1;
                }
                (start, i)
            };
            if name.eq_ignore_ascii_case(wanted) {
                return Some((start, end));
            }
        }
    }
    None
}

fn attr_value<'t>(tag: &'t str, wanted: &str) -> Option<&'t str> {
    attr_span(tag, wanted).map(|(start, end)| &tag[start..end])
}

fn escape_text(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

fn escape_attr(text: &str) -> String {
    escape_text(text).replace('"', "&quot;")
}

enum Item {
    Text(String),
    Open(usize),
    Close(usize),
    Void(usize),
}

/// Splits a translated segment into text and markers (`<n>`, `</n>`, `<n/>`); any other `<` is text.
fn items(text: &str) -> Vec<Item> {
    let mut out = Vec::new();
    let mut buf = String::new();
    let mut rest = text;
    while let Some(lt) = rest.find('<') {
        buf.push_str(&rest[..lt]);
        let after = &rest[lt + 1..];
        let (closing, body) = after.strip_prefix('/').map_or((false, after), |b| (true, b));
        let digits: String = body.chars().take_while(|c| c.is_ascii_digit()).collect();
        let tail = &body[digits.len()..];
        let parsed = (!digits.is_empty()).then(|| digits.parse::<usize>().ok()).flatten();
        match (parsed, closing, tail.starts_with('>'), tail.starts_with("/>")) {
            (Some(n), false, true, _) => {
                out.push(Item::Text(std::mem::take(&mut buf)));
                out.push(Item::Open(n));
                rest = &tail[1..];
            }
            (Some(n), true, true, _) => {
                out.push(Item::Text(std::mem::take(&mut buf)));
                out.push(Item::Close(n));
                rest = &tail[1..];
            }
            (Some(n), false, _, true) => {
                out.push(Item::Text(std::mem::take(&mut buf)));
                out.push(Item::Void(n));
                rest = &tail[2..];
            }
            _ => {
                buf.push('<');
                rest = after;
            }
        }
    }
    buf.push_str(rest);
    out.push(Item::Text(buf));
    out
}

fn check_markers(block: &BlockPlan, items: &[Item]) -> bool {
    let mut seen = vec![0u8; block.marks.len() + 1];
    let mut stack: Vec<usize> = Vec::new();
    for item in items {
        match *item {
            Item::Open(n) => {
                if !matches!(block.marks.get(n.wrapping_sub(1)), Some(Mark::Pair(..))) || seen[n] != 0 {
                    return false;
                }
                seen[n] = 1;
                stack.push(n);
            }
            Item::Close(n) => {
                if stack.pop() != Some(n) {
                    return false;
                }
                seen[n] = 2;
            }
            Item::Void(n) => {
                if !matches!(block.marks.get(n.wrapping_sub(1)), Some(Mark::Void(_))) || seen[n] != 0 {
                    return false;
                }
                seen[n] = 2;
            }
            Item::Text(_) => {}
        }
    }
    stack.is_empty() && seen[1..].iter().all(|&s| s == 2)
}

fn marker_list(block: &BlockPlan) -> String {
    block.marks.iter().enumerate().map(|(i, m)| match m {
        Mark::Pair(..) => format!("<{n}>…</{n}>", n = i + 1),
        Mark::Void(_) => format!("<{}/>", i + 1),
    }).collect::<Vec<_>>().join(" ")
}

/// `html` with every segment's text replaced by `translations` (id → text). Every segment id is
/// required, none other is accepted, and each block must keep its markers. Tags are copied
/// from the source unchanged; text is escaped.
pub(super) fn rebuild(html: &str, translations: &HashMap<String, String>) -> Result<String, String> {
    let plan = plan(html);
    let expected: Vec<&str> = plan.blocks.iter().map(|b| b.id.as_str()).chain(plan.alts.iter().map(|(id, _, _)| id.as_str())).collect();
    let missing: Vec<&str> = expected.iter().copied().filter(|id| !translations.contains_key(*id)).collect();
    if !missing.is_empty() {
        return Err(format!("Missing segments: {}. Translate every segment of getArticleSegments.", missing.join(", ")));
    }
    let mut unknown: Vec<&str> = translations.keys().map(String::as_str).filter(|id| !expected.contains(id)).collect();
    if !unknown.is_empty() {
        unknown.sort_unstable();
        return Err(format!("Unknown segments: {}. Use only the ids of getArticleSegments.", unknown.join(", ")));
    }
    let mut parsed: HashMap<usize, Vec<Item>> = HashMap::new();
    for block in &plan.blocks {
        let items = items(&translations[&block.id]);
        if !check_markers(block, &items) {
            return Err(format!("Segment {} must keep its markers exactly once and in pairs: {}", block.id, marker_list(block)));
        }
        parsed.insert(block.open, items);
    }
    let alt_of: HashMap<usize, &str> = plan.alts.iter().map(|(id, tok, _)| (*tok, translations[id].as_str())).collect();
    let tok_text = |index: usize| -> String {
        let (start, end) = plan.toks[index].span();
        let raw = &html[start..end];
        match alt_of.get(&index).and_then(|alt| attr_span(raw, "alt").map(|span| (alt, span))) {
            Some((alt, (s, e))) => format!("{}{}{}", &raw[..s], escape_attr(alt.trim()), &raw[e..]),
            None => raw.to_owned(),
        }
    };
    let mut out = String::with_capacity(html.len());
    let mut index = 0;
    while index < plan.toks.len() {
        match plan.blocks.iter().find(|b| b.open == index) {
            Some(block) => {
                out.push_str(&tok_text(index));
                out.push_str(&block.lead);
                for item in &parsed[&block.open] {
                    match *item {
                        Item::Text(ref text) => out.push_str(&escape_text(text)),
                        Item::Open(n) => if let Mark::Pair(open, _) = block.marks[n - 1] { out.push_str(&tok_text(open)) },
                        Item::Close(n) => if let Mark::Pair(_, close) = block.marks[n - 1] { out.push_str(&tok_text(close)) },
                        Item::Void(n) => if let Mark::Void(t) = block.marks[n - 1] { out.push_str(&tok_text(t)) },
                    }
                }
                out.push_str(&block.trail);
                index = block.inner_end;
            }
            None => {
                out.push_str(&tok_text(index));
                index += 1;
            }
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    const ARTICLE: &str = r#"<h1>Big News</h1><figure><img src="https://e/a.jpg" alt="A data center"><figcaption>Photo: Acme</figcaption></figure><p>Read <a href="https://e/r">the report</a> and <em>think</em>.</p><ul><li>One</li><li><p>Two</p></li></ul>"#;

    #[test]
    fn blocks_become_segments_with_inline_markers() {
        let segs = segments(ARTICLE);
        let view: Vec<(&str, &str, &str)> = segs.iter().map(|s| (s.id.as_str(), s.kind, s.text.as_str())).collect();
        assert_eq!(view, vec![
            ("s1", "heading", "Big News"),
            ("s2", "caption", "Photo: Acme"),
            ("s3", "paragraph", "Read <1>the report</1> and <2>think</2>."),
            ("s4", "item", "One"),
            ("s5", "paragraph", "Two"),
            ("a1", "alt", "A data center"),
        ]);
    }

    fn translations(pairs: &[(&str, &str)]) -> std::collections::HashMap<String, String> {
        pairs.iter().map(|(k, v)| ((*k).to_owned(), (*v).to_owned())).collect()
    }

    #[test]
    fn rebuild_keeps_every_tag_and_escapes_text() {
        let out = rebuild(ARTICLE, &translations(&[
            ("s1", "큰 소식"), ("s2", "사진: Acme"), ("s3", "<1>보고서</1>를 읽고 <2>생각</2>하세요 <b>."),
            ("s4", "하나"), ("s5", "둘"), ("a1", "데이터 센터 \"사진\""),
        ])).unwrap();
        assert_eq!(out, r#"<h1>큰 소식</h1><figure><img src="https://e/a.jpg" alt="데이터 센터 &quot;사진&quot;"><figcaption>사진: Acme</figcaption></figure><p><a href="https://e/r">보고서</a>를 읽고 <em>생각</em>하세요 &lt;b&gt;.</p><ul><li>하나</li><li><p>둘</p></li></ul>"#);
    }

    #[test]
    fn rebuild_refuses_missing_unknown_or_broken_markers() {
        let all = [("s1", "a"), ("s2", "b"), ("s3", "<1>c</1> <2>d</2>"), ("s4", "e"), ("s5", "f"), ("a1", "g")];
        let missing: Vec<_> = all.iter().filter(|(k, _)| *k != "s4").cloned().collect();
        let err = rebuild(ARTICLE, &translations(&missing)).unwrap_err();
        assert!(err.contains("s4"), "{err}");
        let mut extra = all.to_vec();
        extra.push(("s9", "x"));
        assert!(rebuild(ARTICLE, &translations(&extra)).unwrap_err().contains("s9"));
        let mut dropped = all.to_vec();
        dropped[2] = ("s3", "c d");
        let err = rebuild(ARTICLE, &translations(&dropped)).unwrap_err();
        assert!(err.contains("s3") && err.contains("<1>"), "{err}");
        let mut crossed = all.to_vec();
        crossed[2] = ("s3", "<1>c <2>d</1></2>");
        assert!(rebuild(ARTICLE, &translations(&crossed)).unwrap_err().contains("s3"));
    }

    #[test]
    fn void_tags_and_unclosed_paragraphs_survive() {
        let html = "<p>Line one<br>line two<img src=\"https://e/i.png\">\n<p>Second";
        let segs = segments(html);
        assert_eq!(segs.iter().map(|s| s.text.as_str()).collect::<Vec<_>>(), vec!["Line one<1/>line two<2/>", "Second"]);
        let out = rebuild(html, &translations(&[("s1", "첫 줄<1/>둘째 줄<2/>"), ("s2", "둘째")])).unwrap();
        assert_eq!(out, "<p>첫 줄<br>둘째 줄<img src=\"https://e/i.png\">\n<p>둘째");
    }

    #[test]
    fn scripts_and_empty_blocks_are_not_segments() {
        let html = "<p>  </p><script>var x = '<p>no</p>';</script><p>Yes &amp; more</p>";
        let segs = segments(html);
        assert_eq!(segs.iter().map(|s| (s.id.as_str(), s.text.as_str())).collect::<Vec<_>>(), vec![("s1", "Yes & more")]);
        let out = rebuild(html, &translations(&[("s1", "네")])).unwrap();
        assert_eq!(out, "<p>  </p><script>var x = '<p>no</p>';</script><p>네</p>");
    }
}
