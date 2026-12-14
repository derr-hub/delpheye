import { useEffect, useRef, type ComponentType } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useTranslation } from "react-i18next";
import { ChevronDown, Layers, MessageSquareHeart, Sparkle, PanelLeftClose, PanelLeftOpen, Pin, PinOff, Search } from "lucide-react";
import { Wave } from "./Wave";
import { AdminChip } from "./AdminChip";
import { LangMenu } from "./LangMenu";
import { setMode, useMode } from "../lib/mode";
import { EyeIcons, type IconProps } from "./icons";
import { NavSearch } from "./NavSearch";
import { ThemeMenu } from "./ThemeMenu";
import { UpdateChip } from "./UpdateChip";
import { fromHere } from "../lib/motion";
import { openFeedback } from "../lib/feedback";
import type { Page } from "../lib/app";
import { unread, useWatcher } from "../lib/watcher";
import { useMetrics } from "../lib/metrics";
import { groupOf, navFor, groupPages, openSearch, setCompact, toggleFold, togglePin, useNav, type NavGroup } from "../lib/nav";

export const ICONS: Record<Page, ComponentType<IconProps>> = {
  overview: EyeIcons.overview,
  home: EyeIcons.home,
  phone: EyeIcons.phone,
  cleanup: EyeIcons.cleanup,
  programs: EyeIcons.programs,
  leftovers: EyeIcons.leftovers,
  startup: EyeIcons.startup,
  updates: EyeIcons.updates,
  disk: EyeIcons.disk,
  monitoring: EyeIcons.monitoring,
  timeline: EyeIcons.timeline,
  processes: EyeIcons.processes,
  network: EyeIcons.network,
  wifi: EyeIcons.wifi,
  privacy: EyeIcons.privacy,
  security: EyeIcons.security,
  watcher: EyeIcons.watcher,
  journal: EyeIcons.journal,
  modules: EyeIcons.modules,
  lab: EyeIcons.lab,
  report: EyeIcons.journal,
  care: EyeIcons.cleanup,
  widgets: EyeIcons.widgets,
};

/** The computer's own name, as Windows calls it: the group of everything about this PC carries it. */
export function usePcName() {
  const { t } = useTranslation();
  const host = useMetrics((s) => s.info?.hostName);
  return host?.trim() || t("nav.group.pcFallback");
}

function Item({ page, active, wave, onChange }: { page: Page; active: boolean; wave: string; onChange: (p: Page) => void }) {
  const { t } = useTranslation();
  const compact = useNav((s) => s.compact);
  const pinned = useNav((s) => s.pins.includes(page));
  const fresh = unread(useWatcher((s) => s.alerts));
  const Icon = ICONS[page];
  const simple = useMode((s) => s.mode === "simple");
  // In Simple, a section is named by the question it answers ("Speed", not "Monitoring").
  const name = simple ? t(`nav.simple.${page}`, { defaultValue: t(`nav.${page}`) }) : t(`nav.${page}`);
  return (
    <li className="group/item relative shrink-0" data-wave={wave}>
      <button
        onClick={(e) => {
          fromHere(e.currentTarget.querySelector("span.relative"));
          onChange(page);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          togglePin(page);
        }}
        data-testid={wave.startsWith("pin:") ? `nav-pin-${page}` : `nav-${page}`}
        aria-current={active ? "page" : undefined}
        title={compact ? name : undefined}
        aria-label={compact ? name : undefined}
        className={`reveal relative flex h-9 w-full shrink-0 items-center gap-3 rounded-lg text-left text-[0.8125rem] transition-colors duration-150 ${compact ? "justify-center px-0" : "px-3"} ${
          active ? "text-fg" : "text-muted hover:bg-surface hover:text-fg"
        }`}
      >
        {active && <motion.span layoutId={`nav-active-${wave.startsWith("pin:") ? "pin" : "main"}`} className="absolute inset-0 rounded-lg bg-raised" transition={{ type: "spring", stiffness: 420, damping: 34 }} />}
        {/* Lines everywhere; the chosen section's icon fills with a light wash of the accent, as in Apple's sidebars. */}
        <Icon size={17} className={`relative shrink-0 transition-[fill-opacity] duration-200 ${active ? "text-accent" : ""}`} fill="currentColor" fillOpacity={active ? 0.22 : 0} />
        {!compact && <span className="relative min-w-0 truncate whitespace-nowrap">{name}</span>}
        {page === "watcher" && fresh > 0 && (
          <span
            className={`num rounded-full bg-warn px-1.5 text-[0.625rem] font-semibold text-bg ${compact ? "absolute right-0.5 top-0.5" : "relative ml-auto group-hover/item:opacity-0"}`}
            data-testid={wave.startsWith("pin:") ? undefined : "watcher-badge"}
          >
            {fresh}
          </span>
        )}
      </button>
      {!compact && (
        <button
          onClick={() => togglePin(page)}
          title={t(pinned ? "nav.unpin" : "nav.pin")}
          aria-label={t(pinned ? "nav.unpin" : "nav.pin")}
          data-testid={`pin-${page}`}
          className="absolute right-1.5 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-muted opacity-0 transition-opacity hover:bg-raised hover:text-accent focus-visible:opacity-100 group-hover/item:opacity-100"
        >
          {pinned ? <PinOff size={13} /> : <Pin size={13} />}
        </button>
      )}
    </li>
  );
}

