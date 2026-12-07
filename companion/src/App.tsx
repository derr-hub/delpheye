import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { AddNode } from "./AddNode";
import { Devices } from "./Devices";
import { EyeChat } from "./EyeChat";
import { Home } from "./Home";
import { start, useHub, verdict } from "./hub";
import { Measure } from "./Measure";
import { NetworkView } from "./NetworkView";
import type { Node } from "./nodes";

type Tab = "home" | "devices" | "network" | "eye";

/**
 * DelphEye on the phone: the home's PCs, servers and network in one place — how each is now, what happened,
 * what is coming, and the Eye to ask. Everything over the home network; no server in between.
 */
export function App() {
  const s = useHub();
  const [tab, setTab] = useState<Tab>("home");
  const [open, setOpen] = useState<Node | null>(null);
  const [ready, setReady] = useState(false);

  // Newer Android asks before an app may reach devices on the home network: asked once, at launch.
  useEffect(() => {
    invoke("wifi_permission", { what: "nearby" })
      .catch(() => {})
      .finally(() => setReady(true));
  }, []);

  useEffect(() => {
    if (ready) start();
  }, [ready]);

  const v = verdict(s);
  const go = (t: Tab) => {
    setTab(t);
    if (t !== "devices") setOpen(null);
    window.scrollTo(0, 0);
  };

  if (!s.nodes.length)
    return (
      <main>
        <header>
          <div className="logo">◉</div>
          <div>
            <h1>DelphEye</h1>
            <p className="status idle">Ще нічого не під'єднано</p>
          </div>
        </header>
        <section className="card">
          <h2>Твій дім в одному місці</h2>
          <p className="muted">
            Під'єднай комп'ютери з DelphEye й домашні сервери з агентом — і телефон покаже, як вони зараз, хто в мережі, сповістить про спроби злому, збої й нові пристрої, а Око відповість, що відбувалося й що буде. Усе через домашній Wi-Fi.
          </p>
        </section>
        {ready && <AddNode />}
        <details className="card">
          <summary>Компас до роутера (без під'єднання)</summary>
          <Measure />
        </details>
      </main>
    );

  return (
    <main className="with-nav">
      <header>
        <div className={`logo ${v.level}`}>◉</div>
        <div>
          <h1>DelphEye</h1>
          <p className={`status ${v.level === "calm" ? "live" : v.level === "alarm" ? "lost" : "pairing"}`}>
            {v.level === "alarm" ? "Тривога" : v.level === "check" ? "Є що перевірити" : "Удома спокійно"} · пристроїв: {s.nodes.length}
          </p>
        </div>
      </header>

      {tab === "home" && (
        <Home
          open={(n) => {
            setOpen(n);
            setTab("devices");
          }}
          go={go}
        />
      )}
      {tab === "devices" && <Devices open={open} setOpen={setOpen} />}
      {tab === "network" && <NetworkView />}
      {tab === "eye" && <EyeChat />}

      <nav className="bottom">
        {(
          [
            ["home", "⌂", "Дім"],
            ["devices", "▣", "Пристрої"],
            ["network", "◎", "Мережа"],
            ["eye", "◉", "Око"],
          ] as const
        ).map(([t, icon, label]) => (
          <button key={t} className={tab === t ? "on" : ""} onClick={() => go(t)}>
            <span>{icon}</span>
            {label}
          </button>
        ))}
      </nav>
    </main>
  );
}
