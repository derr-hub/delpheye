/** The app's look: the phone's own (system), dark or light — kept, and followed live when "system". */
export type Theme = "system" | "dark" | "light";
const KEY = "companion.theme";

export const theme = (): Theme => (localStorage.getItem(KEY) as Theme | null) ?? "system";

const media = window.matchMedia("(prefers-color-scheme: light)");

export function applyTheme(t: Theme = theme()) {
  const light = t === "light" || (t === "system" && media.matches);
  document.documentElement.classList.toggle("light", light);
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", light ? "#f2f2f5" : "#101318");
}

export function setTheme(t: Theme) {
  localStorage.setItem(KEY, t);
  applyTheme(t);
}

media.addEventListener("change", () => applyTheme());
applyTheme();
