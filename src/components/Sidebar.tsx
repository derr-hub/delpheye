import { useRef } from "react";
import { motion } from "motion/react";
import { Wave } from "./Wave";
import { EyeIcons, type IconProps } from "./icons";
import type { ComponentType } from "react";
import { fromHere } from "../lib/motion";
import { useTranslation } from "react-i18next";
import { ShieldCheck, MessageSquareHeart } from "lucide-react";

import { ThemeMenu } from "./ThemeMenu";
import { openFeedback } from "../lib/feedback";
import { useApp, type Page } from "../lib/app";
import { UpdateChip } from "./UpdateChip";
import { unread, useWatcher } from "../lib/watcher";
import { useModules } from "../lib/modules";

export const PAGES: { id: Page; icon: ComponentType<IconProps> }[] = [
  { id: "overview", icon: EyeIcons.overview },
  { id: "home", icon: EyeIcons.home },
  { id: "cleanup", icon: EyeIcons.cleanup },
  { id: "programs", icon: EyeIcons.programs },
  { id: "leftovers", icon: EyeIcons.leftovers },
  { id: "startup", icon: EyeIcons.startup },
  { id: "updates", icon: EyeIcons.updates },
  { id: "disk", icon: EyeIcons.disk },
  { id: "monitoring", icon: EyeIcons.monitoring },
  { id: "timeline", icon: EyeIcons.timeline },
  { id: "processes", icon: EyeIcons.processes },
  { id: "network", icon: EyeIcons.network },
  { id: "wifi", icon: EyeIcons.wifi },
  { id: "privacy", icon: EyeIcons.privacy },
  { id: "security", icon: EyeIcons.security },
  { id: "watcher", icon: EyeIcons.watcher },
  { id: "journal", icon: EyeIcons.journal },
  { id: "modules", icon: EyeIcons.modules },
  { id: "lab", icon: EyeIcons.lab },
];

export function Sidebar({ page, onChange }: { page: Page; onChange: (p: Page) => void }) {
  const { t, i18n } = useTranslation();
  const elevated = useApp((s) => s.status?.elevated);
  const extra = useModules((s) => s.languages);
  const codes = ["uk", "en", ...extra.map((l) => l.lang)];
  const lang = codes.includes(i18n.language) ? i18n.language : i18n.language.startsWith("uk") ? "uk" : "en";
  const alerts = useWatcher((s) => s.alerts);
  const fresh = unread(alerts);
  const list = useRef<HTMLUListElement>(null);

  return (
    <nav className="shell flex w-[13.25rem] shrink-0 flex-col bg-bg p-3">
      {/* The list scrolls in a low window, so the language and theme below always stay reachable. */}
      <motion.ul ref={list} layoutScroll className="relative -mr-2 flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto pl-3.5 pr-2">
        <Wave list={list} active={PAGES.findIndex((p) => p.id === page)} />
        {PAGES.map(({ id, icon: Icon }) => {
          const active = id === page;
          return (
            <li key={id}>
              <button
                onClick={(e) => {
                  fromHere(e.currentTarget.querySelector("span.relative"));
                  onChange(id);
                }}
                data-testid={`nav-${id}`}
                aria-current={active ? "page" : undefined}
                className={`reveal relative flex h-9 w-full shrink-0 items-center gap-3 rounded-lg px-3 text-left text-[0.8125rem] transition-colors duration-150 ${
                  active ? "text-fg" : "text-muted hover:bg-surface hover:text-fg"
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="nav-active"
                    className="absolute inset-0 rounded-lg bg-raised"
                    transition={{ type: "spring", stiffness: 420, damping: 34 }}
                  />
                )}
                {/* Lines everywhere; the chosen section's icon fills with a light wash of the accent, as in Apple's sidebars. */}
                <Icon size={17} className={`relative transition-[fill-opacity] duration-200 ${active ? "text-accent" : ""}`} fill="currentColor" fillOpacity={active ? 0.22 : 0} />
                <span className="relative min-w-0 truncate whitespace-nowrap">{t(`nav.${id}`)}</span>
                {id === "watcher" && fresh > 0 && (
                  <span className="num relative ml-auto rounded-full bg-warn px-1.5 text-[0.625rem] font-semibold text-bg" data-testid="watcher-badge">
                    {fresh}
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </motion.ul>

      <UpdateChip />
      {elevated && (
        <div className="mb-2 flex items-center gap-2 px-3 text-[0.75rem] text-accent" data-testid="admin-chip">
          <ShieldCheck size={15} />
          {t("app.admin")}
        </div>
      )}
      <div className="flex items-center gap-1.5">
      <div className="flex flex-1 segmented rounded-lg p-0.5 text-[0.75rem]">
        {codes.map((code) => (
          <button
            key={code}
            onClick={() => i18n.changeLanguage(code)}
            data-testid={`lang-${code}`}
            className={`relative h-7 flex-1 rounded-md transition-colors duration-150 ${
              lang === code ? "text-fg" : "text-muted hover:text-fg"
            }`}
          >
            {lang === code && (
              <motion.span
                layoutId="lang-active"
                className="absolute inset-0 rounded-md bg-raised"
                transition={{ type: "spring", stiffness: 420, damping: 34 }}
              />
            )}
            <span className="relative">{code === "uk" ? "Укр" : code === "en" ? "Eng" : extra.find((l) => l.lang === code)?.short ?? code}</span>
          </button>
        ))}
      </div>
        <ThemeMenu />
        <button
          onClick={openFeedback}
          title={t("feedback.open")}
          aria-label={t("feedback.open")}
          data-testid="feedback-open"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-line text-muted transition-colors hover:bg-raised hover:text-accent"
        >
          <MessageSquareHeart size={15} />
        </button>
      </div>
    </nav>
  );
}
