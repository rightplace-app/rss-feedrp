//! Reader extraction for the backend: the readable article of a publisher's
//! page, as HTML, without a DOM crate (the crate set has no HTML parser).
//!
//! The page extracts with Mozilla Readability in the browser
//! (`page/components/readerSource.ts`). This module is the backend's own
//! extractor for callers that have no browser (agents, schedules). It follows
//! the same idea: score the containers by the paragraphs they hold, penalise
//! link-heavy and boilerplate-named blocks, and keep a small allow-list of
//! tags. The result has the page's shape: `<h1>`, an optional `<address>`
//! line, an optional hero image, then the article body.

pub(super) struct Extracted {
    pub html: String,
    pub title: String,
    pub language: Option<String>,
}

/// The readable article of `body` (the publisher's page at `url`), or `None`
/// when the page holds no article text.
pub(super) fn extract(body: &str, url: &str) -> Option<Extracted> {
    let root = parse(body);
    let language = find_first(&root, "html")
        .and_then(|html| attr(html, "lang"))
        .map(str::trim)
        .filter(|lang| !lang.is_empty())
        .map(str::to_owned);

    let best = pick_container(&root)?;
    let meta = |keys: &[&str]| -> Option<String> {
        let mut found = Vec::new();
        collect(&root, &mut |el| {
            if el.tag == "meta" {
                let key = attr(el, "property").or_else(|| attr(el, "name")).or_else(|| attr(el, "itemprop"));
                if let (Some(key), Some(content)) = (key, attr(el, "content")) {
                    if keys.iter().any(|wanted| key.eq_ignore_ascii_case(wanted)) && !content.trim().is_empty() {
                        found.push(content.trim().to_owned());
                    }
                }
            }
        });
        found.into_iter().next()
    };

    let title = meta(&["og:title", "twitter:title"])
        .or_else(|| find_first(&root, "h1").map(text_of).filter(|text| !text.is_empty()))
        .or_else(|| find_first(&root, "title").map(text_of).filter(|text| !text.is_empty()))
        .unwrap_or_default();
    let byline = meta(&["author", "article:author"]);
    let site = meta(&["og:site_name"]);
    let hero = meta(&["og:image", "twitter:image", "image"]).and_then(|src| resolve(url, &src, false));

    let mut content = String::new();
    write_children(best, url, &title, &mut content, false);
    let content = content.trim().to_owned();
    if visible_len(&content) < 80 {
        return None;
    }

    let meta_line = [byline, site].into_iter().flatten().collect::<Vec<_>>().join(" · ");
    let meta_html = if meta_line.is_empty() {
        String::new()
    } else {
        format!("<address style=\"font-style: normal\">{}</address>", escape(&meta_line))
    };
    let hero_html = match hero {
        Some(hero) if !content.contains(&hero) => format!("<img src=\"{}\" alt=\"\" />", escape(&hero)),
        _ => String::new(),
    };
    let html = format!("<h1>{}</h1>{meta_html}{hero_html}{content}", escape(&title));
    Some(Extracted { html, title, language })
}

// ---------------------------------------------------------------------------
// A forgiving HTML tree.

struct Element {
    id: usize,
    tag: String,
    attrs: Vec<(String, String)>,
    children: Vec<Node>,
}

enum Node {
    Text(String),
    Element(Element),
}

const VOID: &[&str] = &["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"];
const RAW_TEXT: &[&str] = &["script", "style", "textarea", "title", "noscript", "template"];
const MAX_DEPTH: usize = 200;

