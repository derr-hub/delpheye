import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { addLook } from "./eyeLook";

/** A frame-rate drop in a game session and its likely reason (see src-tauri/src/games.rs). */
export interface Drop {
  t: number;
  from: number;
  to: number;
  seconds: number;
  cause: "heat" | "background" | "cpu" | "core" | "gpu" | "vram" | "memory" | "unknown";
  who: string | null;
}

export interface GameSession {
  name: string;
  start: number;
  end: number;
  minutes: number;
  fpsAvg: number | null;
  fpsLow: number | null;
  cpuAvg: number;
  gpuAvg: number | null;
  cpuTempMax: number | null;
  gpuTempMax: number | null;
  hotSeconds: number;
  drops: Drop[];
}

/** A game's history from the time machine (see src-tauri/src/timeline/profiles.rs). */
export interface ProfileSession {
  start: number;
  end: number;
  minutes: number;
  fps: number | null;
  fpsLow: number | null;
  cpuTemp: number | null;
  gpuTemp: number | null;
}
export interface Profile {
  name: string;
  title: string | null;
  hours: number;
  fps: number | null;
  cpuTempMax: number | null;
  gpuTempMax: number | null;
  sessions: ProfileSession[];
  trend: { change: number; since: number; suspects: { t: number; kind: "driver" | "update" | "program"; name: string }[] } | null;
}

export const useGames = create<{ sessions: GameSession[] | null; profiles: Profile[] | null }>(() => ({ sessions: null, profiles: null }));

let listening = false;

export function loadGames() {
  invoke<GameSession[]>("games_sessions", { limit: 30 })
    .then((sessions) => useGames.setState({ sessions }))
    .catch(() => useGames.setState({ sessions: [] }));
  invoke<Profile[]>("timeline_game_profiles", { days: 180 })
    .then((profiles) => useGames.setState({ profiles }))
    .catch(() => useGames.setState({ profiles: [] }));
  if (!listening && "__TAURI_INTERNALS__" in window) {
    listening = true;
    listen<GameSession>("game:session", ({ payload }) => useGames.setState((s) => ({ sessions: [payload, ...(s.sessions ?? [])] }))).catch(() => {});
  }
}

const exe = (n: string) => n.replace(/\.exe$/i, "");

// The Eye reads the latest sessions as plain lines.
addLook("games", async () => {
  const list = await invoke<GameSession[]>("games_sessions", { limit: 3 });
  const profiles = await invoke<Profile[]>("timeline_game_profiles", { days: 180 }).catch(() => [] as Profile[]);
  const day = (u: number) => new Date(u * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  const history = profiles.slice(0, 6).map(
    (p) =>
      `- ${p.title ?? exe(p.name)}: ${p.sessions.length} sessions, ${p.hours} h in the last months${p.fps !== null ? `, ${p.fps} FPS on average` : ""}${p.cpuTempMax !== null ? `, processor up to ${p.cpuTempMax} °C` : ""}${
        p.trend ? `; ${p.trend.change < 0 ? `${-p.trend.change}% SLOWER` : `${p.trend.change}% faster`} since ${day(p.trend.since)}${p.trend.suspects.length ? ` — changed in between: ${p.trend.suspects.map((s) => `${s.kind} ${s.name} (${day(s.t)})`).join(", ")}` : ""}` : ""
      }`,
  );
  if (!list.length && !history.length) return "No games recorded yet (a session is recorded after 3 minutes of play; FPS needs DelphEye running as administrator).";
  return [
    ...(history.length ? ["Games over the last months:", ...history] : []),
    ...(list.length ? ["Latest game sessions:"] : []),
    ...list.map((s) => {
      const when = new Date(s.start * 1000).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
      const fps = s.fpsAvg !== null ? `${s.fpsAvg} FPS on average, ${s.fpsLow ?? "?"} at its worst 1%` : "FPS not measured (needs administrator rights)";
      const temps = [s.cpuTempMax !== null && `processor up to ${s.cpuTempMax} °C`, s.gpuTempMax !== null && `graphics up to ${s.gpuTempMax} °C`].filter(Boolean).join(", ");
      const drops = s.drops.length
        ? `drops: ${s.drops.map((d) => `${d.from}→${d.to} FPS for ${d.seconds} s (${d.cause === "background" ? `${exe(d.who ?? "another program")} was busy` : d.cause === "heat" ? "the processor slowed from heat" : d.cause === "cpu" ? "the processor was fully busy" : d.cause === "core" ? "one processor core at its limit while the card waited" : d.cause === "gpu" ? "the graphics card at its limit" : d.cause === "vram" ? "video memory full" : d.cause === "memory" ? "the PC's memory full" : "cause unclear"})`).join("; ")}`
        : "no drops";
      return `- ${exe(s.name)}, ${when}, ${s.minutes} min: ${fps}; ${temps || "no temperatures"}${s.hotSeconds ? `; slowed from heat for ${Math.round(s.hotSeconds / 60)} min` : ""}; ${drops}`;
    }),
  ].join("\n");
});
