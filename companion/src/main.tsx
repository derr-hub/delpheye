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

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);

// The launch drawing finishes (about 1.8 s from the start), then gives way to the first screen.
const launch = document.getElementById("launch");
if (launch) {
  const wait = Math.max(0, 1800 - performance.now());
  window.setTimeout(() => {
    launch.classList.add("gone");
    window.setTimeout(() => launch.remove(), 500);
  }, wait);
}
