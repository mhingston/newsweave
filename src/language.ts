import { franc } from "franc-min";

/** Returns the detected ISO 639-3 language, or undefined when the text is too short/uncertain. */
export function detectLanguage(text: string): string | undefined {
  const sample = text.replace(/https?:\/\/\S+/g, " ").replace(/\s+/g, " ").trim();
  if (sample.length < 100) return undefined;
  const language = franc(sample.slice(0, 10_000), { minLength: 100 });
  return language === "und" ? undefined : language;
}

export function isEnglishSource(title: string, text: string): boolean {
  const language = detectLanguage(`${title}\n${text}`);
  return language === undefined || language === "eng";
}
