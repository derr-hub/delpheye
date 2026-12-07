import { extra } from "./i18nExtra";
import i18n from "i18next";
import { initReactI18next } from "react-i18next";

import { uk, en } from "./locales";

const LANG_KEY = "delpheye.lang";

/** The language chosen last time, read before the app starts (a module's language comes later). */
const WANTED = (() => {
  try {
    return localStorage.getItem(LANG_KEY);
  } catch {
    return null;
  }
})();
export const wantedLang = () => WANTED;

function initialLang(): "uk" | "en" {
  try {
    const saved = localStorage.getItem(LANG_KEY);
    if (saved === "uk" || saved === "en") return saved;
  } catch {
    /* storage unavailable */
  }
  // First start: the language Windows uses. Ukrainian for uk/ru/be, English otherwise.
  const langs = (navigator.languages?.length ? navigator.languages : [navigator.language]).map((l) => l.toLowerCase());
  return langs.some((l) => l.startsWith("uk") || l.startsWith("ru") || l.startsWith("be")) ? "uk" : "en";
}

i18n.use(initReactI18next).init({
  resources: { uk: { translation: uk }, en: { translation: en } },
  lng: initialLang(),
  fallbackLng: "en",
  interpolation: { escapeValue: false },
});
// 0.8.0's texts live in their own file and are merged in, deep.
for (const [lng, bundle] of Object.entries(extra)) i18n.addResourceBundle(lng, "translation", bundle, true, true);

i18n.on("languageChanged", (lng) => {
  document.documentElement.lang = lng;
  try {
    localStorage.setItem(LANG_KEY, lng);
  } catch {
    /* storage unavailable */
  }
});

export default i18n;

// Another DelphEye window (the overlay) changed the language: follow it here too.
if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    if (e.key === LANG_KEY && e.newValue && /^[a-z-]{2,8}$/.test(e.newValue) && e.newValue !== i18n.language && i18n.hasResourceBundle(e.newValue, "translation")) i18n.changeLanguage(e.newValue);
  });
}
