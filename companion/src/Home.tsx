import { bodyOf, chosenCentre, forecastText, forecastTitle, hubCentre, installUpdate, isNew, mainPc, presenceList, snapshotAt, titleOf, useHub, verdict, type Alert } from "./hub";
import { useState } from "react";
import { CountUp, Sheet } from "./ui";
import { LivingEye } from "./LivingEye";
import { loadStories, Stories, storiesSeen, type Card as StoryCard } from "./Stories";
import { Panel } from "./Panel";
import { messages, useChats } from "./talk";
import { PulseLegend, PulseRing } from "./PulseRing";
import { Icon } from "./icons";
import type { Node } from "./nodes";
import { unsorted } from "./NetworkView";
import { ago, clock, grouped, times } from "./words";
import { L } from "./lang";

export type Tab = "home" | "devices" | "network" | "chats";

const greet = () => {
  const h = new Date().getHours();
  return h < 5 ? L("Доброї ночі", "Good night") : h < 12 ? L("Доброго ранку", "Good morning") : h < 18 ? L("Доброго дня", "Good afternoon") : L("Доброго вечора", "Good evening");
};

/**
 * The home at a glance: one sentence for how it is, quick ways in (ask the Eye, sort the network, the
 * compass), every machine with its state, the network, what is coming, and what happened.
 */
