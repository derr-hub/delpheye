import { useEffect, useState } from "react";
import { motion } from "motion/react";
import { useTranslation } from "react-i18next";
import { Activity, AppWindow, Eye, Cpu, Network, LayoutDashboard, Maximize2, Building2, ArrowRight, ChevronDown, BellRing, Gift, HardDrive, Headphones, Hourglass, GitBranch, FileCode2, PackageCheck, Palette, ShieldCheck, Smartphone, Sparkles, Webcam, Wifi, Zap, type LucideIcon } from "lucide-react";
import { Button, Modal } from "./ui";
import { go, useApp, type Page } from "../lib/app";

/** What each release brings, newest first; texts live under whatsnew.<id>. */
const RELEASES: Record<string, { id: string; icon: LucideIcon; page: Page | null }[]> = {
  "1.2.2": [
    { id: "appSection", icon: Smartphone, page: "phone" },
    { id: "phoneWidgets122", icon: Gift, page: "phone" },
    { id: "steadyLink", icon: Network, page: "phone" },
    { id: "smooth122", icon: Zap, page: null },
    { id: "fixes122", icon: PackageCheck, page: null },
  ],
  "1.2.0": [
    { id: "simple6", icon: Sparkles, page: "overview" },
    { id: "deskWidgets", icon: LayoutDashboard, page: "widgets" },
    { id: "phone120", icon: Smartphone, page: "phone" },
    { id: "phoneRemote", icon: Zap, page: "phone" },
    { id: "phoneHome", icon: Wifi, page: "home" },
    { id: "phoneWidgets120", icon: Gift, page: "phone" },
    { id: "eyeActs120", icon: Eye, page: null },
    { id: "safer120", icon: ShieldCheck, page: null },
  ],
  "1.1.0": [
    { id: "eyeCore", icon: Eye, page: null },
    { id: "eyeCauses", icon: Activity, page: null },
    { id: "eyeReport", icon: BellRing, page: null },
    { id: "whoHolds", icon: HardDrive, page: "disk" },
    { id: "fpsWhy", icon: Zap, page: "monitoring" },
    { id: "protect110", icon: ShieldCheck, page: "security" },
    { id: "home110", icon: Wifi, page: "home" },
    { id: "tour", icon: Sparkles, page: null },
  ],
  "1.0.1": [
    { id: "eyeMarkdown", icon: Eye, page: null },
    { id: "fastHome", icon: Zap, page: "home" },
    { id: "phoneCards", icon: Smartphone, page: "phone" },
  ],
  "1.0.0": [
    { id: "simpleMode", icon: LayoutDashboard, page: "overview" },
    { id: "roles", icon: Smartphone, page: "phone" },
    { id: "wizard", icon: Sparkles, page: null },
    { id: "protect100", icon: ShieldCheck, page: "security" },
    { id: "look100", icon: Palette, page: null },
    { id: "fixes100", icon: Zap, page: null },
  ],
  "0.12.0": [
    { id: "hubCentre", icon: Network, page: "home" },
    { id: "phoneWidgets", icon: Smartphone, page: "phone" },
    { id: "phoneDaily", icon: BellRing, page: "phone" },
    { id: "groupWifi", icon: Wifi, page: "home" },
  ],
  "0.11.0": [
    { id: "homeCentre", icon: Building2, page: "home" },
    { id: "homeGroups", icon: LayoutDashboard, page: "home" },
    { id: "adminAlways", icon: ShieldCheck, page: null },
    { id: "phonePage", icon: Smartphone, page: "phone" },
  ],
  "0.10.0": [
    { id: "secureLink", icon: ShieldCheck, page: "home" },
    { id: "newSidebar", icon: LayoutDashboard, page: null },
    { id: "updateTimes", icon: PackageCheck, page: null },
    { id: "langEverywhere", icon: Sparkles, page: "overview" },
    { id: "phoneFix", icon: Smartphone, page: "home" },
    { id: "fixes010", icon: Wifi, page: "watcher" },
  ],
  "0.8.2": [
    { id: "trust", icon: ShieldCheck, page: "home" },
    { id: "phoneNew", icon: Smartphone, page: "home" },
    { id: "netFixes", icon: Wifi, page: "watcher" },
  ],
  "0.8.0": [
    { id: "homeNet", icon: Wifi, page: "home" },
    { id: "liveLine", icon: ShieldCheck, page: "security" },
    { id: "deepWatch", icon: Network, page: "security" },
    { id: "programsMap", icon: AppWindow, page: "programs" },
    { id: "topThree", icon: Sparkles, page: "overview" },
    { id: "eyeActs", icon: Eye, page: "overview" },
    { id: "effects", icon: Activity, page: "journal" },
    { id: "phoneOneQr", icon: Smartphone, page: "phone" },
    { id: "oneScheduler", icon: LayoutDashboard, page: "modules" },
  ],
  "0.7.0": [
    { id: "defenseLine", icon: ShieldCheck, page: "security" },
    { id: "instantStarts", icon: Zap, page: "security" },
    { id: "updatesFast", icon: PackageCheck, page: "updates" },
    { id: "modulesPage", icon: LayoutDashboard, page: "modules" },
    { id: "islandSpots", icon: Sparkles, page: "watcher" },
    { id: "calmer", icon: BellRing, page: null },
  ],
  "0.6.0": [
    { id: "defenseMap", icon: ShieldCheck, page: "security" },
    { id: "guardLive", icon: Zap, page: "security" },
    { id: "traps", icon: ShieldCheck, page: "security" },
    { id: "modules", icon: LayoutDashboard, page: "security" },
    { id: "pastPlain", icon: Hourglass, page: "timeline" },
    { id: "eyeTalk", icon: Eye, page: "overview" },
  ],
  "0.5.0": [
    { id: "eyeHelper", icon: Eye, page: "overview" },
    { id: "localMind", icon: Sparkles, page: "overview" },
    { id: "newLook", icon: LayoutDashboard, page: null },
    { id: "board3d", icon: Cpu, page: "monitoring" },
    { id: "netMap", icon: Network, page: "network" },
    { id: "cityNew", icon: Building2, page: "disk" },
    { id: "islandNew", icon: Sparkles, page: "watcher" },
    { id: "answers", icon: Eye, page: "lab" },
  ],
  "0.4.4": [
    { id: "timeMachine", icon: Hourglass, page: "timeline" },
    { id: "whyCrash", icon: GitBranch, page: "timeline" },
    { id: "codeLevels", icon: FileCode2, page: "timeline" },
    { id: "themeFix", icon: Palette, page: null },
  ],
  "0.4.3": [
    { id: "phones", icon: Headphones, page: "watcher" },
    { id: "vpnPing", icon: Wifi, page: "network" },
    { id: "layout", icon: Maximize2, page: null },
  ],
  "0.4.2": [
    { id: "cityPlan", icon: Building2, page: "disk" },
    { id: "scale", icon: Maximize2, page: null },
  ],
  "0.4.1": [
    { id: "city", icon: Building2, page: "disk" },
    { id: "disk3d", icon: HardDrive, page: "disk" },
    { id: "crashes", icon: Zap, page: "monitoring" },
    { id: "privacy", icon: Webcam, page: "privacy" },
    { id: "watcher", icon: BellRing, page: "watcher" },
    { id: "updates", icon: PackageCheck, page: "updates" },
    { id: "single", icon: AppWindow, page: null },
  ],
  "0.4.0": [
    { id: "phone", icon: Smartphone, page: "phone" },
    { id: "shield", icon: ShieldCheck, page: "security" },
    { id: "overlay", icon: Sparkles, page: "watcher" },
    { id: "health", icon: Activity, page: "monitoring" },
    { id: "wifi", icon: Wifi, page: "wifi" },
    { id: "look", icon: Palette, page: null },
  ],
};

