// "Copy context": hands a feed, a tag or an article to the user's agent as a short rpid
// (`ctx.sdk.contextIds`), read with `rprp context`. Modelled on the Task and Email Applets'
// copyContext. Copying the same item again answers the same rpid (`reuse`): the match is on kind,
// text and references, so `text` holds only ids and fixed addresses, never a title (a renamed
// feed or tag stays the same item). The same request is put on each item as `data-rp-context`,
// so dragging it onto Agent Chat (or any context drop target) gives the same rpid.
import type { AppletCtx } from "@rightplace/applet-sdk/v2";

const TTL_SECONDS = 30 * 86_400;
const APPLET = "@rightplace/rss-feed";

export interface ContextRequest {
  kind: string;
  title: string;
  refs: { type: string; id: string; resourceId?: string; projectId?: string; label?: string }[];
  text: string;
  ttlSeconds: number;
  reuse: boolean;
}

export interface Board { resourceId: string; projectId?: string }

export function boardOf(ctx: AppletCtx): Board {
  return { resourceId: ctx.resourceId ?? "", ...(ctx.projectId ? { projectId: ctx.projectId } : {}) };
}

function run(verb: string, resourceId: string, args: Record<string, unknown> = {}): string {
  return `rprp execute --id ${APPLET}.${verb} --args '${JSON.stringify({ resourceId, ...args })}'`;
}

function request(board: Board, kind: string, type: string, id: string, title: string, text: string[]): ContextRequest {
  const { resourceId, projectId } = board;
  return {
    kind,
    title: title.slice(0, 100),
    refs: [
      { type, id, resourceId, label: title.slice(0, 200) },
      { type: "resource", id: resourceId, ...(projectId ? { projectId } : {}) },
    ],
    text: text.join("\n"),
    ttlSeconds: TTL_SECONDS,
    reuse: true,
  };
}

export function feedContext(board: Board, feed: { id: string; title: string; url: string }): ContextRequest {
  const { resourceId } = board;
  return request(board, "rss.feed", "rss.feed", feed.id, feed.title || feed.url, [
    `An RSS feed in a RightPlace RSS Feed Applet: ${feed.url} (feed_id ${feed.id}).`,
    `Its articles, newest first: ${run("listArticles", resourceId, { feed_id: feed.id, limit: 50 })}`,
    `All feeds: ${run("listFeeds", resourceId)}`,
    "Changing or removing feeds needs the user's word.",
  ]);
}

export function tagContext(board: Board, tag: { id: string; name: string }): ContextRequest {
  const { resourceId } = board;
  return request(board, "rss.tag", "rss.tag", tag.id, tag.name, [
    `A tag on articles in a RightPlace RSS Feed Applet (tag_id ${tag.id}).`,
    `Its articles: ${run("listArticlesByTag", resourceId, { tag_id: tag.id })}`,
    `All tags with counts: ${run("listTagsWithCount", resourceId)}`,
    "Tagging or renaming needs the user's word.",
  ]);
}

export function articleContext(board: Board, article: { id: string; title: string | null; link: string | null }): ContextRequest {
  const { resourceId } = board;
  return request(board, "rss.article", "rss.article", article.id, article.title?.trim() || "(untitled)", [
    `An article in a RightPlace RSS Feed Applet (article_id ${article.id}${article.link ? `, ${article.link}` : ""}).`,
    `Its details: ${run("getArticle", resourceId, { article_id: article.id })}`,
    `Its text: ${run("getArticleContent", resourceId, { article_id: article.id })}`,
    "A translation, summary or statistics you make for it is saved on the article (setArticleTranslation, setArticleSummary, setArticleStats; skill enrich-rss-article), not only answered in the chat.",
  ]);
}

/** What goes on the clipboard: the Task Applet's line, readable inside a sentence. */
export const contextLine = (name: string, rpid: string) => `“${name}” (${rpid}, read it with \`rprp context ${rpid}\`)`;

/** The same facts without an rpid, for a host that cannot make one. */
export const contextText = (input: ContextRequest) => `“${input.title}”\n${input.text}`;

/** Make the rpid and write the line; returns the rpid, or null when the host made none. */
export async function copyContext(ctx: AppletCtx, input: ContextRequest): Promise<string | null> {
  const made = await ctx.sdk.contextIds?.create(input).catch(() => null);
  const rpid = made?.rpid ?? null;
  if (!ctx.sdk.clipboard) throw new Error("This host has no clipboard for Applets.");
  await ctx.sdk.clipboard.write(rpid ? contextLine(input.title, rpid) : contextText(input));
  return rpid;
}

/** The `data-rp-context` attribute of an item: the same request as its "Copy context". */
export function contextAttr(req: ContextRequest): { "data-rp-context": string } {
  const { kind, title, refs, text, ttlSeconds } = req;
  return { "data-rp-context": JSON.stringify({ kind, title, refs, text, ttlSeconds }) };
}
