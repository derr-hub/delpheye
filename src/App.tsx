import { invoke } from "@tauri-apps/api/core";
import { whoHolds } from "./lib/eyeBrain";
import { PageGuard } from "./components/PageGuard";
import { Tour } from "./components/Tour";
import { useEffect, useRef, useState } from "react";
import { still, takeOrigin } from "./lib/motion";
import {
  AnimatePresence,
  MotionConfig,
  motion,
  useScroll,
  useTransform,
} from "motion/react";
import { useTranslation } from "react-i18next";
import { Sidebar } from "./components/Sidebar";
import { TitleBar } from "./components/TitleBar";
import { go, loadAppStatus, useApp, type Page } from "./lib/app";
import { startCleanupEvents } from "./lib/cleanup";
import { loadDrives, startDiskEvents } from "./lib/disk";
import { startLeftoversEvents } from "./lib/leftovers";
import { startMonitor } from "./lib/monitor";
import { startMetrics } from "./lib/metrics";
import { checkForUpdate, startUpdateSchedule } from "./lib/update";
import { Cleanup } from "./pages/Cleanup";
import { Disk } from "./pages/Disk";
import { Leftovers } from "./pages/Leftovers";
import { Monitoring } from "./pages/Monitoring";
import { Processes } from "./pages/Processes";
import { Network } from "./pages/Network";
import { Report } from "./pages/Report";
import { Phone } from "./pages/wifi/Phone";
import { SlowdownPanel } from "./components/Slowdown";
import { Feedback } from "./components/Feedback";
import { Onboarding } from "./components/Onboarding";
import { WhatsNew } from "./components/WhatsNew";
import { EyePanel } from "./components/EyePanel";
import { openEye, say, useEye } from "./lib/eye";
import { Security } from "./pages/Security";
import { Startup } from "./pages/Startup";
import { Updates } from "./pages/Updates";
import { Privacy } from "./pages/Privacy";
import { Wifi } from "./pages/Wifi";
import { Watcher } from "./pages/Watcher";
import { saveWatcher, startWatcher } from "./lib/watcher";
import { listen } from "@tauri-apps/api/event";
import i18n from "./i18n";
import { startPrivacy } from "./lib/privacy";
import { Lab } from "./pages/Lab";
import { HomeNet } from "./pages/HomeNet";
import { Journal } from "./pages/Journal";
import { Overview } from "./pages/Overview";
import { Timeline } from "./pages/Timeline";
import { Modules } from "./pages/Modules";
import { Programs } from "./pages/Programs";
import { Care, SimpleModules, SimpleProcesses } from "./pages/simple/Simple";
import { WidgetsPage } from "./pages/Widgets";
import { SimpleApp, SimpleHome, SimpleOk, SimplePrograms, SimpleProtect, SimpleSpace, SimpleSpeed } from "./pages/simple/Six";
import { showAll, showSimple, useMode, useSimple } from "./lib/mode";

/** Pages that have a simple face (1.0); the rest look the same in both modes. */
const SIMPLE_FACES: Partial<Record<Page, () => React.ReactElement>> = {
  overview: () => <SimpleOk />,
  monitoring: () => <SimpleSpeed />,
  disk: () => <SimpleSpace />,
  security: () => <SimpleProtect />,
  programs: () => <SimplePrograms />,
  home: () => <SimpleHome />,
  phone: () => <SimpleApp />,
  processes: () => <SimpleProcesses />,
  modules: () => <SimpleModules />,
};
/** Pages whose own simple view the page itself draws (Wi-Fi, Journal). */
const SELF_SIMPLE: Page[] = ["wifi", "journal"];

/** "Show everything" / "Simpler": at the top of a page that has a simple face, while the app is Simple. */
function ModeBar({ page }: { page: Page }) {
  const { t } = useTranslation();
  const mode = useMode((s) => s.mode);
  const unfolded = useMode((s) => s.unfolded.includes(page));
  if (mode !== "simple" || !(page in SIMPLE_FACES || SELF_SIMPLE.includes(page))) return null;
  return (
    <button
      onClick={() => (unfolded ? showSimple(page) : showAll(page))}
      className="relative ml-auto rounded-lg px-3 py-1.5 text-[0.75rem] text-muted transition-colors hover:bg-surface hover:text-fg"
      data-testid="mode-bar"
    >
      {t(unfolded ? "mode.showSimple" : "mode.showAll")}
    </button>
  );
}

