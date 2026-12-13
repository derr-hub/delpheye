import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Face, Frame, W, type Layout, type WidgetItem } from "./faces";

const PAGE: Record<string, string> = { state: "overview", resources: "monitoring", temp: "monitoring", game: "monitoring", disks: "disk", home: "home" };

/**
 * One desktop widget's window (1.2): its face, live. Arranging (from the editor's "on the desktop itself"):
 * the card can be dragged anywhere, and a ✕ takes it away; where it is let go becomes its place.
 */
export function WidgetHost() {
  const id = getCurrentWindow().label.replace(/^widget-/, "");
  const [item, setItem] = useState<WidgetItem | null>(null);
  const [edit, setEdit] = useState(false);
  useEffect(() => {
    document.documentElement.style.background = "transparent";
    document.body.style.background = "transparent";
    const pick = (l: Layout) => setItem(l.items.find((x) => x.id === id) ?? null);
    invoke<Layout>("widgets_get").then(pick).catch(() => {});
    const offs = [listen<Layout>("widgets:changed", ({ payload }) => pick(payload)), listen<boolean>("widgets:edit", ({ payload }) => setEdit(payload))];
    return () => offs.forEach((o) => o.then((f) => f()));
  }, [id]);
  if (!item) return null;
  return (
    <div
      style={{ width: "100vw", height: "100vh", padding: 2, boxSizing: "border-box", cursor: edit ? "grab" : "default", userSelect: "none" }}
      onMouseDown={async (e) => {
        if (!edit || (e.target as HTMLElement).closest("button")) return;
        await getCurrentWindow().startDragging();
        void invoke("widgets_moved", { id });
      }}
      onDoubleClick={() => !edit && PAGE[item.kind] && invoke("widgets_open", { page: PAGE[item.kind] })}
      data-testid="widget-host"
    >
      <Frame item={item} style={edit ? { outline: "2px dashed rgba(138,180,255,.8)", outlineOffset: -2, animation: "widget-wiggle .35s ease-in-out infinite alternate" } : undefined}>
        <Face item={item} />
      </Frame>
      {edit && (
        <button
          title={W("Прибрати", "Remove")}
          onClick={async () => {
            const l = await invoke<Layout>("widgets_get");
            await invoke("widgets_set", { layout: { ...l, items: l.items.filter((x) => x.id !== id) } });
          }}
          style={{ position: "fixed", top: 6, left: 6, width: 26, height: 26, borderRadius: 13, border: 0, background: "#ff5f6d", color: "#fff", fontWeight: 700, cursor: "pointer", boxShadow: "0 2px 8px rgba(0,0,0,.4)" }}
        >
          ✕
        </button>
      )}
      <style>{`@keyframes widget-wiggle { from { transform: rotate(-.6deg) } to { transform: rotate(.6deg) } }`}</style>
    </div>
  );
}
