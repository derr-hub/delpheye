import { useTranslation } from "react-i18next";
import { SPOTS, type Spot } from "../lib/overlay";

/** Where each spot sits on the little screen, in percent. */
const AT: Record<Spot, [number, number]> = {
  "top-left": [12, 14],
  "top-center": [50, 14],
  "top-right": [88, 14],
  "middle-left": [7, 50],
  "middle-right": [93, 50],
  "bottom-left": [12, 76],
  "bottom-center": [50, 76],
  "bottom-right": [88, 76],
};

/**
 * A little screen with the island's ready spots: one click puts the island there. `dark` is for the island's
 * own panel, which is always dark whatever the app's theme.
 */
export function SpotPicker({ current, onPick, dark = false }: { current: Spot | null; onPick: (s: Spot) => void; dark?: boolean }) {
  const { t } = useTranslation();
  return (
    <div
      className={`relative aspect-[16/10] w-full max-w-[12rem] rounded-lg border ${dark ? "border-white/15 bg-white/[0.04]" : "border-line bg-raised/50"}`}
      role="radiogroup"
      aria-label={t("overlay.place.title")}
      data-testid="spot-picker"
    >
      {/* The taskbar, so "bottom" reads as "above the taskbar". */}
      <div className={`absolute inset-x-0 bottom-0 h-[12%] rounded-b-lg ${dark ? "bg-white/10" : "bg-line/70"}`} />
      {SPOTS.map((s) => {
        const [x, y] = AT[s];
        const on = s === current;
        const side = s.startsWith("middle");
        return (
          <button
            key={s}
            type="button"
            role="radio"
            aria-checked={on}
            title={t(`overlay.place.${s}`)}
            aria-label={t(`overlay.place.${s}`)}
            onClick={() => onPick(s)}
            style={{ left: `${x}%`, top: `${y}%` }}
            className={`absolute -translate-x-1/2 -translate-y-1/2 rounded-full transition-colors ${side ? "h-5 w-2" : "h-2 w-6"} ${
              on ? "bg-accent shadow-[0_0_0_3px_rgb(100_185_245/0.25)]" : dark ? "bg-white/25 hover:bg-white/60" : "bg-muted/40 hover:bg-accent/70"
            }`}
            data-testid={`spot-${s}`}
          />
        );
      })}
    </div>
  );
}