function PageBody({ page }: { page: Page }) {
  const simple = useSimple(page);
  const face = SIMPLE_FACES[page];
  if (simple && face) return face();
  switch (page) {
    case "care":
      return <Care />;
    case "overview":
      return <Overview />;
    case "cleanup":
      return <Cleanup />;
    case "startup":
      return <Startup />;
    case "updates":
      return <Updates />;
    case "privacy":
      return <Privacy />;
    case "wifi":
      return <Wifi />;
    case "watcher":
      return <Watcher />;
    case "leftovers":
      return <Leftovers />;
    case "disk":
      return <Disk />;
    case "journal":
      return <Journal />;
    case "monitoring":
      return <Monitoring />;
    case "timeline":
      return <Timeline />;
    case "processes":
      return <Processes />;
    case "network":
      return <Network />;
    case "report":
      return <Report />;
    case "security":
      return <Security />;
    case "widgets":
      return <WidgetsPage />;
    case "lab":
      return <Lab />;
    case "modules":
      return <Modules />;
    case "programs":
      return <Programs />;
    case "home":
      return <HomeNet />;
    case "phone":
      return <Phone />;
  }
}

/** Keeps the reveal light (see styles.css) following the pointer across cards and buttons. */
function useRevealLight() {
  useEffect(() => {
    let frame = 0;
    let x = -9999;
    let y = -9999;
    // Where the lit elements are, measured at most a few times a second (not on every move),
    // and only the ones near the pointer are touched — the rest keep their styles untouched.
    let rects: [HTMLElement, DOMRect][] = [];
    let measured = 0;
    const lit = new Set<HTMLElement>();
    const measure = () => {
      rects = [...document.querySelectorAll<HTMLElement>(".reveal")].map(
        (el) => [el, el.getBoundingClientRect()],
      );
      measured = performance.now();
    };
    const paint = () => {
      frame = 0;
      if (performance.now() - measured > 250) measure();
      for (const [el, r] of rects) {
        const dx = Math.max(r.left - x, 0, x - r.right);
        const dy = Math.max(r.top - y, 0, y - r.bottom);
        const near = 1 - Math.min(1, Math.hypot(dx, dy) / 110);
        if (near > 0) {
          el.style.setProperty("--rx", `${x - r.left}px`);
          el.style.setProperty("--ry", `${y - r.top}px`);
          el.style.setProperty("--ro", near.toFixed(2));
          lit.add(el);
        } else if (lit.has(el)) {
          el.style.setProperty("--ro", "0");
          lit.delete(el);
        }
      }
    };
    const stale = () => (measured = 0);
    window.addEventListener("scroll", stale, { capture: true, passive: true });
    window.addEventListener("resize", stale);
    const move = (e: PointerEvent) => {
      x = e.clientX;
      y = e.clientY;
      if (!frame) frame = requestAnimationFrame(paint);
    };
    const leave = () => {
      x = y = -9999;
      if (!frame) frame = requestAnimationFrame(paint);
    };
    window.addEventListener("pointermove", move, { passive: true });
    document.addEventListener("pointerleave", leave);
    return () => {
      window.removeEventListener("pointermove", move);
      document.removeEventListener("pointerleave", leave);
      window.removeEventListener("scroll", stale, { capture: true });
      window.removeEventListener("resize", stale);
      cancelAnimationFrame(frame);
    };
  }, []);
}

