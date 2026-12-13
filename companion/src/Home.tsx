import { bodyOf, chosenCentre, forecastText, forecastTitle, hubCentre, installUpdate, isNew, mainPc, presenceList, snapshotAt, titleOf, useHub, verdict, type Alert } from "./hub";
import { Skeleton } from "./Skeleton";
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
export function Home({ open, go, chat }: { open: (n: Node) => void; go: (tab: Tab) => void; chat: (id: string) => void }) {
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
        <section className="card setup" data-testid="setup-card">
          <h2>{L("Налаштуй дім", "Set up the home")}</h2>
          <p className="muted small">{L("Два кроки, і дім працює як одне ціле: вибери центр і запроси сім'ю.", "Two steps and the home works as one: choose the centre and invite the family.")}</p>
          <div className="actions">
            <button className="primary" onClick={() => go("devices")}>
              {L("Вибрати центр", "Choose the centre")}
            </button>
            <button onClick={() => go("devices")}>{L("Запросити сім'ю", "Invite the family")}</button>
          </div>
        </section>
      )}
      <section className={`card hero ${v.level}`} data-testid="home-verdict">
        <div className="hero-top">
          <PulseRing />
          <div className="hero-words">
        <p className="greet">{greet()}</p>
        <h2>{v.level === "alarm" ? L("Тривога вдома", "Alarm at home") : v.level === "check" ? L("Є що перевірити", "Something to check") : L("Удома спокійно", "All calm at home")}</h2>
        <p className="muted small">
          {v.level === "alarm"
            ? v.risky[0] && titleOf(v.risky[0])
            : v.level === "check"
              ? s.nodes.some((n) => s.live[n.id]?.lost)
                ? L("Не всі пристрої на зв'язку.", "Not every device is in touch.")
                : v.risky[0] && titleOf(v.risky[0])
              : L("Жодних загроз і збоїв за останні години.", "No threats or failures in the last hours.")}
        </p>
          </div>
        </div>
        <PulseLegend />
        {presenceList().length > 0 && (
          <p className="presence" data-testid="presence">
            {L("Вдома:", "Home:")}{" "}
            {presenceList().map((p, i) => (
              <span key={p.name} className={p.home ? "in" : "out"}>
                {i ? ", " : ""}
                {p.name}
                {p.home ? "" : L(" (не вдома)", " (away)")}
              </span>
            ))}
          </p>
        )}
        <div className="quick">
          <button onClick={() => chat("eye")}>
            <Icon name="eye" />
            {L("Запитати Око", "Ask the Eye")}
          </button>
          <button onClick={() => go("network")}>
            <Icon name="shield" />
            {todo ? L(`Розібрати (${todo})`, `Sort (${todo})`) : L("Мережа", "Network")}
          </button>
          <button onClick={() => go("chats")}>
            <Icon name="chat" />
            {L("Розмови", "Chats")}
          </button>
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <h2>{L("Пристрої", "Devices")}</h2>
          <button className="icon-btn" onClick={() => go("devices")} aria-label={L("Додати", "Add")}>
            <Icon name="plus" />
          </button>
        </div>
        <ul className="devices">
          {s.nodes.map((n) => {
            const l = s.live[n.id];
            const st = l?.status;
            const ok = l && !l.lost && !l.forgotten;
            return (
              <li key={n.id}>
                <button className="dev" onClick={() => open(n)}>
                  <span className="dev-icon">
                    <Icon name={n.kind === "linux" ? "server" : "pc"} />
                  </span>
                  <span className="what">
                    <b>{n.name}</b>
                    <small className="muted">{!l ? L("під'єднуюсь…", "connecting…") : l.forgotten ? L("забув цей телефон", "forgot this phone") : l.lost ? L("не на зв'язку", "out of touch") : `${L("процесор", "CPU")} ${Math.round(st?.cpu ?? 0)}%${st?.cpuTemp ? ` · ${st.cpuTemp}°` : ""} · ${L("пам'ять", "memory")} ${Math.round(st?.ram ?? 0)}%`}</small>
                  </span>
                  <span />
                  <i className={ok ? "dot on" : "dot"} />
                </button>
              </li>
            );
          })}
        </ul>
      </section>

      <section className="card" onClick={() => go("network")}>
        <div className="card-head">
          <h2>{L("Мережа", "Network")}</h2>
          <Icon name="network" />
        </div>
        {s.home ? (
          <p>
            {L("Зараз на зв'язку", "Online now:")} <b>{online}</b> {L("пристр.", "devices")}
            {strangers > 0 ? <span className="error"> · {L("чужих", "strangers")}: {strangers}</span> : null}
            {fresh > 0 ? <span className="warn"> · {L("нових за добу", "new today")}: {fresh}</span> : null}
            {todo > 0 ? <span className="muted"> · {L("не розібрано", "unsorted")}: {todo}</span> : null}
          </p>
        ) : pc ? (
          <Skeleton rows={2} />
        ) : (
          <p className="muted">{L("Мережу бачить ПК з DelphEye — під'єднай його.", "A PC with DelphEye sees the network — connect it.")}</p>
        )}
      </section>

      {coming.length > 0 && (
        <section className="card">
          <div className="card-head">
            <h2>{L("Що буде", "What is coming")}</h2>
            <Icon name="spark" />
          </div>
          {coming.map((f) => (
            <p key={f.id} className={`state ${f.level}`}>
              <b>{forecastTitle(f)}</b>
              <br />
              <span className="small">{forecastText(f)}</span>
            </p>
          ))}
        </section>
      )}

      <section className="card">
        <div className="card-head">
          <h2>{L("Що відбувалося", "What happened")}</h2>
          <Icon name="bell" />
        </div>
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
      </section>
    </div>
  );
}