fn parse(source: &str) -> Element {
    let bytes = source.as_bytes();
    let mut next_id = 1usize;
    let mut stack: Vec<Element> = vec![Element { id: 0, tag: "#root".into(), attrs: Vec::new(), children: Vec::new() }];
    let mut i = 0;
    let mut text_start = 0;

    fn flush(stack: &mut [Element], source: &str, from: usize, to: usize) {
        if to > from {
            let text = decode(&source[from..to]);
            if !text.is_empty() {
                stack.last_mut().unwrap().children.push(Node::Text(text));
            }
        }
    }
    fn close_to(stack: &mut Vec<Element>, index: usize) {
        while stack.len() > index {
            let done = stack.pop().unwrap();
            stack.last_mut().unwrap().children.push(Node::Element(done));
        }
    }

    while i < bytes.len() {
        if bytes[i] != b'<' {
            i += 1;
            continue;
        }
        let rest = &source[i..];
        if rest.starts_with("<!--") {
            flush(&mut stack, source, text_start, i);
            i = rest.find("-->").map_or(bytes.len(), |end| i + end + 3);
            text_start = i;
            continue;
        }
        let next = rest.as_bytes().get(1).copied().unwrap_or(0);
        if next == b'!' || next == b'?' {
            flush(&mut stack, source, text_start, i);
            i = rest.find('>').map_or(bytes.len(), |end| i + end + 1);
            text_start = i;
            continue;
        }
        let closing = next == b'/';
        let name_start = i + if closing { 2 } else { 1 };
        let name_end = source[name_start..]
            .find(|c: char| !(c.is_ascii_alphanumeric() || c == '-' || c == ':'))
            .map_or(source.len(), |n| name_start + n);
        if name_end == name_start {
            i += 1; // a lone `<` is text
            continue;
        }
        let tag = source[name_start..name_end].to_ascii_lowercase();
        let Some(tag_end) = find_tag_end(source, name_end) else { break };
        flush(&mut stack, source, text_start, i);

        if closing {
            if let Some(position) = stack.iter().rposition(|el| el.tag == tag) {
                if position > 0 {
                    close_to(&mut stack, position);
                }
            }
        } else {
            let (attrs, self_closing) = parse_attrs(&source[name_end..tag_end]);
            // A paragraph or list item ends where the next one starts.
            if matches!(tag.as_str(), "p" | "div" | "ul" | "ol" | "table" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "blockquote" | "pre" | "li" | "figure") {
                let top = stack.last().map(|el| el.tag.as_str());
                if top == Some("p") || (tag == "li" && top == Some("li")) {
                    let keep = stack.len() - 1;
                    close_to(&mut stack, keep);
                }
            }
            let element = Element { id: next_id, tag: tag.clone(), attrs, children: Vec::new() };
            next_id += 1;
            if VOID.contains(&tag.as_str()) || self_closing {
                stack.last_mut().unwrap().children.push(Node::Element(element));
            } else if RAW_TEXT.contains(&tag.as_str()) {
                let after = tag_end + 1;
                let lower_rest = source[after..].to_ascii_lowercase();
                let close = format!("</{tag}");
                let end = lower_rest.find(&close).map_or(source.len(), |n| after + n);
                let mut element = element;
                if tag == "title" || tag == "textarea" {
                    element.children.push(Node::Text(decode(&source[after..end])));
                }
                stack.last_mut().unwrap().children.push(Node::Element(element));
                let skip_to = source[end..].find('>').map_or(source.len(), |n| end + n + 1);
                i = skip_to;
                text_start = skip_to;
                continue;
            } else if stack.len() < MAX_DEPTH {
                stack.push(element);
            } else {
                stack.last_mut().unwrap().children.push(Node::Element(element));
            }
        }
        i = tag_end + 1;
        text_start = i;
    }
    flush(&mut stack, source, text_start, source.len().min(bytes.len()));
    close_to(&mut stack, 1);
    stack.pop().unwrap()
}

/// The index of the `>` that ends the tag whose name ended at `from`, skipping quoted values.
/// A Feed view card's preview of a kept Reader extraction.
pub(super) struct Preview {
    pub(super) excerpt: Option<String>,
    pub(super) image: Option<String>,
    pub(super) author_image: Option<String>,
}

const PREVIEW_CHARS: usize = 600;

/// The preview of kept Reader HTML: the article's text after its leading `<h1>` title and
/// `<address>` byline (600 characters, cut on a word), its first image that is not the
/// author's portrait, and the portrait.
pub(super) fn reader_preview(html: &str, author: Option<&str>) -> Preview {
    let author = author.map(str::trim).filter(|a| !a.is_empty());
    let author_image = author.and_then(|a| author_portrait(html, a));
    Preview { excerpt: preview_text(html), image: first_image(html, author), author_image }
}

fn first_image(html: &str, author: Option<&str>) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    let mut from = 0;
    while let Some(found) = lower[from..].find("<img") {
        let start = from + found + 4;
        let end = find_tag_end(html, start)?;
        let (attrs, _) = parse_attrs(&html[start..end]);
        let get = |name: &str| attrs.iter().find(|(key, _)| key == name).map(|(_, value)| value.as_str());
        let is_portrait = match (author, get("alt").map(str::trim)) {
            (Some(author), Some(alt)) => alt.eq_ignore_ascii_case(author),
            _ => false,
        };
        if !is_portrait {
            if let Some(src) = get("src").filter(|src| src.starts_with("https://") || src.starts_with("http://")) {
                return Some(src.to_owned());
            }
        }
        from = end;
    }
    None
}

/// Tags inside a line of text; a preview adds no space where they start or end.
const INLINE_TAGS: &[&str] = &["a", "abbr", "b", "bdi", "bdo", "cite", "code", "data", "dfn", "em", "i", "kbd", "mark", "q", "s", "samp", "small", "span", "strong", "sub", "sup", "time", "u", "var"];

