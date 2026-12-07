// What a browser has and jsdom does not, for the interface's tests.
import i18n from "../i18n";

if (!window.matchMedia) {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
}
// Ukrainian, as most people here use it; a test switches when it checks English.
await i18n.changeLanguage("uk");
