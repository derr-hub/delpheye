import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import "./theme";

// In a desktop browser under `vite dev` (not in the app), a stand-in for Tauri talks to the real PC.
if (import.meta.env.DEV && !("__TAURI_INTERNALS__" in window)) await import("./devstub");
const { App } = await import("./App");

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