fn preview_text(html: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    // Skip the extraction's own title and byline at the start.
    let mut start = 0;
    loop {
        let rest = lower[start..].trim_start();
        let at = lower.len() - rest.len();
        let skipped = ["h1", "address"].iter().find_map(|tag| {
            rest.starts_with(&format!("<{tag}")).then(|| lower[at..].find(&format!("</{tag}>")).map(|e| at + e + tag.len() + 3)).flatten()
        });
        match skipped {
            Some(next) => start = next,
            None => break,
        }
    }
    let mut text = String::new();
    let mut i = start;
    while i < html.len() {
        if html.as_bytes()[i] == b'<' {
            // An inline tag (a link, emphasis) sits inside a word or sentence: no space for it.
            let name: String = lower[i + 1..].trim_start_matches('/').chars().take_while(|c| c.is_ascii_alphanumeric()).collect();
            let inline = INLINE_TAGS.contains(&name.as_str());
            let dropped = ["script", "style", "noscript", "figcaption"].iter().find_map(|tag| {
                lower[i..].starts_with(&format!("<{tag}")).then(|| lower[i..].find(&format!("</{tag}>")).map(|e| i + e + tag.len() + 3)).flatten()
            });
            i = match dropped.or_else(|| find_tag_end(html, i + 1).map(|e| e + 1)) {
                Some(next) => next,
                None => break,
            };
            if !inline {
                text.push(' ');
            }
            continue;
        }
        let next = html[i..].find('<').map_or(html.len(), |n| i + n);
        text.push_str(&html[i..next]);
        i = next;
    }
    let text = decode(&text).split_whitespace().collect::<Vec<_>>().join(" ");
    if text.is_empty() {
        return None;
    }
    if text.chars().count() <= PREVIEW_CHARS {
        return Some(text);
    }
    let cut: String = text.chars().take(PREVIEW_CHARS).collect();
    let cut = match cut.rfind(' ') {
        Some(space) if space > cut.len() / 2 => &cut[..space],
        _ => cut.as_str(),
    };
    Some(format!("{}…", cut.trim_end()))
}

/// The author's portrait in kept Reader HTML: the first http(s) `<img>` whose alt text is the
/// author's name (publishers put the byline photo there). None when the page has none.
pub(super) fn author_portrait(html: &str, author: &str) -> Option<String> {
    let author = author.trim();
    if author.is_empty() {
        return None;
    }
    // ASCII lowercasing keeps byte offsets, so positions found here index `html`.
    let lower = html.to_ascii_lowercase();
    let mut from = 0;
    while let Some(found) = lower[from..].find("<img") {
        let start = from + found + 4;
        let end = find_tag_end(html, start)?;
        let (attrs, _) = parse_attrs(&html[start..end]);
        let get = |name: &str| attrs.iter().find(|(key, _)| key == name).map(|(_, value)| value.as_str());
        if get("alt").map(str::trim).is_some_and(|alt| alt.eq_ignore_ascii_case(author)) {
            if let Some(src) = get("src").filter(|src| src.starts_with("https://") || src.starts_with("http://")) {
                return Some(src.to_owned());
            }
        }
        from = end;
    }
    None
}

fn find_tag_end(source: &str, from: usize) -> Option<usize> {
    let mut quote: Option<u8> = None;
    for (offset, &b) in source.as_bytes()[from..].iter().enumerate() {
        match (quote, b) {
            (Some(q), b) if b == q => quote = None,
            (Some(_), _) => {}
            (None, b'"') | (None, b'\'') => quote = Some(b),
            (None, b'>') => return Some(from + offset),
            _ => {}
        }
    }
    None
}

fn parse_attrs(text: &str) -> (Vec<(String, String)>, bool) {
    let self_closing = text.trim_end().ends_with('/');
    let mut attrs = Vec::new();
    let mut rest = text.trim_start();
    while !rest.is_empty() {
        let name_end = rest.find(|c: char| c.is_whitespace() || c == '=' || c == '/' || c == '>').unwrap_or(rest.len());
        if name_end == 0 {
            rest = rest[1..].trim_start();
            continue;
        }
        let name = rest[..name_end].to_ascii_lowercase();
        rest = rest[name_end..].trim_start();
        let mut value = String::new();
        if let Some(after) = rest.strip_prefix('=') {
            let after = after.trim_start();
            if let Some(quote) = after.chars().next().filter(|c| *c == '"' || *c == '\'') {
                let inner = &after[1..];
                let end = inner.find(quote).unwrap_or(inner.len());
                value = decode(&inner[..end]);
                rest = inner[(end + 1).min(inner.len())..].trim_start();
            } else {
                let end = after.find(|c: char| c.is_whitespace() || c == '>').unwrap_or(after.len());
                value = decode(&after[..end]);
                rest = after[end..].trim_start();
            }
        }
        if !attrs.iter().any(|(existing, _)| existing == &name) {
            attrs.push((name, value));
        }
    }
    (attrs, self_closing)
}

