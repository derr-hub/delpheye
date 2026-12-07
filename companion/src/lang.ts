/**
 * The app's language. The first time, the phone's own language if DelphEye speaks it, English otherwise; then
 * whatever was chosen in Settings. Every text is written in place as `L("українською", "in English")`, so a
 * screen reads in one language and nothing is ever left without words.
 */
export type Lang = "uk" | "en";
export type LangChoice = "system" | Lang;
const KEY = "companion.lang";
const SPOKEN: Lang[] = ["uk", "en"];

/** The phone's own language, if DelphEye speaks it; English otherwise. */
export function systemLang(langs: readonly string[] = navigator.languages?.length ? navigator.languages : [navigator.language]): Lang {
  for (const l of langs) {
    const code = l.toLowerCase().split("-")[0] as Lang;
    if (SPOKEN.includes(code)) return code;
  }
  return "en";
}

export const langChoice = (): LangChoice => {
  const v = localStorage.getItem(KEY);
  return v === "uk" || v === "en" ? v : "system";
};

let current: Lang = langChoice() === "system" ? systemLang() : (langChoice() as Lang);
document.documentElement.lang = current;

export const lang = () => current;
export const uk = () => current === "uk";
/** The text in the app's language. */
export const L = (ukText: string, enText: string) => (current === "uk" ? ukText : enText);
/** Locale for numbers and dates. */
export const locale = () => (current === "uk" ? "uk-UA" : "en-GB");

/** Changes the language; every screen is drawn again in it. */
export function setLang(choice: LangChoice) {
  if (choice === "system") localStorage.removeItem(KEY);
  else localStorage.setItem(KEY, choice);
  current = choice === "system" ? systemLang() : choice;
  document.documentElement.lang = current;
  window.dispatchEvent(new Event("companion:lang"));
}