const KEY = "delpheye.seenVersion";

/** "0.4.1" > "0.4.0". */
const newer = (a: string, b: string) => {
  const x = a.split(".").map(Number);
  const y = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
};

/** After an update: what is new, in a few animated cards. A fresh install gets the tour instead. */
export function WhatsNew() {
  const { t } = useTranslation();
  const version = useApp((s) => s.status?.version);
  const [open, setOpen] = useState(false);
  /** The versions this update brings, newest first: the newest opened, older ones folded to one line each. */
  const [fresh, setFresh] = useState<string[]>([]);
  const [unfolded, setUnfolded] = useState<string | null>(null);
  /** Every release, newest first: the update log. */
  const [log, setLog] = useState(false);
  useEffect(() => {
    const show = () => {
      setLog(true);
      setOpen(true);
    };
    window.addEventListener("delpheye:changelog", show);
    return () => window.removeEventListener("delpheye:changelog", show);
  }, []);

  useEffect(() => {
    if (!version) return;
    let seen: string | null = null;
    try {
      seen = localStorage.getItem(KEY);
      localStorage.setItem(KEY, version);
    } catch {
      return;
    }
    // The onboarding marks a first start; only an existing install that moved up sees this.
    const onboarded = (() => {
      try {
        return localStorage.getItem("delpheye.onboarded") === "1";
      } catch {
        return false;
      }
    })();
    // Everything released after the version this install last ran, newest first.
    const fresh = Object.keys(RELEASES).filter((v) => newer(v, seen ?? "0.0.0") && !newer(v, version));
    const sorted = fresh.sort((a, b) => (newer(a, b) ? -1 : 1));
    setFresh(sorted);
    setUnfolded(sorted[0] ?? null);
    if (seen !== version && fresh.length && (seen !== null || onboarded)) setOpen(true);
  }, [version]);
  return (
    <Modal open={open} onClose={() => { setOpen(false); setLog(false); }} width="max-w-[38.75rem]">
      {log ? (
        <div data-testid="changelog-list">
          <h2 className="font-display text-[1.1875rem] font-semibold">{t("whatsnew.logTitle")}</h2>
          <p className="text-[0.75rem] text-muted">{t("whatsnew.logLead")}</p>
          <div className="mt-4 max-h-[60vh] space-y-5 overflow-y-auto pr-1">
            {Object.keys(RELEASES)
              .sort((a, b) => (newer(a, b) ? -1 : 1))
              .map((v) => (
                <section key={v}>
                  <h3 className="num mb-2 flex items-center gap-2 text-[0.8125rem] font-semibold">
                    v{v}
                    {v === version && <span className="rounded-full bg-accent/12 px-2 py-0.5 text-[0.625rem] font-medium text-accent">{t("whatsnew.yours")}</span>}
                  </h3>
                  <ul className="space-y-2">
                    {RELEASES[v].map((it) => (
                      <li key={it.id} className="flex gap-3">
                        <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent">
                          <it.icon size={14} />
                        </span>
                        <span className="min-w-0">
                          <span className="block text-[0.8125rem] font-medium">{t(`whatsnew.items.${it.id}.title`)}</span>
                          <span className="block text-[0.75rem] leading-relaxed text-muted">{t(`whatsnew.items.${it.id}.text`)}</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
          </div>
          <div className="mt-5 flex justify-end">
            <Button variant="primary" onClick={() => { setOpen(false); setLog(false); }}>
              {t("whatsnew.ok")}
            </Button>
          </div>
        </div>
      ) : (
      <div data-testid="whats-new">
        <div className="flex items-center gap-3">
          <motion.span
            initial={{ scale: 0.4, rotate: -25, opacity: 0 }}
            animate={{ scale: 1, rotate: 0, opacity: 1 }}
            transition={{ type: "spring", stiffness: 380, damping: 14 }}
            className="brand-glow flex h-11 w-11 items-center justify-center rounded-xl text-accent"
          >
            <Gift size={22} />
          </motion.span>
          <div>
            <h2 className="font-display text-[1.1875rem] font-semibold">{t("whatsnew.title", { version })}</h2>
            <p className="text-[0.75rem] text-muted">{t("whatsnew.lead")}</p>
          </div>
        </div>
        {/* Never taller than the screen: the list scrolls. Each version is one block; only one is open. */}
        <div className="mt-4 max-h-[62vh] space-y-2 overflow-y-auto pr-1" data-testid="whats-new-list">
          {fresh.map((v) => {
            const open = unfolded === v;
            return (
              <section key={v} className="rounded-xl border border-line/70 bg-bg/30">
                <button
                  onClick={() => setUnfolded(open ? null : v)}
                  aria-expanded={open}
                  className="flex w-full items-center gap-2 px-3 py-2.5 text-left"
                  data-testid={`whats-new-v${v}`}
                >
                  <span className="num text-[0.8125rem] font-semibold">v{v}</span>
                  {v === version && <span className="rounded-full bg-accent/12 px-2 py-0.5 text-[0.625rem] font-medium text-accent">{t("whatsnew.yours")}</span>}
                  {!open && <span className="min-w-0 flex-1 truncate text-[0.75rem] text-muted">{RELEASES[v].map((it) => t(`whatsnew.items.${it.id}.title`)).join(" · ")}</span>}
                  <ChevronDown size={14} className={`ml-auto shrink-0 text-muted transition-transform ${open ? "rotate-180" : ""}`} />
                </button>
                {open && (
                  <div className="grid gap-2 px-3 pb-3 sm:grid-cols-2">
                    {RELEASES[v].map((it, i) => (
                      <motion.button
                        key={it.id}
                        initial={{ opacity: 0, y: 10 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ type: "spring", stiffness: 340, damping: 28, delay: 0.05 + i * 0.05 }}
                        onClick={() => {
                          if (it.page) {
                            go(it.page);
                            setOpen(false);
                          }
                        }}
                        className={`group lift flex items-start gap-3 rounded-lg border border-line/60 bg-surface/60 p-3 text-left ${it.page ? "cursor-pointer hover:border-accent/40" : "cursor-default"}`}
                      >
                        <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent">
                          <it.icon size={14} />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-1 text-[0.8125rem] font-medium">
                            {t(`whatsnew.items.${it.id}.title`)}
                            {it.page && <ArrowRight size={12} className="nudge text-muted" />}
                          </span>
                          <span className="mt-0.5 line-clamp-4 block text-[0.71875rem] leading-relaxed text-muted" title={t(`whatsnew.items.${it.id}.text`)}>
                            {t(`whatsnew.items.${it.id}.text`)}
                          </span>
                        </span>
                      </motion.button>
                    ))}
                  </div>
                )}
              </section>
            );
          })}
        </div>
        <div className="mt-5 flex justify-end">
          <Button variant="primary" onClick={() => setOpen(false)} data-testid="whats-new-close">
            {t("whatsnew.ok")}
          </Button>
        </div>
      </div>
      )}
    </Modal>
  );
}
