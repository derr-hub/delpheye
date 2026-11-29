/** One set of timings for the whole app (see docs/design-code.md, Motion System). */
export const MOTION = {
  hover: 0.12,
  appear: 0.22,
  section: 0.32,
  value: 0.5,
  /** Out fast, settle softly: no overshoot. */
  ease: [0.22, 1, 0.36, 1] as [number, number, number, number],
  spring: { type: "spring", stiffness: 380, damping: 26 } as const,
  stagger: 0.05,
};

/** Motion is off when Windows asks for it, and while a game fills the screen. */
export const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches || document.documentElement.classList.contains("calm");

/**
 * A card opens its section by growing into it: a plate of the card's surface expands from the card to the
 * whole content area, the section appears under it, and the plate fades away. The page itself is not
 * moved, so nothing on it can end up half-drawn.
 */
export function expandInto(from: HTMLElement, open: () => void) {
  const area = document.querySelector<HTMLElement>(".content-layer");
  if (still() || !area) return open();
  const a = from.getBoundingClientRect();
  const b = area.getBoundingClientRect();
  const plate = document.createElement("div");
  const style = getComputedStyle(from);
  Object.assign(plate.style, {
    position: "fixed",
    left: `${a.left}px`,
    top: `${a.top}px`,
    width: `${a.width}px`,
    height: `${a.height}px`,
    borderRadius: style.borderRadius,
    background: style.backgroundColor,
    boxShadow: "0 18px 48px -16px rgb(0 0 0 / 0.55), 0 0 0 1px rgb(var(--reveal) / 0.18)",
    zIndex: "60",
    pointerEvents: "none",
  });
  document.body.appendChild(plate);
  const ms = 240;
  // The section starts drawing at once, under the plate: no waiting for the animation.
  open();
  const grow = plate.animate(
    [
      { left: `${a.left}px`, top: `${a.top}px`, width: `${a.width}px`, height: `${a.height}px` },
      { left: `${b.left}px`, top: `${b.top}px`, width: `${b.width}px`, height: `${b.height}px`, borderRadius: "12px" },
    ],
    { duration: ms, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "forwards" },
  );
  grow.onfinish = () => {
    const fade = plate.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 180, easing: "ease-out", fill: "forwards" });
    fade.onfinish = () => plate.remove();
  };
}

/** Where the name of the next section was clicked: its heading flies up from exactly there. */
let origin: { rect: DOMRect; size: number } | null = null;
export function fromHere(label: Element | null) {
  if (!label) return;
  origin = { rect: label.getBoundingClientRect(), size: parseFloat(getComputedStyle(label).fontSize) };
}
export function takeOrigin() {
  const o = origin;
  origin = null;
  return o;
}
