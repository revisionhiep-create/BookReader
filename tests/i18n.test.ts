import { afterEach, describe, expect, it, vi } from "vitest";
import de from "../src/i18n/de";
import { en, type TranslationKey } from "../src/i18n/en";
import es from "../src/i18n/es";
import fr from "../src/i18n/fr";
import {
  SUPPORTED_LANGUAGES,
  detectSystemLanguage,
  getLanguageMeta,
  isSupportedLanguage,
  t,
  tVoiceAge,
  tVoiceDesc,
  tVoiceGender,
} from "../src/i18n";
import itLocale from "../src/i18n/it";
import nl from "../src/i18n/nl";
import pt from "../src/i18n/pt";

const LOCALES = {
  en,
  de,
  es,
  fr,
  it: itLocale,
  nl,
  pt,
} as const;

function extractPlaceholders(text: string): string[] {
  const matches = text.match(/\{(\w+)\}/g) ?? [];
  return Array.from(new Set(matches)).sort();
}

describe("i18n translations and helpers", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps exact key parity, non-empty values, and matching placeholders across all 7 locales", () => {
    const enKeys = (Object.keys(en) as TranslationKey[]).sort();
    expect(SUPPORTED_LANGUAGES.map((l) => l.code).sort()).toEqual(
      Object.keys(LOCALES).sort(),
    );

    for (const [code, dict] of Object.entries(LOCALES)) {
      const keys = (Object.keys(dict) as TranslationKey[]).sort();
      expect(keys, `key parity mismatch for ${code}`).toEqual(enKeys);

      for (const key of enKeys) {
        const value = dict[key];
        expect(value.trim().length, `empty translation for ${code}.${key}`).toBeGreaterThan(0);
        expect(
          extractPlaceholders(value),
          `placeholder mismatch for ${code}.${key}`,
        ).toEqual(extractPlaceholders(en[key]));
      }
    }
  });

  it("interpolates placeholders and preserves unknown placeholders", () => {
    expect(t("en", "toast_model_ready", { model: "Phonon 31M" })).toBe("Phonon 31M ready!");
    expect(t("en", "setup_file_progress", { current: 2 })).toBe("File 2 / {total}");
  });

  it("validates supported language codes and falls back safely in getLanguageMeta", () => {
    expect(isSupportedLanguage("fr")).toBe(true);
    expect(isSupportedLanguage("xx")).toBe(false);
    expect(isSupportedLanguage(null)).toBe(false);
    expect(getLanguageMeta("de").englishName).toBe("German");
    expect(getLanguageMeta("xx" as "en").code).toBe("en");
  });

  it("detects system language from navigator.languages and falls back to en", () => {
    vi.stubGlobal("navigator", {
      languages: ["xx-YY", "pt-BR", "en-US"],
      language: "en-US",
    });
    expect(detectSystemLanguage()).toBe("pt");

    vi.stubGlobal("navigator", {
      languages: ["ja-JP"],
      language: "ja-JP",
    });
    expect(detectSystemLanguage()).toBe("en");
  });

  it("translates voice descriptions, gender, and age labels", () => {
    expect(tVoiceGender("fr", "female")).not.toBe("");
    expect(tVoiceAge("es", "Adult")).not.toBe("");
    expect(tVoiceDesc("en", "unknown-voice-id", "Fallback")).toBe("Fallback");
  });
});
