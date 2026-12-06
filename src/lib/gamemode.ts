import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

/** Game mode as the core reports it (see src-tauri/src/gamemode.rs). */
export interface GameMode {
  /** The person lets it switch on by itself. */
  on: boolean;
  /** Something fills the screen right now. */
  active: boolean;
  /** Minutes it has been on. */
  minutes: number;
  /** Alerts held back until the game ends. */
  held: number;
}

export const useGameMode = create<{ status: GameMode | null }>(() => ({ status: null }));

let listening = false;

/** Reads the state once and follows its changes. */
export function loadGameMode() {
  invoke<GameMode>("gamemode_status")
    .then((status) => useGameMode.setState({ status }))
    .catch(() => {});
  if (!listening && "__TAURI_INTERNALS__" in window) {
    listening = true;
    listen<GameMode>("gamemode", ({ payload }) => useGameMode.setState({ status: payload })).catch(() => {});
  }
}

export async function setGameMode(on: boolean) {
  const status = await invoke<GameMode>("gamemode_set", { on });
  useGameMode.setState({ status });
}
