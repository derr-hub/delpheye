import { haptic } from "./ui";
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import "./theme";

// In a desktop browser under `vite dev` (not in the app), a stand-in for Tauri talks to the real PC.
if (import.meta.env.DEV && !("__TAURI_INTERNALS__" in window)) await import("./devstub");
const { App } = await import("./App");

/** A new language draws every screen again in it. */
function Root() {
  const [n, setN] = useState(0);
  useEffect(() => {
    const again = () => setN((x) => x + 1);
    window.addEventListener("companion:lang", again);
    return () => window.removeEventListener("companion:lang", again);
  }, []);
  return <App key={n} />;
}

// A light tap felt on every button (2.0): the app answers the finger, not only the eye.
document.addEventListener("click", (e) => {
  if ((e.target as HTMLElement).closest("button, .ltile, .tile-big")) haptic(6);
}, { capture: true });

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);

// The launch (2.0): once the Eye has woken (about 1.7 s), it flies to its place in the header and the home's
// tiles rise one after another.
const launch = document.getElementById("launch");
if (launch) {
  const start = (window as unknown as { __launchStart?: number }).__launchStart ?? 0;
  const slow = (window as unknown as { __launchSlow?: number }).__launchSlow ?? 1;
  const wait = Math.max(0, 1700 * slow - (performance.now() - start));
  window.setTimeout(() => {
    const eye = document.getElementById("launch-eye");
    const mark = document.querySelector(".logo.eye-mark");
    document.documentElement.classList.add("arrive");
    launch.classList.add("leaving");
    if (eye && mark) {
      const from = eye.getBoundingClientRect();
      const to = mark.getBoundingClientRect();
      const k = to.width / from.width;
      const x = to.left + to.width / 2;
      const y = to.top + to.height / 2;
      // The dark closes like an iris into the point where the Eye lands, while the Eye flies there.
      launch.style.setProperty("--x", `${x}px`);
      launch.style.setProperty("--y", `${y}px`);
      eye.style.transform = `translate(${x - (from.left + from.width / 2)}px, ${y - (from.top + from.height / 2)}px) scale(${k})`;
      eye.style.opacity = "0";
      // It lands: a flash of light around the header's Eye, and a tap felt in the hand.
      window.setTimeout(() => {
        mark.classList.add("landed");
        haptic(14);
      }, 560);
    } else if (eye) {
      eye.style.opacity = "0";
    }
    window.setTimeout(() => {
      (window as unknown as { __launchGone?: boolean }).__launchGone = true;
      (window as unknown as { __launchStop?: () => void }).__launchStop?.();
      launch.remove();
    }, 900);
    window.setTimeout(() => document.documentElement.classList.remove("arrive"), 2200);
  }, wait);
}