function App() {
  const { t } = useTranslation();
  const page = useApp((s) => s.page);
  const simpleHere = useSimple(page);
  const main = useRef<HTMLElement>(null);
  // The page heading shrinks into a compact, blurred bar as the page scrolls.
  const { scrollY } = useScroll({ container: main });
  const headingSize = useTransform(scrollY, [0, 72], ["1.375rem", "0.9375rem"]);
  const barOpacity = useTransform(scrollY, [8, 72], [0, 1]);
  // Hidden (not just transparent) at the top, so its backdrop blur costs nothing there.
  const barVisible = useTransform(scrollY, (v) =>
    v > 8 ? "visible" : "hidden",
  );
  useRevealLight();

  useEffect(() => {
    loadAppStatus();
    startMetrics();
    startCleanupEvents();
    startDiskEvents();
    startLeftoversEvents();
    startMonitor();
    startPrivacy();
    startWatcher(i18n.language.startsWith("en") ? "en" : "uk");
    i18n.on("languageChanged", (lng) =>
      saveWatcher({ lang: lng.startsWith("en") ? "en" : "uk" }),
    );
    loadDrives();
    // The overlay's "open DelphEye" can ask for a page.
    if ("__TAURI_INTERNALS__" in window)
      listen<string>("navigate", ({ payload }) => (payload === "eye" ? openEye() : go(payload as Page)));
    // From a desktop widget: a section to open, or a question for the Eye.
    if ("__TAURI_INTERNALS__" in window)
      listen<{ page?: string | null; ask?: string | null }>("widgets:open", ({ payload }) => {
        if (payload.ask) {
          openEye();
          void import("./lib/eyeBrain").then((m) => m.ask(payload.ask!));
        } else if (payload.page) go(payload.page as Page);
      });
    // "Who is holding this?" from Explorer's right-click menu: asked at this start, or while DelphEye runs.
    if ("__TAURI_INTERNALS__" in window) {
      invoke<string | null>("locks_pending").then((p) => { if (p) void whoHolds(p); }).catch(() => {});
      listen<string>("who-holds", () => invoke<string | null>("locks_pending").then((p) => { if (p) void whoHolds(p); }).catch(() => {}));
    }
    // The Eye's report "while you were away": into the Eye's talk, with a dot on the Eye until it is opened.
    if ("__TAURI_INTERNALS__" in window)
      listen<{ md: string; headline: string }>("eye-report", ({ payload }) => {
        say({ who: "eye", card: { kind: "answer", tone: /Варто|Worth/.test(payload.headline) ? "warn" : "ok", sentence: payload.md } });
        if (!useEye.getState().open) useEye.setState({ unread: true });
      });
    // A game fills the screen: everything that moves here stops, and slow refreshes wait.
    if ("__TAURI_INTERNALS__" in window)
      listen<boolean>("calm", ({ payload }) => {
        document.documentElement.classList.toggle("calm", payload);
        setCalm(payload);
      });
    // A quiet look for a newer release, at most once a day.
    // At every start: a newer release is offered in the middle of the window.
    window.setTimeout(() => checkForUpdate(true, true), 4000);
    // And every day at 9:00 — or right after waking, if the PC slept through it.
    startUpdateSchedule();
  }, []);

  /** The new heading flies from where its name was clicked to its own place, in a straight line. */
  const flyIn = (el: HTMLSpanElement | null) => {
    if (!el) return;
    // The heading comes into focus where it stands, like a camera finding it: nothing travels.
    takeOrigin();
    const o = null as { rect: DOMRect; size: number } | null;
    if (still()) return;
    if (!o) {
      el.animate([{ opacity: 0, filter: "blur(6px)", letterSpacing: "0.02em" }, { opacity: 1, filter: "blur(0)", letterSpacing: "normal" }], { duration: 320, easing: "cubic-bezier(0.22, 1, 0.36, 1)" });
      return;
    }
    const to = el.getBoundingClientRect();
    const k = o.size / parseFloat(getComputedStyle(el).fontSize);
    el.animate(
      [
        { transform: `translate(${o.rect.left - to.left}px, ${o.rect.top - to.top}px) scale(${k})`, opacity: 0.85 },
        { transform: "none", opacity: 1 },
      ],
      { duration: 340, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
    );
  };
  const [calm, setCalm] = useState(false);
  useEffect(() => {
    main.current?.scrollTo({ top: 0 });
  }, [page]);

  return (
    // reducedMotion="user" honours the Windows "animation effects" setting.
    <MotionConfig reducedMotion={calm ? "always" : "user"}>
      <div className="flex h-full flex-col">
        <TitleBar />
        <div className="flex min-h-0 flex-1">
          <Sidebar page={page} onChange={go} />
          <main
            ref={main}
            className="content-layer relative flex min-w-0 flex-1 flex-col overflow-y-auto px-7 pb-6"
          >
            <div className="sticky top-0 z-20 -mx-7 mb-3 flex h-[3.25rem] shrink-0 items-center px-7 pt-2">
              <div className="mx-auto flex h-full w-full max-w-[90rem] items-center">
                <motion.div
                  aria-hidden
                  style={{ opacity: barOpacity, visibility: barVisible }}
                  className="pointer-events-none absolute inset-0 border-b border-line/70 bg-bg/80 shadow-[0_8px_24px_-16px_rgb(0_0_0/0.35)] backdrop-blur-xl"
                />
                <motion.h1
                  style={{ fontSize: headingSize }}
                  className="relative font-display font-semibold leading-none"
                >
                  <motion.span key={page} ref={flyIn} className="inline-block origin-top-left">
                    {simpleHere && page in SIMPLE_FACES
                      ? t(`nav.simple.${page}`, { defaultValue: t(`nav.${page}`) })
                      : page === "overview"
                        ? t("overview.title")
                        : page === "report"
                          ? t("report.title")
                          : t(`nav.${page}`)}
                  </motion.span>
                </motion.h1>
                <ModeBar page={page} />
              </div>
            </div>
            <AnimatePresence mode="popLayout" initial={false}>
              <motion.div
                key={page}
                className="page-enter mx-auto w-full max-w-[90rem] flex-1"
                // The section arrives, then its cards one after another (every Card listens to "show").
                variants={{
                  hidden: { opacity: 0, y: 10 },
                  show: { opacity: 1, y: 0, transition: { type: "spring", stiffness: 380, damping: 36, staggerChildren: 0.04, delayChildren: 0.03 } },
                  gone: { opacity: 0, y: -6 },
                }}
                initial="hidden"
                animate="show"
                exit="gone"
              >
                <PageGuard page={page}>
                  <PageBody page={page} />
                </PageGuard>
              </motion.div>
            </AnimatePresence>
          </main>
        </div>
      </div>
      <SlowdownPanel />
      <Feedback />
      <Onboarding />
      <Tour />
      <WhatsNew />
      <EyePanel />
    </MotionConfig>
  );
}

export default App;