/** A group's heading: a ring on the line, its name, and a fold. Folded, it still shows where the chosen section is. */
function Heading({ id, label, sub, holdsActive }: { id: string; label: string; sub?: boolean; holdsActive: boolean }) {
  const { t } = useTranslation();
  const compact = useNav((s) => s.compact);
  const folded = useNav((s) => s.folded.includes(id));
  if (compact) return <li data-wave={`g:${id}`} data-station className={`sep mx-auto my-1 h-px shrink-0 ${sub ? "w-3" : "w-6"} bg-line`} aria-hidden />;
  return (
    <li data-wave={`g:${id}`} data-station className="shrink-0">
      <button
        onClick={() => toggleFold(id)}
        aria-expanded={!folded}
        title={t(folded ? "nav.unfold" : "nav.fold")}
        data-testid={`nav-group-${id}`}
        className={`flex w-full items-center gap-1.5 rounded-md px-3 text-left transition-colors hover:text-fg ${
          sub ? "h-6 pt-1 text-[0.6875rem] font-medium text-muted" : "h-7 pt-2 text-[0.625rem] font-semibold uppercase tracking-wider text-muted"
        } ${folded && holdsActive ? "text-accent" : ""}`}
      >
        <span className="min-w-0 truncate">{label}</span>
        <motion.span initial={false} animate={{ rotate: folded ? -90 : 0 }} className="ml-auto flex opacity-60">
          <ChevronDown size={12} />
        </motion.span>
      </button>
    </li>
  );
}

