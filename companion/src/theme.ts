/** The app's look: the phone's own (system), dark or light — kept, and followed live when "system". */
export type Theme = "system" | "dark" | "light" | "oled";
const KEY = "companion.theme";

export const theme = (): Theme => (localStorage.getItem(KEY) as Theme | null) ?? "system";

const media = window.matchMedia("(prefers-color-scheme: light)");

export function applyTheme(t: Theme = theme()) {
  const light = t === "light" || (t === "system" && media.matches);
  document.documentElement.classList.toggle("light", light);
  // OLED: true black, so the screen's pixels are off where nothing is shown.
  document.documentElement.classList.toggle("oled", t === "oled");
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", light ? "#f2f2f5" : t === "oled" ? "#000000" : "#101318");
}

export function setTheme(t: Theme) {
  localStorage.setItem(KEY, t);
  applyTheme(t);
}

media.addEventListener("change", () => applyTheme());
applyTheme();

// ───────── the wallpaper's colours (Android 12+), when the person wants them ─────────
const WALL = "companion.wallpaper";
export const wallpaperColours = () => localStorage.getItem(WALL) === "1";

export async function applyWallpaper(on = wallpaperColours()) {
  const root = document.documentElement.style;
  for (const v of ["--accent", "--brand2", "--intellect"]) root.removeProperty(v);
  if (!on) return;
  const { invoke } = await import("@tauri-apps/api/core");
  const c = await invoke<{ accent?: string; accentLight?: string; second?: string; secondLight?: string }>("system_colors").catch(() => ({}) as Record<string, string>);
  const light = document.documentElement.classList.contains("light");
  const a = light ? c.accentLight : c.accent;
  const b = light ? c.secondLight : c.second;
  if (a) root.setProperty("--accent", a);
  if (b) {
    root.setProperty("--brand2", b);
    root.setProperty("--intellect", b);
  }
}

export function setWallpaper(on: boolean) {
  localStorage.setItem(WALL, on ? "1" : "0");
  void applyWallpaper(on);
}
void applyWallpaper();