fn attr<'e>(el: &'e Element, name: &str) -> Option<&'e str> {
    el.attrs.iter().find(|(key, _)| key == name).map(|(_, value)| value.as_str())
}

fn find_first<'e>(el: &'e Element, tag: &str) -> Option<&'e Element> {
    for child in &el.children {
        if let Node::Element(child) = child {
            if child.tag == tag {
                return Some(child);
            }
            if let Some(found) = find_first(child, tag) {
                return Some(found);
            }
        }
    }
    None
}

fn collect<'e>(el: &'e Element, visit: &mut dyn FnMut(&'e Element)) {
    for child in &el.children {
        if let Node::Element(child) = child {
            visit(child);
            collect(child, visit);
        }
    }
}

/// The text of an element, whitespace collapsed.
fn text_of(el: &Element) -> String {
    let mut out = String::new();
    gather_text(el, &mut out);
    collapse(&out)
}

fn gather_text(el: &Element, out: &mut String) {
    for child in &el.children {
        match child {
            Node::Text(text) => out.push_str(text),
            Node::Element(child) if !is_dropped(child) => {
                gather_text(child, out);
                if matches!(child.tag.as_str(), "p" | "div" | "br" | "li" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6") {
                    out.push(' ');
                }
            }
            Node::Element(_) => {}
        }
    }
}

fn collapse(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

// ---------------------------------------------------------------------------
// Choosing the article container.

const POSITIVE: &[&str] = &["article", "content", "post", "entry", "story", "body", "text", "main", "prose", "markdown"];
const NEGATIVE_PREFIX: &[&str] = &[
    "comment", "sidebar", "share", "social", "related", "newsletter", "subscri", "promo", "advert", "sponsor",
    "cookie", "popup", "modal", "breadcrumb", "footer", "navig", "toolbar", "recommend", "outbrain", "taboola",
    "masthead", "banner", "widget", "disqus", "signup", "paywall",
];
const NEGATIVE_EXACT: &[&str] = &["nav", "ad", "ads", "menu", "header", "meta", "tags", "byline-extras"];

fn hint_tokens(el: &Element) -> Vec<String> {
    let mut tokens = Vec::new();
    for name in ["class", "id"] {
        if let Some(value) = attr(el, name) {
            // Utility-class frameworks write arbitrary values (`[--nav-width:var(--header)]`,
            // `md:grid-cols-1`); only plain class names say what a block is.
            for word in value.split_whitespace().filter(|word| !word.contains(['[', '(', ':', '@'])) {
                for token in word.split(|c: char| !c.is_ascii_alphanumeric()) {
                    if !token.is_empty() {
                        tokens.push(token.to_ascii_lowercase());
                    }
                }
            }
        }
    }
    tokens
}

/// A block named like boilerplate. One that holds the page's `<article>` or `<main>` is the
/// page itself, whatever it is called.
fn is_negative(el: &Element) -> bool {
    hint_tokens(el)
        .iter()
        .any(|token| NEGATIVE_EXACT.contains(&token.as_str()) || NEGATIVE_PREFIX.iter().any(|prefix| token.starts_with(prefix)))
        && find_first(el, "article").is_none()
        && find_first(el, "main").is_none()
}

fn class_weight(el: &Element) -> f64 {
    let tokens = hint_tokens(el);
    let mut weight = 0.0;
    if is_negative(el) {
        weight -= 25.0;
    }
    if tokens.iter().any(|token| POSITIVE.iter().any(|word| token == word)) {
        weight += 25.0;
    }
    weight
}

fn is_dropped(el: &Element) -> bool {
    matches!(
        el.tag.as_str(),
        "script" | "style" | "noscript" | "template" | "nav" | "aside" | "footer" | "form" | "button" | "input" | "select"
            | "textarea" | "iframe" | "svg" | "canvas" | "object" | "embed" | "video" | "audio" | "dialog" | "menu" | "head"
            | "title" | "meta" | "link"
    ) || attr(el, "hidden").is_some()
        || attr(el, "aria-hidden") == Some("true")
}

fn link_text_len(el: &Element) -> usize {
    let mut total = 0;
    for child in &el.children {
        if let Node::Element(child) = child {
            if is_dropped(child) {
                continue;
            }
            total += if child.tag == "a" { text_of(child).chars().count() } else { link_text_len(child) };
        }
    }
    total
}

fn pick_container(root: &Element) -> Option<&Element> {
    let mut scores: Vec<f64> = Vec::new();
    let mut elements: Vec<Option<&Element>> = Vec::new();
    let mut path: Vec<usize> = Vec::new();
    score_walk(root, &mut path, &mut scores, &mut elements);

    let mut best: Option<(&Element, f64)> = None;
    for slot in elements.iter().flatten() {
        let el = *slot;
        if !matches!(el.tag.as_str(), "article" | "main" | "section" | "div" | "td" | "body") {
            continue;
        }
        let mut score = scores.get(el.id).copied().unwrap_or(0.0);
        if score <= 0.0 {
            continue;
        }
        score += class_weight(el);
        if el.tag == "article" {
            score += 15.0;
        }
        let total = text_of(el).chars().count().max(1);
        let density = (link_text_len(el) as f64 / total as f64).min(1.0);
        score *= 1.0 - density;
        if best.map_or(true, |(_, top)| score > top) {
            best = Some((el, score));
        }
    }
    best.map(|(el, _)| el).filter(|el| text_of(el).chars().count() >= 140)
}

fn score_walk<'e>(el: &'e Element, path: &mut Vec<usize>, scores: &mut Vec<f64>, elements: &mut Vec<Option<&'e Element>>) {
    if scores.len() <= el.id {
        scores.resize(el.id + 1, 0.0);
        elements.resize(el.id + 1, None);
    }
    elements[el.id] = Some(el);
    if is_dropped(el) || (is_negative(el) && el.tag != "body") {
        return;
    }
    if matches!(el.tag.as_str(), "p" | "pre" | "blockquote") {
        let text = text_of(el);
        let len = text.chars().count();
        if len >= 25 {
            let points = 1.0 + text.matches(',').count() as f64 + (len / 100).min(3) as f64;
            if let Some(parent) = path.last().copied() {
                add(scores, parent, points);
            }
            if path.len() >= 2 {
                add(scores, path[path.len() - 2], points / 2.0);
            }
        }
    }
    path.push(el.id);
    for child in &el.children {
        if let Node::Element(child) = child {
            score_walk(child, path, scores, elements);
        }
    }
    path.pop();
}

