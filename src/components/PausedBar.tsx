import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import { PauseCircle } from "lucide-react";
import { go } from "../lib/app";

const NAMES: Record<string, string> = { guard_auto: "security.map.module.guard", shield_ransom: "security.map.module.ransom", shield_usb: "security.map.module.usb", shield_net: "security.map.module.netwatch", shield_persist: "security.map.module.persist", shield_lolbin: "security.map.module.lolbin" };

/** Paused defenders, on the Overview: a pause is never forgotten, and one click brings them all back. */
export function PausedBar() {
  const { t } = useTranslation();
  const [list, setList] = useState<{ key: string; until: number }[]>([]);
  const load = () => invoke<{ key: string; until: number }[]>("shield_pauses").then((l) => setList(l ?? [])).catch(() => setList([]));
  useEffect(() => {
    load();
    const id = window.setInterval(load, 15000);
    return () => window.clearInterval(id);
  }, []);
  if (!list.length) return null;
  const when = (u: number) => (u === 0 ? t("security.pause.restart") : new Date(u * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }));
  return (
    <div className="col-span-12 flex flex-wrap items-center gap-3 rounded-card border border-warn/40 bg-warn/8 px-4 py-2.5 text-[0.8125rem]" data-testid="paused-bar">
      <PauseCircle size={16} className="shrink-0 text-warn" />
      <span className="min-w-0 flex-1">
        {t("security.pause.paused", { list: list.map((p) => `${t(NAMES[p.key] ?? p.key)} (${when(p.until)})`).join(", ") })}
      </span>
      <button onClick={() => go("security")} className="text-[0.75rem] text-muted hover:text-ink">{t("security.modules.open")}</button>
      <button onClick={() => Promise.all(list.map((p) => invoke("shield_pause", { key: p.key, minutes: 0 }))).then(load)} className="rounded-lg border border-line px-2.5 py-1 text-[0.75rem] text-accent hover:bg-raised">
        {t("security.pause.resume")}
      </button>
    </div>
  );
}
