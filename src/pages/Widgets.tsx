import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { motion, AnimatePresence } from "motion/react";
import { Copy, Hand, LayoutGrid, Plus, Trash2 } from "lucide-react";
import { Face, Frame, KINDS, PX, W, type Kind, type Layout, type Size, type WidgetItem } from "../widgets/faces";

/**
 * The widgets editor (1.2): the desktop as a picture (its real wallpaper), the widgets on it to drag and drop
 * — they snap to a grid — a gallery of live widgets to add from, and the chosen one's look. Every change goes
 * to the real desktop at once. "On the desktop itself" lets the widgets be dragged where they stand.
 */

interface Screen {
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  scale: number;
  primary: boolean;
}

const GRID = 16;
const ACCENTS = [null, "#7aa7ff", "#b2a6ff", "#6fd6bd", "#f1b45b", "#ff7c8a", "#ffffff"];

const PRESETS: { id: string; name: [string, string]; items: Omit<WidgetItem, "id" | "style">[] }[] = [
  { id: "min", name: ["Мінімум", "Minimal"], items: [{ kind: "state", size: "m", x: 0.98, y: 0.03 }] },
  {
    id: "gamer",
    name: ["Геймер", "Gamer"],
    items: [
      { kind: "game", size: "m", x: 0.98, y: 0.03 },
      { kind: "resources", size: "m", x: 0.98, y: 0.28 },
      { kind: "temp", size: "s", x: 0.98, y: 0.53 },
    ],
  },
  {
    id: "home",
    name: ["Дім", "Home"],
    items: [
      { kind: "home", size: "l", x: 0.98, y: 0.03 },
      { kind: "eye", size: "m", x: 0.98, y: 0.52 },
    ],
  },
  {
    id: "all",
    name: ["Усе", "Everything"],
    items: [
      { kind: "state", size: "m", x: 0.98, y: 0.02 },
      { kind: "resources", size: "s", x: 0.78, y: 0.02 },
      { kind: "temp", size: "s", x: 0.98, y: 0.25 },
      { kind: "disks", size: "s", x: 0.78, y: 0.25 },
      { kind: "home", size: "m", x: 0.98, y: 0.48 },
      { kind: "eye", size: "m", x: 0.98, y: 0.71 },
    ],
  },
];