function Fold({ id, children }: { id: string; children: React.ReactNode }) {
  const compact = useNav((s) => s.compact);
  const folded = useNav((s) => s.folded.includes(id)) && !compact;
  const still = useReducedMotion();
  return (
    <AnimatePresence initial={false}>
      {!folded && (
        <motion.li
          key="open"
          initial={{ height: 0, opacity: 0 }}
          animate={{ height: "auto", opacity: 1 }}
          exit={{ height: 0, opacity: 0 }}
          transition={still ? { duration: 0 } : { duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
          className="shrink-0 overflow-hidden"
        >
          <ul className="flex flex-col gap-1">{children}</ul>
        </motion.li>
      )}
    </AnimatePresence>
  );
}

function Group({ g, page, onChange }: { g: NavGroup; page: Page; onChange: (p: Page) => void }) {
  const { t } = useTranslation();
  const pc = usePcName();
  const label = g.id === "pc" ? pc : t(`nav.group.${g.id}`);
  const has = groupPages(g).includes(page);
  return (
    <>
      <Heading id={g.id} label={label} holdsActive={has} />
      <Fold id={g.id}>
        {g.parts
          ? g.parts.map((part) => (
              <li key={part.id} className="shrink-0">
                <ul className="flex flex-col gap-1">
                  <Heading id={`${g.id}.${part.id}`} label={t(`nav.group.${part.id}`)} sub holdsActive={part.pages.includes(page)} />
                  <Fold id={`${g.id}.${part.id}`}>
                    {part.pages.map((p) => (
                      <Item key={p} page={p} active={p === page} wave={p} onChange={onChange} />
                    ))}
                  </Fold>
                </ul>
              </li>
            ))
          : g.pages!.map((p) => <Item key={p} page={p} active={p === page} wave={p} onChange={onChange} />)}
      </Fold>
    </>
  );
}

export function Sidebar({ page, onChange }: { page: Page; onChange: (p: Page) => void }) {
  const { t } = useTranslation();
  const { compact, pins, folded } = useNav();
  const { mode, locked } = useMode();
  const nav = navFor(mode);
  const list = useRef<HTMLUListElement>(null);

  // Ctrl+K (or Cmd+K) finds any section by name, from anywhere in DelphEye.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // By the key's place, not its letter: Ctrl+K works with the Ukrainian layout too (there the key gives «л»).
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.code === "KeyK" || e.key.toLowerCase() === "k")) {
        e.preventDefault();
        openSearch(!useNav.getState().search);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // The drop rests on the chosen section; inside a folded group, on the deepest heading still showing.
  const g = groupOf(page);
  const part = g?.parts?.find((p) => p.pages.includes(page));
  const fallback = !g ? undefined : folded.includes(g.id) || !part ? `g:${g.id}` : `g:${g.id}.${part.id}`;
  const waveActive = pins.includes(page) && g && (folded.includes(g.id) || (part && folded.includes(`${g.id}.${part.id}`))) ? `pin:${page}` : page;

  return (
    <motion.nav
      initial={false}
      animate={{ width: compact ? "4.25rem" : "13.25rem" }}
      transition={{ type: "spring", stiffness: 380, damping: 36 }}
      className="shell flex shrink-0 flex-col overflow-hidden bg-bg p-3"
      data-compact={compact || undefined}
    >
      <div className={`mb-2 flex items-center gap-1.5 ${compact ? "flex-col" : ""}`}>
        <button
          onClick={() => openSearch()}
          data-testid="nav-search"
          title={`${t("nav.search.open")} (Ctrl+K)`}
          aria-label={t("nav.search.open")}
          className={`flex h-8 items-center gap-2 rounded-lg border border-line text-[0.75rem] text-muted transition-colors hover:bg-surface hover:text-fg ${compact ? "w-8 justify-center" : "min-w-0 flex-1 px-2.5"}`}
        >
          <Search size={14} className="shrink-0" />
          {!compact && (
            <>
              <span className="min-w-0 truncate">{t("nav.search.short")}</span>
              <kbd className="num ml-auto whitespace-nowrap rounded border border-line px-1 text-[0.625rem]">Ctrl K</kbd>
            </>
          )}
        </button>
        <button
          onClick={() => setCompact(!compact)}
          data-testid="nav-compact"
          title={t(compact ? "nav.wide" : "nav.compact")}
          aria-label={t(compact ? "nav.wide" : "nav.compact")}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-surface hover:text-fg"
        >
          {compact ? <PanelLeftOpen size={15} /> : <PanelLeftClose size={15} />}
        </button>
      </div>

      {/* The list scrolls in a low window, so the language and theme below always stay reachable. */}
      <motion.ul ref={list} layoutScroll className="nav-list relative -mr-2 flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto overflow-x-hidden pl-3.5 pr-2">
        <Wave list={list} active={waveActive} fallback={fallback} />
        {pins.length > 0 && (
          <>
            {!compact && <li className="px-3 pb-1 pt-1 text-[0.625rem] font-semibold uppercase tracking-wider text-muted">{t("nav.group.pinned")}</li>}
            {pins.map((p) => (
              <Item key={`pin-${p}`} page={p} active={p === page} wave={`pin:${p}`} onChange={onChange} />
            ))}
            <li className="mx-3 my-1 h-px bg-line/70" aria-hidden />
          </>
        )}
        {nav.top.map((p) => (
          <Item key={p} page={p} active={p === page} wave={p} onChange={onChange} />
        ))}
        {nav.groups.map((grp) => (
          <Group key={grp.id} g={grp} page={page} onChange={onChange} />
        ))}
        <li className="mt-auto min-h-3" aria-hidden />
        <li className="mx-3 mb-1 h-px bg-line/70" aria-hidden />
        {nav.bottom.map((p) => (
          <Item key={p} page={p} active={p === page} wave={p} onChange={onChange} />
        ))}
      </motion.ul>

      {/* The panel's foot, set apart from the sections: version, administrator, language, look, feedback. */}
      <div className="mb-2 mt-2 h-px shrink-0 bg-line/70" aria-hidden />
      <UpdateChip compact={compact} />
      {/* Simple or Full: the whole panel and every page follow it. */}
      <div className={`mb-2 ${compact ? "flex justify-center" : ""}`} data-testid="mode-switch">
        {compact ? (
          <button
            onClick={() => setMode(mode === "simple" ? "full" : "simple")}
            disabled={locked}
            title={t(mode === "simple" ? "mode.simple" : "mode.full")}
            aria-label={t(mode === "simple" ? "mode.simple" : "mode.full")}
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-line text-muted transition-colors hover:bg-raised hover:text-fg disabled:opacity-50"
          >
            {mode === "simple" ? <Sparkle size={14} /> : <Layers size={14} />}
          </button>
        ) : (
          <div className="segmented flex rounded-lg p-0.5 text-[0.75rem]" title={locked ? t("mode.locked") : undefined}>
            {(["simple", "full"] as const).map((m) => (
              <button
                key={m}
                onClick={() => setMode(m)}
                disabled={locked && m === "full"}
                data-testid={`mode-${m}`}
                className={`relative h-7 flex-1 rounded-md transition-colors duration-150 disabled:opacity-50 ${mode === m ? "text-fg" : "text-muted hover:text-fg"}`}
              >
                {mode === m && <motion.span layoutId="mode-active" className="absolute inset-0 rounded-md bg-raised" transition={{ type: "spring", stiffness: 420, damping: 34 }} />}
                <span className="relative">{t(`mode.${m}`)}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      <AdminChip compact={compact} />
      <div className={`flex items-center gap-1.5 ${compact ? "flex-col" : ""}`}>
        <LangMenu compact={compact} />
        <span className="flex-1" />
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
      <NavSearch onChange={onChange} />
    </motion.nav>
  );
}