fn add(scores: &mut Vec<f64>, id: usize, points: f64) {
    if scores.len() <= id {
        scores.resize(id + 1, 0.0);
    }
    scores[id] += points;
}

// ---------------------------------------------------------------------------
// Writing the kept HTML.

const KEEP: &[&str] = &[
    "p", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "blockquote", "pre", "code", "em", "strong", "b", "i", "u", "s",
    "del", "ins", "sub", "sup", "br", "hr", "table", "thead", "tbody", "tfoot", "tr", "th", "td", "figure", "figcaption", "img",
    "a", "q", "cite", "mark", "small", "dl", "dt", "dd",
];

fn write_children(el: &Element, base: &str, title: &str, out: &mut String, in_pre: bool) {
    for child in &el.children {
        match child {
            Node::Text(text) => {
                if in_pre {
                    out.push_str(&escape(text));
                } else {
                    // Runs of whitespace become one space; a space after an inline tag stays.
                    let collapsed: String = {
                        let mut s = String::with_capacity(text.len());
                        let mut space = text.starts_with(char::is_whitespace) && !out.is_empty() && !out.ends_with(char::is_whitespace);
                        for c in text.chars() {
                            if c.is_whitespace() {
                                space = true;
                            } else {
                                if space {
                                    s.push(' ');
                                }
                                space = false;
                                s.push(c);
                            }
                        }
                        if space && !s.is_empty() {
                            s.push(' ');
                        }
                        s
                    };
                    out.push_str(&escape(&collapsed));
                }
            }
            Node::Element(child) => write_element(child, base, title, out, in_pre),
        }
    }
}

