/**
 * Render arbitrary error values from `ctx.methods.*` invocations as a
 * user-readable string. Hook rejections come back wrapped multiple times:
 *
 *   {error:{code:"METHOD_INTERNAL_ERROR",
 *           details:{errorMessage:"{\"error\":{\"code\":\"METHOD_VALIDATION_FAILED\",
 *                                            \"message\":\"...\",
 *                                            \"details\":{\"issues\":[...]}}}"},
 *           message:"applet internal error: ..."}}
 *
 * We peel the JSON-string `details.errorMessage` layers until we hit the
 * innermost `code` + `message` (and `details.issues` for validation
 * failures), then format something the user can act on.
 *
 * Always pair this with a `console.error(rawError)` so engineering still
 * sees the full envelope.
 */

interface Inner {
  code?: string;
  message?: string;
  details?: { errorMessage?: string; issues?: unknown; phase?: string };
}

function tryParseJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

function pickInner(raw: unknown): Inner | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const candidate = (o.error && typeof o.error === "object") ? (o.error as Record<string, unknown>) : o;
  return candidate as Inner;
}

function unwrap(err: unknown): Inner {
  let cur: unknown = err;
  for (let i = 0; i < 6; i++) {
    if (typeof cur === "string") {
      const parsed = tryParseJson(cur);
      if (parsed === null) return { message: cur };
      cur = parsed;
      continue;
    }
    const inner = pickInner(cur);
    if (!inner) break;
    const wrapped = inner.details?.errorMessage;
    if (typeof wrapped === "string") {
      const parsed = tryParseJson(wrapped);
      if (parsed) {
        cur = parsed;
        continue;
      }
    }
    return inner;
  }
  return {};
}

function humanizeIssue(raw: string): string {
  const colon = raw.indexOf(":");
  const field = colon >= 0 ? raw.slice(0, colon).trim() : "";
  const msg = (colon >= 0 ? raw.slice(colon + 1) : raw).trim();
  const cap = field
    ? field.charAt(0).toUpperCase() + field.slice(1).toLowerCase()
    : "";
  const lower = msg.toLowerCase();
  // Common Zod-ish messages
  if (lower === "invalid url" || lower === "invalid_url") {
    return cap ? `${cap.replace(/url/i, "URL")} is not a valid URL.` : "URL is not valid.";
  }
  if (lower === "required" || lower === "is required") {
    return cap ? `${cap} is required.` : "This field is required.";
  }
  if (lower.startsWith("expected ")) {
    return cap ? `${cap}: ${msg}` : msg;
  }
  return cap ? `${cap}: ${msg}` : msg;
}

export function formatError(err: unknown): string {
  if (err instanceof Error) {
    // Error.message often contains the full JSON envelope (Tauri stringifies)
    const parsed = tryParseJson(err.message);
    if (parsed) {
      const inner = unwrap(parsed);
      const fromInner = renderInner(inner);
      if (fromInner) return fromInner;
    }
    return err.message || "Something went wrong.";
  }
  const inner = unwrap(err);
  const rendered = renderInner(inner);
  if (rendered) return rendered;
  if (typeof err === "string") return err;
  return "Something went wrong.";
}

function renderInner(inner: Inner): string | null {
  if (inner.code === "METHOD_VALIDATION_FAILED") {
    const issues = inner.details?.issues;
    if (Array.isArray(issues) && issues.length > 0) {
      return issues
        .map((it) => (typeof it === "string" ? humanizeIssue(it) : ""))
        .filter(Boolean)
        .join("\n");
    }
  }
  if (inner.message && typeof inner.message === "string" && inner.message.trim() !== "") {
    return inner.message;
  }
  if (inner.code && typeof inner.code === "string") return inner.code;
  return null;
}
