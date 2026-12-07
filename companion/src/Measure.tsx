import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { mainPc, useHub } from "./hub";
import { call, setDeviceName } from "./nodes";
import { onSensors, sensors, startSensors, stopSensors } from "./sensors";
import { L, uk } from "./lang";

interface Heard {
  bssid: string;
  ssid: string;
  rssi: number;
  freq: number;
}

function Compass({ heading }: { heading: number | null }) {
  return (
    <svg viewBox="-110 -110 220 220" className="compass">
      <circle r={100} className="ring" />
      {["N", "E", "S", "W"].map((l, i) => (
        <text key={l} x={Math.sin((i * Math.PI) / 2) * 82} y={-Math.cos((i * Math.PI) / 2) * 82 + 6} textAnchor="middle" transform={`rotate(${-(heading ?? 0)})`} className={l === "N" ? "north" : "mark"}>
          {uk() ? (l === "N" ? "Пн" : l === "E" ? "Сх" : l === "S" ? "Пд" : "Зх") : l}
        </text>
      ))}
      <path d="M 0 -70 L 10 0 L 0 -8 L -10 0 Z" className="needle" />
      <circle r={6} className="hub" />
    </svg>
  );
}

/**
 * The compass to the router: nothing is scanned or sent until the person stands where the steps say and
 * presses Start. Then the phone hears the Wi-Fi and turns with the person; the main PC draws the arrow.
 */