fn write_element(el: &Element, base: &str, title: &str, out: &mut String, in_pre: bool) {
    if is_dropped(el) {
        return;
    }
    if is_negative(el) {
        // Boilerplate-named blocks go unless they hold a lot of plain text.
        let total = text_of(el).chars().count();
        if total < 400 || (link_text_len(el) as f64 / total.max(1) as f64) > 0.4 {
            return;
        }
    }
    if el.tag == "img" {
        let src = ["src", "data-src", "data-original", "data-lazy-src"]
            .iter()
            .filter_map(|name| attr(el, name))
            .find(|value| !value.trim().is_empty() && !value.trim_start().starts_with("data:"))
            .and_then(|value| resolve(base, value, false));
        if let Some(src) = src {
            let alt = attr(el, "alt").unwrap_or("");
            out.push_str(&format!("<img src=\"{}\" alt=\"{}\" />", escape(&src), escape(alt)));
        }
        return;
    }
    if !KEEP.contains(&el.tag.as_str()) {
        write_children(el, base, title, out, in_pre);
        return;
    }
    if matches!(el.tag.as_str(), "br" | "hr") {
        out.push_str(&format!("<{} />", el.tag));
        return;
    }
    let mut inner = String::new();
    write_children(el, base, title, &mut inner, in_pre || el.tag == "pre");
    let has_content = !inner.trim().is_empty();
    if !has_content {
        return;
    }
    if el.tag == "h1" && collapse(&text_of(el)).eq_ignore_ascii_case(title) {
        return; // the title is written once, above the body
    }
    if el.tag == "a" {
        match attr(el, "href").and_then(|href| resolve(base, href, true)) {
            Some(href) => out.push_str(&format!("<a href=\"{}\">{}</a>", escape(&href), inner)),
            None => out.push_str(&inner),
        }
        return;
    }
    if matches!(el.tag.as_str(), "p" | "li" | "blockquote" | "figure" | "figcaption" | "td" | "th")
        && !inner.contains("<img")
        && visible_len(&inner) == 0
    {
        return;
    }
    out.push_str(&format!("<{tag}>{inner}</{tag}>", tag = el.tag));
}

/// The characters of a string of HTML outside its tags, without whitespace.
fn visible_len(html: &str) -> usize {
    let mut in_tag = false;
    let mut count = 0;
    for c in html.chars() {
        match c {
            '<' => in_tag = true,
            '>' => in_tag = false,
            c if !in_tag && !c.is_whitespace() => count += 1,
            _ => {}
        }
    }
    count
}

// ---------------------------------------------------------------------------
// Text and URLs.