export function Home({ open, go, chat, askEye }: { open: (n: Node) => void; go: (tab: Tab) => void; chat: (id: string) => void; askEye: (q: string) => void }) {
  const s = useHub();
  const v = verdict(s);
  const pc = mainPc(s);
  const pcIds = new Set((pc ? (s.live[pc.id]?.alerts ?? []) : []).map((a) => a.id));
  const feed: (Alert & { from: string })[] = [
    ...s.nodes.flatMap((n) => (s.live[n.id]?.alerts ?? []).map((a) => ({ ...a, from: n.name }))),
    ...s.homeAlerts.filter((a) => !pcIds.has(a.id)).map((a) => ({ ...a, from: pc?.name ?? "" })),
  ].sort((a, b) => b.at - a.at);
  const groups = grouped(feed).slice(0, 6);
  const devices = s.home?.devices ?? [];
  const online = devices.filter((d) => d.online).length;
  const fresh = devices.filter((d) => isNew(d, s.home)).length;
  const todo = unsorted(devices).length;
  const strangers = devices.filter((d) => d.trust === "stranger" && d.online).length;
  const coming = (s.home?.forecast ?? []).filter((f) => f.level !== "info");
  const [sheet, setSheet] = useState<string | null>(null);
  const [stories, setStories] = useState<StoryCard[] | null>(null);
  const morning = new Date();
  morning.setHours(5, 0, 0, 0);
  const unseen = storiesSeen() < morning.getTime();
  const sheetNode = sheet?.startsWith("node:") ? s.nodes.find((n) => `node:${n.id}` === sheet) ?? null : null;
  useChats();
  const lastEye = messages("eye").filter((m) => m.who === "them").at(-1);
  // Protection as the main PC tells it: a hit, something off or paused, or all working.
  const prot = pc ? s.live[pc.id]?.status?.protection : undefined;
  const protect = !prot
    ? { tone: "wait", title: L("Захист", "Protection"), sub: "—", detail: L("ПК ще не відповів.", "The PC has not answered yet.") }
    : prot.hit
      ? { tone: "bad", title: L("Тримає удар", "Holding off"), sub: prot.hit.name ?? "", detail: L(`Захист зупинив ${prot.hit.name ?? "підозрілу програму"} ${ago(prot.hit.at)}.`, `Protection stopped ${prot.hit.name ?? "a suspicious program"} ${ago(prot.hit.at)}.`) }
      : prot.off.length || prot.paused?.length
        ? { tone: "warn", title: L("Частково", "Partly"), sub: L(`вимкнено/пауза: ${prot.off.length + (prot.paused?.length ?? 0)}`, `off/paused: ${prot.off.length + (prot.paused?.length ?? 0)}`), detail: L("Частина захисту вимкнена або на паузі — подробиці на ПК.", "Part of the protection is off or paused — details on the PC.") }
        : { tone: "ok", title: L("Захищено", "Protected"), sub: L("усе працює", "all working"), detail: L("Усі щити працюють: автоматичний захист, шифрувальники, USB, мережа, закріплення, скрипти.", "Every shield works: automatic protection, ransomware, USB, network, persistence, scripts.") };

  return (
    <div className="screen">
      {snapshotAt > 0 && (
        <p className="state snapshot" data-testid="snapshot">
          🕓 {L(`Знімок від ${clock(snapshotAt / 1000)}. Пристрої поки не відповідають — може, ти не вдома.`, `A picture from ${clock(snapshotAt / 1000)}. The devices are not answering yet — maybe you are away.`)}
        </p>
      )}
      {s.update && (
        <section className="card update" data-testid="app-update">
          <h2>{L(`Нова версія застосунку: ${s.update.version}`, `A new version of the app: ${s.update.version}`)}</h2>
          <p className="muted small">{L(`Вона вже лежить на ${s.update.pc}. Натисни — телефон завантажить її з ПК, і Android запропонує встановити поверх (усе збережеться).`, `It is already on ${s.update.pc}. Press it — the phone downloads it from the PC, and Android offers to install it over this one (everything stays).`)}</p>
          <div className="actions">
            <button className="primary" onClick={() => void installUpdate(s.update!.url).catch(() => alert(L("Не вдалося відкрити завантаження. Відкрий у браузері телефона: ", "Could not open the download. Open in the phone's browser: ") + s.update!.url))}>
              {L("Оновити застосунок", "Update the app")}
            </button>
          </div>
        </section>
      )}
      {s.role === "admin" && s.nodes.length > 0 && !chosenCentre() && !hubCentre() && (
        <button className="banner" data-testid="setup-card" onClick={() => go("devices")}>
          <Icon name="spark" />
          <span>
            <b>{L("Налаштуй дім", "Set up the home")}</b>
            <small>{L("Вибери центр і запроси сім'ю — 2 кроки", "Choose the centre, invite the family — 2 steps")}</small>
          </span>
          <Icon name="chevron" />
        </button>
      )}
      {pc && (
        <button className={`story-ring ${unseen ? "" : "seen"}`} data-testid="stories-open" onClick={() => void loadStories(pc).then(setStories).catch(() => {})}>
          <span className="ring">
            <LivingEye size={40} />
          </span>
          <span>
            <b>{L("Звіт дому", "The home's report")}</b>
            <small>{unseen ? L("Нове: як минула ніч — гортай", "New: how the night went — swipe through") : L("Переглянути ще раз", "Watch again")}</small>
          </span>
        </button>
      )}
      {stories && stories.length > 0 && <Stories cards={stories} pc={pc ?? null} close={() => setStories(null)} ask={askEye} />}
      {/* The home in one tile: its pulse and one sentence; the events open from it. */}
      <button className={`tile-big ${v.level}`} data-testid="home-verdict" onClick={() => setSheet("events")}>
        <PulseRing />
        <span className="tile-words">
          <small className="muted">{greet()}</small>
          <b>{v.level === "alarm" ? L("Тривога вдома", "Alarm at home") : v.level === "check" ? L("Є що перевірити", "Something to check") : L("Удома спокійно", "All calm at home")}</b>
          <small className="muted">
            {v.level !== "calm" && v.risky[0] ? titleOf(v.risky[0]) : s.nodes.some((n) => s.live[n.id]?.lost) ? L("Не всі пристрої на зв'язку", "Not every device is in touch") : L("Подій за годину: ", "Events in the hour: ") + feed.filter((a) => Date.now() / 1000 - a.at < 3600).length}
          </small>
          {presenceList().length > 0 && (
            <span className="presence-chips" data-testid="presence">
              {presenceList().map((p) => (
                <i key={p.name} className={p.home ? "in" : "out"}>
                  {p.name}
                </i>
              ))}
            </span>
          )}
        </span>
      </button>

      <div className="tiles-grid">
        {s.nodes.map((n) => {
          const l = s.live[n.id];
          const st = l?.status;
          const power = st?.power as string | undefined;
          const state = !l ? "wait" : l.forgotten ? "bad" : l.lost ? (power === "asleep" || power === "off" ? "sleep" : "bad") : (l.alerts ?? []).some((a) => a.level === "risk" && Date.now() / 1000 - a.at < 3600) ? "bad" : "ok";
          const cpu = Math.round(st?.cpu ?? 0);
          return (
            <button key={n.id} className={`ltile ${state}`} onClick={() => setSheet(`node:${n.id}`)} data-testid="device-tile">
              <span className="ltile-top">
                <Icon name={n.kind === "linux" ? "server" : "pc"} />
                <i className="dot" />
              </span>
              <b>{n.name}</b>
              <small>{!l ? L("під'єднуюсь…", "connecting…") : l.forgotten ? L("забув цей телефон", "forgot this phone") : l.lost ? (power === "asleep" ? L("спить", "asleep") : power === "off" ? L("вимкнений", "off") : L("не на зв'язку", "out of touch")) : <>
                    <CountUp value={cpu} />%{st?.cpuTemp ? <> · <CountUp value={st.cpuTemp} />°</> : null}
                  </>}</small>
              {l && !l.lost && <span className="meter"><span style={{ width: `${Math.min(100, Math.max(3, cpu))}%` }} /></span>}
            </button>
          );
        })}
        <button className={`ltile ${strangers ? "bad" : todo || fresh ? "warn" : "ok"}`} onClick={() => go("network")}>
          <span className="ltile-top">
            <Icon name="network" />
            {todo > 0 && <em className="count">{todo}</em>}
          </span>
          <b className="big">{s.home ? <CountUp value={online} /> : "—"}</b>
          <small>{strangers ? L(`у мережі · чужих: ${strangers}`, `online · strangers: ${strangers}`) : fresh ? L(`у мережі · нових: ${fresh}`, `online · new: ${fresh}`) : L("у мережі", "online")}</small>
        </button>
        <button className={`ltile ${protect.tone}`} onClick={() => setSheet("protect")}>
          <span className="ltile-top">
            <Icon name="shield" />
          </span>
          <b>{protect.title}</b>
          <small>{protect.sub}</small>
        </button>
        <button className="ltile eye" onClick={() => chat("eye")}>
          <span className="ltile-top">
            <Icon name="eye" />
          </span>
          <b>{L("Око", "The Eye")}</b>
          <small className="clip2">{lastEye ? lastEye.text.replace(/[#*>`|_-]+/g, " ").trim() : L("Спитай, що вдома", "Ask how the home is")}</small>
        </button>
        {coming.length > 0 && (
          <button className="ltile warn wide" onClick={() => setSheet("coming")}>
            <span className="ltile-top">
              <Icon name="spark" />
            </span>
            <b>{forecastTitle(coming[0])}</b>
            <small className="clip2">{forecastText(coming[0])}</small>
          </button>
        )}
      </div>

      <Sheet open={sheet === "events"} close={() => setSheet(null)} title={L("Що відбувалося", "What happened")}>
        {!groups.length ? (
          <p className="muted">{L("Тихо: жодних подій.", "Quiet: nothing happened.")}</p>
        ) : (
          <ul className="alerts">
            {groups.map(({ a, times: n }) => (
              <li key={`${a.from}:${a.id}`} className={a.level}>
                <b>{titleOf(a)}</b>
                <span>{bodyOf(a)}</span>
                <small className="muted">
                  {a.from} · {n > 1 ? `${times(n)} · ${L("востаннє", "last")} ${ago(a.at)}` : ago(a.at)}
                </small>
              </li>
            ))}
          </ul>
        )}
        <PulseLegend />
      </Sheet>
      <Sheet open={!!sheetNode} close={() => setSheet(null)} title={sheetNode?.name} tall>
        {sheetNode && <Panel node={sheetNode} />}
      </Sheet>
      <Sheet open={sheet === "protect"} close={() => setSheet(null)} title={L("Захист", "Protection")}>
        <p className={`state ${protect.tone === "bad" ? "risk" : protect.tone === "warn" ? "warn" : "ok"}`}>{protect.detail}</p>
        {pc && (
          <button className="primary" onClick={() => (setSheet(null), open(pc))}>
            {L("Відкрити ПК", "Open the PC")}
          </button>
        )}
      </Sheet>
      <Sheet open={sheet === "coming"} close={() => setSheet(null)} title={L("Що буде", "What is coming")}>
        {coming.map((f) => (
          <p key={f.id} className={`state ${f.level}`}>
            <b>{forecastTitle(f)}</b>
            <br />
            <span className="small">{forecastText(f)}</span>
          </p>
        ))}
      </Sheet>
    </div>
  );
}
