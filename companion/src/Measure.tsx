import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { mainPc, useHub } from "./hub";
import { call, setDeviceName } from "./nodes";
import { onSensors, sensors, startSensors, stopSensors } from "./sensors";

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
          {l === "N" ? "Пн" : l === "E" ? "Сх" : l === "S" ? "Пд" : "Зх"}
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
        <h2>Компас до роутера</h2>
        <p className="muted">
          Телефон послухає Wi-Fi там, де ти стоїш, і {pc ? "DelphEye на комп'ютері покаже" : "покаже"} напрям до роутера й силу сигналу. Поки ти не натиснеш «Почати», нічого не сканується.
        </p>
        <ol className="steps">
          <li>Стань там, де хочеш перевірити зв'язок, — наприклад, у кімнаті, де Wi-Fi слабкий.</li>
          <li>Тримай телефон рівно перед собою, екраном угору, подалі від металу й великої техніки.</li>
          <li>Натисни «Почати» й повільно, за пів хвилини, обернися на місці на повне коло.</li>
          <li>{pc ? `Стрілку видно в DelphEye на ${pc.name}: Wi-Fi → Розширений → «Телефон».` : "Під'єднай ПК з DelphEye, щоб побачити стрілку до роутера."}</li>
        </ol>
        <button className="primary" onClick={start}>
          Почати
        </button>
        <p className="muted small">Android попросить дозвіл на місцезнаходження: без нього він не показує застосункам мережі навколо. Дані йдуть лише на твій комп'ютер.</p>
      </section>
    );

  return (
    <>
      <section className="card center">
        <Compass heading={heading} />
        <div className="row">
          <div>
            <b>{heading === null ? "—" : `${Math.round(heading)}°`}</b>
            <span>напрям</span>
          </div>
          <div>
            <b>{steps}</b>
            <span>кроків</span>
          </div>
          <div>
            <b>{heard.length}</b>
            <span>мереж чути</span>
          </div>
        </div>
        {heading === null ? (
          <p className="muted small">Компас ще не відповів. Покрути телефон «вісімкою» — це калібрує його.</p>
        ) : (
          <>
            <div className="turn">
              <i style={{ width: `${Math.round((covered / 12) * 100)}%` }} />
            </div>
            <p className="muted small">
              {covered >= 8 ? (pc ? "Коло пройдено — подивись на стрілку в DelphEye на комп'ютері. Ще одне коло зробить її точнішою." : "Коло пройдено. Під'єднай ПК, щоб побачити стрілку до роутера.") : `Обертайся повільно: пройдено ${Math.round((covered / 12) * 100)} % кола.`}
            </p>
          </>
        )}
      </section>
      <section className="card">
        <h2>Твоя мережа</h2>
        <p className="big">{own?.ssid || "—"}</p>
        <p className="muted">{linkRssi !== null ? `${linkRssi} dBm` : "Телефон не підключений до Wi-Fi"}</p>
      </section>
      {permission !== "granted" && <p className="warn">Android показує мережі навколо лише з дозволом на місцезнаходження і з увімкненим GPS. Дозволь його в налаштуваннях застосунку.</p>}
      <button onClick={() => setMeasuring(false)}>Зупинити вимірювання</button>
      <p className="muted small">Порада: Android дозволяє програмам сканувати Wi-Fi лише 4 рази на 2 хвилини. Для живого стеження вимкни обмеження: Налаштування → Параметри розробника → «Обмеження сканування Wi-Fi».</p>
    </>
  );
}
