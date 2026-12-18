// RSS Resource settings, mounted by the host's Settings modal (applet.json `tabs[]`
// entry `settings` with `mountApplet`). Values live in this Resource's applet state.
import { useCallback, useEffect, useRef, useState } from "react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@rightplace/ui";
import type { AppletCtx, AppletStateApi } from "@rightplace/applet-sdk/v2";
import { preferredLanguageAtom } from "../state/atoms.js";

const ORIGINAL = "original";
const LANGUAGES = [
  "ko", "en", "ja", "zh-hans", "zh-hant", "es", "fr", "de", "pt", "it", "ru", "vi", "id", "th", "ar", "hi",
  "tr", "nl", "pl", "sv", "da", "nb", "fi", "cs", "el", "he", "hu", "ro", "uk", "ms", "fil", "bn", "ta",
  "te", "ur", "fa", "sk", "bg", "hr", "sr", "ca", "lt", "lv", "et", "sw",
];

function languageLabel(language: string) {
  const name = (locale: string) => {
    try {
      return new Intl.DisplayNames([locale], { type: "language" }).of(language) ?? language;
    } catch {
      return language;
    }
  };
  const native = name(language);
  const english = name("en");
  return native === english ? native : `${native} · ${english}`;
}

/** Room asked for below the content while the language menu is open: a framed view cannot draw outside itself. */
const MENU_ROOM = 320;

export default function SettingsPage({ ctx, state }: { ctx: AppletCtx; state: AppletStateApi }) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  // Ask the host for this view's height (its content, plus room for the open menu).
  useEffect(() => {
    const el = rootRef.current;
    const setHeight = ctx.view?.setHeight;
    if (!el || !setHeight) return;
    const report = () => setHeight.call(ctx.view, Math.ceil(el.scrollHeight) + (menuOpen ? MENU_ROOM : 0));
    report();
    const observer = new ResizeObserver(report);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ctx, menuOpen]);
  const preferred = state.useAtomValue(preferredLanguageAtom);
  const setPreferredAtom = state.useSetAtom(preferredLanguageAtom);
  const setPreferred = useCallback((value: string) => {
    setPreferredAtom(value === ORIGINAL ? null : value);
    void state.flush();
  }, [setPreferredAtom, state]);
  const options = preferred && !LANGUAGES.includes(preferred) ? [preferred, ...LANGUAGES] : LANGUAGES;
  return (
    <div ref={rootRef} className="comp-rss-settings flex flex-col gap-4 p-4">
      <div className="comp-rss-settings__row flex flex-col gap-1.5">
        <label className="comp-rss-settings__label font-semibold" htmlFor="rss-preferred-language">Preferred language</label>
        <p className="comp-rss-settings__hint opacity-70">
          Articles, summaries and list titles show this language when a translation or summary in it is saved. Otherwise they show the original.
        </p>
        <div className="comp-rss-settings__control" style={{ maxWidth: 280 }}>
          <Select value={preferred ?? ORIGINAL} onValueChange={setPreferred} onOpenChange={setMenuOpen}>
            <SelectTrigger id="rss-preferred-language" aria-label="Preferred language">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper" style={{ maxHeight: MENU_ROOM - 16 }}>
              <SelectItem value={ORIGINAL}>Original</SelectItem>
              {options.map((language) => (
                <SelectItem value={language} key={language}>{languageLabel(language)}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
    </div>
  );
}
