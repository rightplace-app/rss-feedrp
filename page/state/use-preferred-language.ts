// Preferred language is a shared setting (SDK `useSharedSetting`): the Language section, the
// article list and the reading pane follow one row and hear each change at once. The value
// used to live in each page's applet-state snapshot, where a page that never heard the change
// kept the old language and could save it back.
//
// The pages still read `preferredLanguageAtom`; this hook keeps it equal to the shared value.
// The first page whose snapshot holds a language carries it over, once.

import { useCallback, useEffect } from "react";
import { useSharedSetting, type AppletCtx, type AppletStateApi } from "@rightplace/applet-sdk/v2";
import { preferredLanguageAtom } from "./atoms.js";

const APPLET_ID = "@rightplace/rss-feed";

// Without a resourceId the setting is the Applet's own, not one Resource's.
const appletWideCache = new WeakMap<AppletCtx, { sdk: AppletCtx["sdk"] }>();
function appletWide(ctx: AppletCtx): { sdk: AppletCtx["sdk"] } {
  let wide = appletWideCache.get(ctx);
  if (!wide) {
    wide = { sdk: ctx.sdk };
    appletWideCache.set(ctx, wide);
  }
  return wide;
}

// `undefined`: no shared row yet (or an unreadable one). Saved values are a language or null.
function parseLanguage(raw: unknown): string | null | undefined {
  if (raw === null) return null;
  return typeof raw === "string" && raw.length > 0 ? raw : undefined;
}

export function usePreferredLanguage(
  ctx: AppletCtx,
  state: AppletStateApi & { hydrated: boolean },
): (language: string | null) => void {
  // One language for the whole Applet: every Resource and page follows it.
  const [shared, setShared, loaded] = useSharedSetting<string | null | undefined>(appletWide(ctx), {
    appletId: APPLET_ID,
    name: "preferredLanguage",
    fallback: undefined,
    parse: parseLanguage,
  });
  const legacy = state.useAtomValue(preferredLanguageAtom);
  const setAtom = state.useSetAtom(preferredLanguageAtom);

  useEffect(() => {
    if (!loaded || !state.hydrated) return;
    if (shared === undefined) {
      // First run after the move: carry a snapshot's language into the shared row. A snapshot
      // without one (another Resource, or one not read yet) writes nothing: the row would
      // otherwise say "Original" for every page before the one that held the language ran.
      if (legacy) {
        void setShared(legacy).catch((error: unknown) => {
          console.warn("[rss-feed] saving the preferred language failed", error);
        });
      }
      return;
    }
    if (shared !== legacy) setAtom(shared);
  }, [loaded, state.hydrated, shared, legacy, setShared, setAtom]);

  return useCallback((language: string | null) => {
    setAtom(language);
    void setShared(language).catch((error: unknown) => {
      console.warn("[rss-feed] saving the preferred language failed", error);
    });
  }, [setAtom, setShared]);
}