fn escape(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

pub(super) fn decode(text: &str) -> String {
    if !text.contains('&') {
        return text.to_owned();
    }
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find('&') {
        out.push_str(&rest[..start]);
        let after = &rest[start + 1..];
        let decoded = after.find(';').filter(|end| *end <= 10).and_then(|end| {
            let name = &after[..end];
            let value = match name {
                "amp" => Some('&'),
                "lt" => Some('<'),
                "gt" => Some('>'),
                "quot" => Some('"'),
                "apos" => Some('\''),
                "nbsp" => Some(' '),
                "ndash" => Some('–'),
                "mdash" => Some('—'),
                "hellip" => Some('…'),
                "lsquo" => Some('‘'),
                "rsquo" => Some('’'),
                "ldquo" => Some('“'),
                "rdquo" => Some('”'),
                "laquo" => Some('«'),
                "raquo" => Some('»'),
                "bull" => Some('•'),
                "middot" => Some('·'),
                "copy" => Some('©'),
                "reg" => Some('®'),
                "trade" => Some('™'),
                _ => name.strip_prefix('#').and_then(|number| {
                    let code = match number.strip_prefix(['x', 'X']) {
                        Some(hex) => u32::from_str_radix(hex, 16).ok(),
                        None => number.parse().ok(),
                    };
                    code.and_then(char::from_u32)
                }),
            };
            value.map(|c| (c, end))
        });
        match decoded {
            Some((c, end)) => {
                out.push(c);
                rest = &after[end + 1..];
            }
            None => {
                out.push('&');
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out
}

fn scheme_of(url: &str) -> Option<&str> {
    let end = url.find(':')?;
    let scheme = &url[..end];
    let valid = !scheme.is_empty()
        && scheme.chars().next().unwrap().is_ascii_alphabetic()
        && scheme.chars().all(|c| c.is_ascii_alphanumeric() || c == '+' || c == '-' || c == '.');
    valid.then_some(scheme)
}

/// `href` made absolute against `base`; only http(s) (and mailto for links) survive.
fn resolve(base: &str, href: &str, allow_mailto: bool) -> Option<String> {
    let href = href.trim();
    if href.is_empty() || href.starts_with('#') {
        return None;
    }
    if let Some(scheme) = scheme_of(href) {
        let scheme = scheme.to_ascii_lowercase();
        return (scheme == "http" || scheme == "https" || (allow_mailto && scheme == "mailto")).then(|| href.to_owned());
    }
    let base = base.split(['#']).next().unwrap_or(base);
    let scheme_end = base.find("://")?;
    let scheme = &base[..scheme_end];
    if let Some(rest) = href.strip_prefix("//") {
        return Some(format!("{scheme}://{rest}"));
    }
    let after_scheme = scheme_end + 3;
    let origin_end = base[after_scheme..].find(['/', '?']).map_or(base.len(), |n| after_scheme + n);
    let origin = &base[..origin_end];
    if href.starts_with('/') {
        return Some(normalize(origin, href));
    }
    if href.starts_with('?') {
        let path = base[origin_end..].split('?').next().unwrap_or("");
        return Some(format!("{origin}{path}{href}"));
    }
    let path = base[origin_end..].split('?').next().unwrap_or("");
    let dir = path.rfind('/').map_or("/", |n| &path[..=n]);
    Some(normalize(origin, &format!("{dir}{href}")))
}

/// Resolves `.` and `..` segments of the path part (the query and fragment are kept).
fn normalize(origin: &str, path_and_rest: &str) -> String {
    let split = path_and_rest.find(['?', '#']).unwrap_or(path_and_rest.len());
    let (path, rest) = path_and_rest.split_at(split);
    let mut segments: Vec<&str> = Vec::new();
    for segment in path.split('/') {
        match segment {
            "." => {}
            ".." => {
                segments.pop();
            }
            other => segments.push(other),
        }
    }
    let mut joined = segments.join("/");
    if !joined.starts_with('/') {
        joined.insert(0, '/');
    }
    format!("{origin}{joined}{rest}")
}

#[cfg(test)]
mod tests {
    use super::*;

    const PAGE: &str = r#"<!doctype html><html lang="en-US"><head>
<title>Ignored &amp; site name</title>
<meta property="og:title" content="Senators grill the Commerce Secretary">
<meta property="og:site_name" content="The Daily Example">
<meta name="author" content="Pat Writer">
<meta property="og:image" content="/img/hero.jpg">
<script>var secret = "<p>not content</p>";</script><style>p{color:red}</style></head>
<body>
<nav class="main-nav"><a href="/a">Home</a><a href="/b">World</a><a href="/c">Tech</a></nav>
<div class="sidebar"><p>Subscribe to our newsletter for updates, deals, and more updates each week.</p></div>
<div id="page"><article class="post-body">
<h1>Senators grill the Commerce Secretary</h1>
<p>Commerce Secretary Howard Lutnick faced a skeptical, often openly contemptuous panel of senators on Tuesday, and over three hours his attempt to redirect blame mostly fell flat.</p>
<p>Lawmakers on both sides of the aisle questioned his fitness for the job, told him he was hurting the country, and asked whether he sat at the &quot;kiddie table&quot;. See <a href="/policy/story-2">the earlier story</a> and <a href="javascript:alert(1)">bad link</a>.</p>
<figure><img data-src="../img/photo.jpg" alt="Hearing room"><figcaption>The hearing room</figcaption></figure>
<p>Second&nbsp;paragraph with enough words to count as article text, including commas, clauses, and details.</p>
</article>
<div class="comments"><p>First! This comment is long enough to look like a paragraph, honestly, really.</p></div>
</div>
<footer><p>Copyright notice and other footer text that is quite long, with commas, and details.</p></footer>
</body></html>"#;

    #[test]
    fn extracts_the_article_with_page_shaped_html() {
        let out = extract(PAGE, "https://news.example.com/politics/2026/story-1").expect("article");
        assert_eq!(out.title, "Senators grill the Commerce Secretary");
        assert_eq!(out.language.as_deref(), Some("en-US"));
        assert!(out.html.starts_with("<h1>Senators grill the Commerce Secretary</h1>"));
        assert!(out.html.contains("<address style=\"font-style: normal\">Pat Writer · The Daily Example</address>"));
        assert!(out.html.contains("<img src=\"https://news.example.com/img/hero.jpg\" alt=\"\" />"));
        assert!(out.html.contains("<p>Commerce Secretary Howard Lutnick faced"));
        assert!(out.html.contains("&quot;kiddie table&quot;"));
        assert!(out.html.contains("<a href=\"https://news.example.com/policy/story-2\">the earlier story</a>"));
        assert!(out.html.contains("<img src=\"https://news.example.com/politics/img/photo.jpg\" alt=\"Hearing room\" />"));
        assert!(out.html.contains("<figcaption>The hearing room</figcaption>"));
        assert!(out.html.contains("Second paragraph"));
        // A space between an inline tag and the next word stays.
        assert!(out.html.contains("</a> and bad link"), "{}", out.html);
        // The page's own headline is written once.
        assert_eq!(out.html.matches("<h1>").count(), 1);
    }

    #[test]
    fn leaves_out_boilerplate_and_unsafe_markup() {
        let out = extract(PAGE, "https://news.example.com/politics/2026/story-1").unwrap();
        for forbidden in ["newsletter", "Home", "First!", "Copyright", "secret", "color:red", "javascript:", "<script", "<nav"] {
            assert!(!out.html.contains(forbidden), "{forbidden} leaked into {}", out.html);
        }
        assert!(out.html.contains("bad link"), "the text of a dropped link stays");
    }

    #[test]
    fn utility_class_wrappers_do_not_hide_the_article() {
        let para = "A paragraph of real article text, with commas, clauses, and enough words to count. ";
        let page = format!(
            "<html><body><div class=\"[--top:var(--header-height)] shell\"><main><article class=\"flex gap-12\"><div class=\"col-span-full md:col-start-2\"><p>{}</p><p>{}</p></div></article></main></div><div class=\"site-header\"><a href=\"/\">Home</a></div></body></html>",
            para.repeat(3),
            para.repeat(2)
        );
        let out = extract(&page, "https://x.example/post").expect("article");
        assert!(out.html.contains("A paragraph of real article text"));
        assert!(!out.html.contains("Home"));
    }

    #[test]
    fn a_page_without_article_text_gives_nothing() {
        assert!(extract("<html><body><nav><a href=\"/\">Home</a></nav><p>Short.</p></body></html>", "https://x.example/").is_none());
        assert!(extract("", "https://x.example/").is_none());
    }

    #[test]
    fn broken_markup_does_not_panic() {
        let junk = "<div><p>Unclosed <b>bold <i>italic</div></span></p><p <a href=\"x\" <<<>>> & &#xZZ; &unknown; <![CDATA[x]]> <!-- never closed";
        let _ = extract(junk, "https://x.example/");
        let deep = "<div>".repeat(5000) + &"<p>text that is long enough to be a paragraph, with commas, and more words.</p>".repeat(5);
        let _ = extract(&deep, "https://x.example/");
    }

    #[test]
    fn urls_resolve_like_a_browser_and_keep_only_safe_schemes() {
        let base = "https://a.example/dir/page.html?x=1#top";
        assert_eq!(resolve(base, "/root.png", false).as_deref(), Some("https://a.example/root.png"));
        assert_eq!(resolve(base, "img/a.png", false).as_deref(), Some("https://a.example/dir/img/a.png"));
        assert_eq!(resolve(base, "../up.png", false).as_deref(), Some("https://a.example/up.png"));
        assert_eq!(resolve(base, "//cdn.example/c.png", false).as_deref(), Some("https://cdn.example/c.png"));
        assert_eq!(resolve(base, "?page=2", false).as_deref(), Some("https://a.example/dir/page.html?page=2"));
        assert_eq!(resolve(base, "mailto:a@b.c", true).as_deref(), Some("mailto:a@b.c"));
        assert_eq!(resolve(base, "mailto:a@b.c", false), None);
        assert_eq!(resolve(base, "javascript:alert(1)", true), None);
        assert_eq!(resolve(base, "data:image/png;base64,AAAA", false), None);
        assert_eq!(resolve(base, "#frag", true), None);
    }

    #[test]
    fn reader_preview_skips_title_and_byline_and_the_portrait() {
        let html = r#"<h1>T</h1><address>Jane Doe · Site</address><img src="https://e/hero.jpg" alt=""><p><img alt="Jane Doe" src="https://e/jane.jpg">Body &amp; more</p><script>x()</script>"#;
        let preview = reader_preview(html, Some("Jane Doe"));
        assert_eq!(preview.excerpt.as_deref(), Some("Body & more"));
        assert_eq!(preview.image.as_deref(), Some("https://e/hero.jpg"));
        assert_eq!(preview.author_image.as_deref(), Some("https://e/jane.jpg"));
        let portrait_first = r#"<p><img alt="Jane Doe" src="https://e/jane.jpg"><img src="https://e/hero.jpg"></p>"#;
        assert_eq!(reader_preview(portrait_first, Some("jane doe")).image.as_deref(), Some("https://e/hero.jpg"));
        let long = format!("<p>{}</p>", "word ".repeat(200));
        let excerpt = reader_preview(&long, None).excerpt.unwrap();
        assert!(excerpt.chars().count() <= 601 && excerpt.ends_with('…') && !excerpt.ends_with(" …"));
        assert!(reader_preview("<h1>Only a title</h1>", None).excerpt.is_none());
    }

    #[test]
    fn author_portrait_is_the_image_named_after_the_author() {
        let html = r#"<h1>T</h1><img src="https://e/hero.jpg" alt=""><p><a href="/a"><img alt="Stevie Bonifield" width="36" src="https://e/s.jpg?a=1&amp;b=2"></a></p>"#;
        assert_eq!(author_portrait(html, " stevie bonifield "), Some("https://e/s.jpg?a=1&b=2".into()));
        assert_eq!(author_portrait(html, "Someone Else"), None);
        assert_eq!(author_portrait(r#"<img alt="A" src="data:x">"#, "A"), None);
        assert_eq!(author_portrait(html, ""), None);
    }

    #[test]
    fn entities_decode() {
        assert_eq!(decode("a &amp; b &lt;c&gt; &#39;d&#x27; &rsquo; &nope; &"), "a & b <c> 'd' ’ &nope; &");
    }
}