const newId = () => `w${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;
const style0 = (): WidgetItem["style"] => ({ theme: "glass", opacity: 0.92, accent: null });

export function WidgetsPage() {
  const [layout, setLayout] = useState<Layout | null>(null);
  const [screens, setScreens] = useState<Screen[]>([]);
  const [screen, setScreen] = useState<string | null>(null);
  const [wall, setWall] = useState<string | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [onDesk, setOnDesk] = useState(false);
  const [drag, setDrag] = useState<{ id: string; dx: number; dy: number } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const [boxW, setBoxW] = useState(800);
  const saveT = useRef(0);

  useEffect(() => {
    invoke<Layout>("widgets_get").then(setLayout).catch(() => setLayout({ enabled: false, items: [] }));
    invoke<Screen[]>("widgets_screens").then((l) => {
      setScreens(l);
      setScreen(l.find((s) => s.primary)?.name ?? l[0]?.name ?? null);
    }).catch(() => setScreens([{ name: "", x: 0, y: 0, width: 1920, height: 1040, scale: 1, primary: true }]));
    invoke<string | null>("widgets_wallpaper").then(setWall).catch(() => {});
    return () => void invoke("widgets_edit", { on: false }).catch(() => {});
  }, []);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBoxW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, [layout !== null]);

  const scr = screens.find((s) => s.name === screen) ?? screens[0] ?? { name: "", x: 0, y: 0, width: 1920, height: 1040, scale: 1, primary: true };
  const logW = scr.width / scr.scale;
  const logH = scr.height / scr.scale;
  const k = boxW / logW;
  const mine = (w: WidgetItem) => (w.monitor ?? scr.name) === scr.name || (!screens.some((s) => s.name === w.monitor) && scr.primary);

  /** Saves at once on screen, and to the desktop a moment later (a drag sends one change, not a hundred). */
  const commit = (l: Layout, now = false) => {
    setLayout(l);
    window.clearTimeout(saveT.current);
    const send = () => invoke<Layout>("widgets_set", { layout: l }).then((v) => setLayout((cur) => (cur && JSON.stringify(cur.items.map((i) => i.id)) === JSON.stringify(v.items.map((i) => i.id)) ? cur : v))).catch(() => {});
    if (now) void send();
    else saveT.current = window.setTimeout(send, 250);
  };

  /** A free place for a new widget: the first spot down the right side, then leftwards, where it overlaps nothing. */
  const freeSpot = (size: Size): [number, number] => {
    const [w, h] = PX[size];
    const taken = (layout?.items ?? []).filter(mine).map((i) => {
      const [iw, ih] = PX[i.size];
      return { x: i.x * (logW - iw), y: i.y * (logH - ih), w: iw, h: ih };
    });
    for (let cx = logW - w - 24; cx > 0; cx -= w + GRID) {
      for (let cy = 24; cy + h < logH; cy += GRID * 2) {
        if (!taken.some((t) => cx < t.x + t.w + 8 && cx + w + 8 > t.x && cy < t.y + t.h + 8 && cy + h + 8 > t.y)) return [cx / (logW - w), cy / (logH - h)];
      }
    }
    return [0.5, 0.5];
  };

  const add = (kind: Kind, size: Size, at?: [number, number]) => {
    if (!layout) return;
    const [x, y] = at ?? freeSpot(size);
    const item: WidgetItem = { id: newId(), kind, size, x, y, monitor: scr.name || null, style: style0(), opts: null };
    commit({ enabled: true, items: [...layout.items, item] }, true);
    setSel(item.id);
  };
  const patch = (id: string, p: Partial<WidgetItem>) => layout && commit({ ...layout, items: layout.items.map((i) => (i.id === id ? { ...i, ...p } : i)) });
  const remove = (id: string) => {
    if (!layout) return;
    commit({ ...layout, items: layout.items.filter((i) => i.id !== id) }, true);
    setSel(null);
  };
  const preset = (p: (typeof PRESETS)[number]) => {
    commit({ enabled: true, items: p.items.map((i) => ({ ...i, id: newId(), monitor: scr.name || null, style: style0(), opts: null })) }, true);
    setSel(null);
  };

  // Dragging a widget on the picture: its corner follows the pointer, snapped to the grid.
  const onMove = (e: React.PointerEvent) => {
    if (!drag || !layout || !box.current) return;
    const r = box.current.getBoundingClientRect();
    const it = layout.items.find((i) => i.id === drag.id);
    if (!it) return;
    const [w, h] = PX[it.size];
    let lx = (e.clientX - r.left) / k - drag.dx;
    let ly = (e.clientY - r.top) / k - drag.dy;
    lx = Math.round(lx / GRID) * GRID;
    ly = Math.round(ly / GRID) * GRID;
    const x = Math.max(0, Math.min(1, lx / Math.max(1, logW - w)));
    const y = Math.max(0, Math.min(1, ly / Math.max(1, logH - h)));
    if (x !== it.x || y !== it.y) setLayout({ ...layout, items: layout.items.map((i) => (i.id === it.id ? { ...i, x, y, monitor: scr.name || null } : i)) });
  };
  const endDrag = () => {
    if (drag && layout) commit(layout, true);
    setDrag(null);
  };

  const chosen = layout?.items.find((i) => i.id === sel) ?? null;
  const shown = useMemo(() => (layout?.items ?? []).filter(mine), [layout, scr.name, screens]);
  if (!layout) return null;

  return (
    <div className="grid gap-5" data-testid="widgets-page">
      {/* What, on or off, and the ready sets. */}
      <section className="flex flex-wrap items-center gap-3 rounded-card bg-surface/70 px-5 py-4">
        <button
          onClick={() => commit({ ...layout, enabled: !layout.enabled }, true)}
          className={`relative h-6 w-11 rounded-full transition ${layout.enabled ? "bg-accent" : "bg-raised"}`}
          aria-pressed={layout.enabled}
          data-testid="widgets-on"
        >
          <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${layout.enabled ? "left-[1.375rem]" : "left-0.5"}`} />
        </button>
        <div className="min-w-0 flex-1">
          <div className="text-[0.9375rem] font-semibold">{W("Віджети на робочому столі", "Widgets on the desktop")}</div>
          <div className="text-[0.75rem] text-muted">{W("Живі картки під вікнами: стан, навантаження, температура, дім, диски, Око, FPS. Ігровий оверлей — окремо, як і був.", "Live cards under the windows: state, load, temperature, home, drives, the Eye, FPS. The game overlay stays separate, as before.")}</div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[0.75rem] text-muted">{W("Набори:", "Sets:")}</span>
          {PRESETS.map((p) => (
            <button key={p.id} onClick={() => preset(p)} className="rounded-full bg-raised px-3 py-1.5 text-[0.75rem] transition hover:bg-accent/15 hover:text-accent">
              {W(...p.name)}
            </button>
          ))}
        </div>
        <button
          onClick={() => {
            const on = !onDesk;
            setOnDesk(on);
            void invoke("widgets_edit", { on });
          }}
          disabled={!layout.enabled || !layout.items.length}
          className={`flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-[0.8125rem] font-medium transition disabled:opacity-40 ${onDesk ? "bg-accent text-bg" : "bg-raised hover:bg-accent/15"}`}
          data-testid="widgets-on-desk"
        >
          <Hand size={15} />
          {onDesk ? W("Готово", "Done") : W("Розставити на самому столі", "Arrange on the desktop itself")}
        </button>
      </section>

      <div className="grid gap-5 xl:grid-cols-[1fr_19rem]">
        {/* The desktop as a picture. */}
        <section className="grid gap-2">
          {screens.length > 1 && (
            <div className="flex gap-1.5">
              {screens.map((s, i) => (
                <button key={s.name} onClick={() => setScreen(s.name)} className={`rounded-lg px-3 py-1.5 text-[0.75rem] ${s.name === scr.name ? "bg-accent/15 text-accent" : "bg-raised text-muted"}`}>
                  {W(`Екран ${i + 1}`, `Screen ${i + 1}`)}
                  {s.primary ? " ★" : ""}
                </button>
              ))}
            </div>
          )}
          <div
            ref={box}
            className="relative w-full overflow-hidden rounded-[18px] border border-line shadow-[0_20px_50px_-25px_rgba(0,0,0,.7)]"
            style={{ aspectRatio: `${logW} / ${logH}`, background: wall ? `center / cover no-repeat url(${wall})` : "radial-gradient(120% 90% at 20% 10%, #2a3560, #0b0e18 70%)" }}
            onPointerMove={onMove}
            onPointerUp={endDrag}
            onPointerLeave={endDrag}
            onPointerDown={(e) => e.target === e.currentTarget && setSel(null)}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              const [kind, size] = e.dataTransfer.getData("text/widget").split(":") as [Kind, Size];
              if (!kind || !box.current) return;
              const r = box.current.getBoundingClientRect();
              const [w, h] = PX[size];
              const lx = Math.round(((e.clientX - r.left) / k - w / 2) / GRID) * GRID;
              const ly = Math.round(((e.clientY - r.top) / k - h / 2) / GRID) * GRID;
              add(kind, size, [Math.max(0, Math.min(1, lx / (logW - w))), Math.max(0, Math.min(1, ly / (logH - h)))]);
            }}
            data-testid="widgets-desk"
          >
            {/* The grid shows while something is being moved. */}
            {drag && <div className="pointer-events-none absolute inset-0" style={{ backgroundImage: "radial-gradient(rgba(255,255,255,.25) 1px, transparent 1px)", backgroundSize: `${GRID * k}px ${GRID * k}px` }} />}
            <div className="pointer-events-none absolute bottom-0 left-0 right-0 h-[3.2%] bg-black/40 backdrop-blur" />
            <AnimatePresence>
              {shown.map((it) => {
                const [w, h] = PX[it.size];
                const left = it.x * (logW - w) * k;
                const top = it.y * (logH - h) * k;
                const on = sel === it.id;
                return (
                  <motion.div
                    key={it.id}
                    layout={drag?.id !== it.id}
                    initial={{ opacity: 0, scale: 0.6 }}
                    animate={{ opacity: layout.enabled ? 1 : 0.45, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.6 }}
                    transition={{ type: "spring", stiffness: 420, damping: 32 }}
                    className={`absolute cursor-grab touch-none rounded-[26px] ${on ? "ring-2 ring-accent ring-offset-2 ring-offset-transparent" : ""} ${drag?.id === it.id ? "cursor-grabbing" : ""}`}
                    style={{ left, top, width: w * k, height: h * k, zIndex: drag?.id === it.id ? 5 : on ? 4 : 1 }}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      setSel(it.id);
                      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                      setDrag({ id: it.id, dx: (e.clientX - r.left) / k, dy: (e.clientY - r.top) / k });
                    }}
                    data-testid="widgets-item"
                  >
                    <div className="pointer-events-none origin-top-left" style={{ width: w, height: h, transform: `scale(${k})` }}>
                      <Frame item={it}>
                        <Face item={it} />
                      </Frame>
                    </div>
                  </motion.div>
                );
              })}
            </AnimatePresence>
            {!shown.length && (
              <div className="pointer-events-none absolute inset-0 grid place-items-center text-center text-[0.875rem] text-white/70">
                <div>
                  <LayoutGrid size={28} className="mx-auto mb-2 opacity-70" />
                  {W("Перетягни віджет із галереї сюди — або вибери набір угорі.", "Drag a widget here from the gallery — or pick a set above.")}
                </div>
              </div>
            )}
          </div>
          <p className="text-[0.75rem] text-muted">{W("Тягни, щоб перемістити — віджет прилипає до сітки. Подвійний клік по віджету на столі відкриває DelphEye на потрібному розділі.", "Drag to move — the widget snaps to the grid. A double click on a widget on the desktop opens DelphEye at its section.")}</p>
        </section>

        {/* The chosen widget's look — or the gallery's hint. */}
        <aside className="grid content-start gap-3 rounded-card bg-surface/70 p-4" data-testid="widgets-inspector">
          {!chosen ? (
            <p className="text-[0.8125rem] text-muted">{W("Вибери віджет на столі, щоб змінити розмір, вигляд і колір.", "Pick a widget on the desktop to change its size, look and colour.")}</p>
          ) : (
            <>
              <div className="text-[0.9375rem] font-semibold">{W(...KINDS.find((x) => x.kind === chosen.kind)!.name)}</div>
              <Field label={W("Розмір", "Size")}>
                <Seg value={chosen.size} options={KINDS.find((x) => x.kind === chosen.kind)!.sizes.map((s) => [s, { s: W("Малий", "Small"), m: W("Широкий", "Wide"), l: W("Великий", "Large") }[s]])} set={(v) => patch(chosen.id, { size: v as Size })} />
              </Field>
              <Field label={W("Вигляд", "Look")}>
                <Seg value={chosen.style.theme} options={[["glass", W("Скло", "Glass")], ["solid", W("Суцільний", "Solid")], ["clear", W("Прозорий", "Clear")]]} set={(v) => patch(chosen.id, { style: { ...chosen.style, theme: v as WidgetItem["style"]["theme"] } })} />
              </Field>
              {chosen.style.theme !== "clear" && (
                <Field label={`${W("Непрозорість", "Opacity")} · ${Math.round(chosen.style.opacity * 100)}%`}>
                  <input type="range" min={30} max={100} value={Math.round(chosen.style.opacity * 100)} onChange={(e) => patch(chosen.id, { style: { ...chosen.style, opacity: Number(e.target.value) / 100 } })} className="w-full accent-[var(--color-accent)]" />
                </Field>
              )}
              <Field label={W("Колір", "Colour")}>
                <div className="flex flex-wrap gap-2">
                  {ACCENTS.map((c) => (
                    <button
                      key={c ?? "auto"}
                      onClick={() => patch(chosen.id, { style: { ...chosen.style, accent: c } })}
                      title={c ?? W("Як у DelphEye", "As in DelphEye")}
                      className={`h-7 w-7 rounded-full border-2 transition ${chosen.style.accent === c || (!chosen.style.accent && !c) ? "border-fg scale-110" : "border-transparent"}`}
                      style={{ background: c ?? "conic-gradient(#7aa7ff, #b2a6ff, #6fd6bd, #7aa7ff)" }}
                    />
                  ))}
                </div>
              </Field>
              <div className="flex gap-2 pt-1">
                <button onClick={() => add(chosen.kind, chosen.size)} className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-raised px-3 py-2 text-[0.8125rem] hover:bg-accent/15">
                  <Copy size={14} />
                  {W("Ще такий", "Another")}
                </button>
                <button onClick={() => remove(chosen.id)} className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-risk/10 px-3 py-2 text-[0.8125rem] text-risk hover:bg-risk/20" data-testid="widgets-remove">
                  <Trash2 size={14} />
                  {W("Прибрати", "Remove")}
                </button>
              </div>
            </>
          )}
        </aside>
      </div>

      {/* The gallery: every kind, live, in its sizes. */}
      <section className="grid gap-3">
        <h2 className="text-[1.0625rem] font-semibold">{W("Галерея", "Gallery")}</h2>
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4" data-testid="widgets-gallery">
          {KINDS.map((g) => {
            const demo: WidgetItem = { id: `g-${g.kind}`, kind: g.kind, size: g.sizes.includes("m") ? "m" : "s", x: 0, y: 0, style: style0(), opts: null };
            const [w, h] = PX[demo.size];
            const s = 0.62;
            return (
              <div key={g.kind} className="grid gap-2 rounded-card bg-surface/70 p-3">
                <div
                  draggable
                  onDragStart={(e) => e.dataTransfer.setData("text/widget", `${g.kind}:${demo.size}`)}
                  className="cursor-grab overflow-hidden rounded-[18px] bg-[radial-gradient(120%_90%_at_20%_10%,#2a3560,#0b0e18_70%)] p-2"
                  title={W("Перетягни на стіл", "Drag onto the desktop")}
                >
                  <div style={{ width: w * s, height: h * s }} className="mx-auto">
                    <div className="pointer-events-none origin-top-left" style={{ width: w, height: h, transform: `scale(${s})` }}>
                      <Frame item={demo}>
                        <Face item={demo} />
                      </Frame>
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="text-[0.875rem] font-medium">{W(...g.name)}</div>
                    <div className="truncate text-[0.6875rem] text-muted">{W(...g.about)}</div>
                  </div>
                  {g.sizes.map((sz) => (
                    <button key={sz} onClick={() => add(g.kind, sz)} className="flex h-7 items-center gap-0.5 rounded-lg bg-raised px-2 text-[0.6875rem] font-semibold uppercase hover:bg-accent/15 hover:text-accent" title={W("Додати", "Add")} data-testid={`widgets-add-${g.kind}-${sz}`}>
                      <Plus size={11} />
                      {sz}
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-1.5">
      <span className="text-[0.6875rem] font-medium uppercase tracking-wider text-muted">{label}</span>
      {children}
    </div>
  );
}

function Seg({ value, options, set }: { value: string; options: [string, string][]; set: (v: string) => void }) {
  return (
    <div className="flex rounded-xl bg-raised p-0.5">
      {options.map(([v, l]) => (
        <button key={v} onClick={() => set(v)} className={`flex-1 rounded-[10px] px-2 py-1.5 text-[0.75rem] transition ${value === v ? "bg-surface font-semibold shadow" : "text-muted hover:text-fg"}`}>
          {l}
        </button>
      ))}
    </div>
  );
}