export function Measure() {
  const s = useHub();
  const pc = mainPc(s);
  const [measuring, setMeasuring] = useState(false);
  const [permission, setPermission] = useState("unknown");
  const [heading, setHeading] = useState<number | null>(null);
  const [steps, setSteps] = useState(0);
  const [heard, setHeard] = useState<Heard[]>([]);
  const [linkRssi, setLinkRssi] = useState<number | null>(null);
  const [covered, setCovered] = useState(0);
  const scanAt = useRef<number | null>(null);
  const latest = useRef<{ scan: Heard[]; linkBssid: string | null; linkRssi: number | null }>({ scan: [], linkBssid: null, linkRssi: null });

  useEffect(() => {
    if (!measuring) return;
    startSensors();
    const seen = new Set<number>();
    setCovered(0);
    const off = onSensors(() => {
      setHeading(sensors.heading);
      setSteps(sensors.steps);
      if (sensors.heading !== null) {
        seen.add(Math.floor((((sensors.heading % 360) + 360) % 360) / 30));
        setCovered(seen.size);
      }
    });
    return () => {
      off();
      stopSensors();
      setHeading(null);
    };
  }, [measuring]);

  useEffect(() => {
    if (!measuring) return;
    const tick = async () => {
      try {
        const r = await invoke<{ results: (Heard & { age?: number })[]; linkBssid?: string; linkRssi?: number; device?: string }>("wifi_scan");
        if (r.device) setDeviceName(r.device);
        const scan = (r.results ?? []).map((x) => ({ bssid: (x.bssid ?? "").toUpperCase(), ssid: x.ssid ?? "", rssi: x.rssi, freq: x.freq ?? 0 }));
        const newest = Math.min(...(r.results ?? []).map((x) => x.age ?? 0));
        scanAt.current = Number.isFinite(newest) ? Date.now() - newest : Date.now();
        latest.current = { scan, linkBssid: r.linkBssid?.toUpperCase() ?? null, linkRssi: r.linkRssi ?? null };
        setHeard(scan);
        setLinkRssi(r.linkRssi ?? null);
      } catch {
        /* the next tick tries again */
      }
    };
    tick();
    const id = window.setInterval(tick, 4000);
    return () => window.clearInterval(id);
  }, [measuring]);

  // While measuring, a frame to the main PC every second.
  useEffect(() => {
    if (!pc || !measuring) return;
    const id = window.setInterval(() => {
      const frame = { t: Date.now(), heading: sensors.heading, steps: sensors.steps, scan: latest.current.scan, scanAt: scanAt.current, linkBssid: latest.current.linkBssid, linkRssi: latest.current.linkRssi };
      void call(pc, "/frame", { frame }).catch(() => {});
    }, 1000);
    return () => window.clearInterval(id);
  }, [pc, measuring]);

  const start = async () => {
    try {
      const r = await invoke<Record<string, string>>("wifi_permission", { what: "location" });
      setPermission(r.location ?? "unknown");
    } catch (e) {
      setPermission(String(e));
    }
    setMeasuring(true);
  };

  const own = heard.find((h) => h.bssid === latest.current.linkBssid);
  if (!measuring)
    return (
      <section className="card" data-testid="measure-intro">
        <h2>{L("Компас до роутера", "Compass to the router")}</h2>
        <p className="muted">
          {L(`Телефон послухає Wi-Fi там, де ти стоїш, і ${pc ? "DelphEye на комп'ютері покаже" : "покаже"} напрям до роутера й силу сигналу. Поки ти не натиснеш «Почати», нічого не сканується.`, `The phone listens to Wi-Fi where you stand, and ${pc ? "DelphEye on the computer shows" : "shows"} the way to the router and the signal strength. Nothing is scanned until you press \u201cStart\u201d.`)}
        </p>
        <ol className="steps">
          <li>{L("Стань там, де хочеш перевірити зв'язок, — наприклад, у кімнаті, де Wi-Fi слабкий.", "Stand where you want to check the signal — say, in a room where Wi-Fi is weak.")}</li>
          <li>{L("Тримай телефон рівно перед собою, екраном угору, подалі від металу й великої техніки.", "Hold the phone level in front of you, screen up, away from metal and big appliances.")}</li>
          <li>{L("Натисни «Почати» й повільно, за пів хвилини, обернися на місці на повне коло.", "Press \u201cStart\u201d and slowly, over half a minute, turn a full circle on the spot.")}</li>
          <li>{pc ? L(`Стрілку видно в DelphEye на ${pc.name}: Wi-Fi → Розширений → «Телефон».`, `The arrow shows in DelphEye on ${pc.name}: Wi-Fi → Advanced → \u201cPhone\u201d.`) : L("Під'єднай ПК з DelphEye, щоб побачити стрілку до роутера.", "Connect a PC with DelphEye to see the arrow to the router.")}</li>
        </ol>
        <button className="primary" onClick={start}>
          {L("Почати", "Start")}
        </button>
        <p className="muted small">{L("Android попросить дозвіл на місцезнаходження: без нього він не показує застосункам мережі навколо. Дані йдуть лише на твій комп'ютер.", "Android asks for the location permission: without it, apps are not shown the networks around. The data goes only to your computer.")}</p>
      </section>
    );

  return (
    <>
      <section className="card center">
        <Compass heading={heading} />
        <div className="row">
          <div>
            <b>{heading === null ? "—" : `${Math.round(heading)}°`}</b>
            <span>{L("напрям", "heading")}</span>
          </div>
          <div>
            <b>{steps}</b>
            <span>{L("кроків", "steps")}</span>
          </div>
          <div>
            <b>{heard.length}</b>
            <span>{L("мереж чути", "networks heard")}</span>
          </div>
        </div>
        {heading === null ? (
          <p className="muted small">{L("Компас ще не відповів. Покрути телефон «вісімкою» — це калібрує його.", "The compass has not answered yet. Move the phone in a figure eight — that calibrates it.")}</p>
        ) : (
          <>
            <div className="turn">
              <i style={{ width: `${Math.round((covered / 12) * 100)}%` }} />
            </div>
            <p className="muted small">
              {covered >= 8 ? (pc ? L("Коло пройдено — подивись на стрілку в DelphEye на комп'ютері. Ще одне коло зробить її точнішою.", "Circle done — look at the arrow in DelphEye on the computer. One more circle makes it sharper.") : L("Коло пройдено. Під'єднай ПК, щоб побачити стрілку до роутера.", "Circle done. Connect a PC to see the arrow to the router.")) : L(`Обертайся повільно: пройдено ${Math.round((covered / 12) * 100)} % кола.`, `Turn slowly: ${Math.round((covered / 12) * 100)} % of the circle done.`)}
            </p>
          </>
        )}
      </section>
      <section className="card">
        <h2>{L("Твоя мережа", "Your network")}</h2>
        <p className="big">{own?.ssid || "—"}</p>
        <p className="muted">{linkRssi !== null ? `${linkRssi} dBm` : L("Телефон не підключений до Wi-Fi", "The phone is not on Wi-Fi")}</p>
      </section>
      {permission !== "granted" && <p className="warn">{L("Android показує мережі навколо лише з дозволом на місцезнаходження і з увімкненим GPS. Дозволь його в налаштуваннях застосунку.", "Android shows the networks around only with the location permission and GPS on. Allow it in the app's settings.")}</p>}
      <button onClick={() => setMeasuring(false)}>{L("Зупинити вимірювання", "Stop measuring")}</button>
      <p className="muted small">{L("Порада: Android дозволяє програмам сканувати Wi-Fi лише 4 рази на 2 хвилини. Для живого стеження вимкни обмеження: Налаштування → Параметри розробника → «Обмеження сканування Wi-Fi».", "Tip: Android lets apps scan Wi-Fi only 4 times per 2 minutes. For live tracking turn the limit off: Settings → Developer options → \u201cWi-Fi scan throttling\u201d.")}</p>
    </>
  );
}
