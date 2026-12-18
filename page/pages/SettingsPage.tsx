// RSS Resource settings: the "Language" section of the host's Settings modal (applet.json
// `tabs[]` entry `language` with `mountApplet`). A section of its own fills the modal's panel;
// embedded in the host's Settings card the framed page was a short box that clipped and closed
// its dropdown (owner, 2026-12-18: Applet settings go in their own left-menu section).
// Values live in this Resource's applet state.
import { useCallback } from "react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@rightplace/ui";
import type { AppletStateApi } from "@rightplace/applet-sdk/v2";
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

export default function SettingsPage({ state, onPreferredLanguage }: {
  state: AppletStateApi;
  /** Saves the shared setting every page of the Applet follows (use-preferred-language.ts). */
  onPreferredLanguage: (language: string | null) => void;
}) {
  const preferred = state.useAtomValue(preferredLanguageAtom);
  const setPreferred = useCallback((value: string) => {
    onPreferredLanguage(value === ORIGINAL ? null : value);
  }, [onPreferredLanguage]);
  const options = preferred && !LANGUAGES.includes(preferred) ? [preferred, ...LANGUAGES] : LANGUAGES;
  return (
    <div className="comp-rss-settings flex flex-col gap-4 p-4">
      <div className="comp-rss-settings__row flex flex-col gap-1.5">
        <label className="comp-rss-settings__label font-semibold" htmlFor="rss-preferred-language">Preferred language</label>
        <p className="comp-rss-settings__hint opacity-70">
          Articles, summaries and list titles show this language when a translation or summary in it is saved. Otherwise they show the original.
        </p>
        <div className="comp-rss-settings__control" style={{ maxWidth: 280 }}>
          <Select value={preferred ?? ORIGINAL} onValueChange={setPreferred}>
            <SelectTrigger id="rss-preferred-language" aria-label="Preferred language">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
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
