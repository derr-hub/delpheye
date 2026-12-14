import { invoke } from "@tauri-apps/api/core";
import type { GuardAction, LiveData } from "./defense";
import type { Program } from "./pcmap";

/**
 * The typed door to the Rust side: each command with what it takes and what it gives back, so a renamed
 * field or a wrong argument fails at build time instead of in front of the person. New code calls `call`;
 * older code still uses `invoke` directly and moves over as it is touched. A test checks that every command
 * the interface calls is really registered in src-tauri/src/lib.rs.
 */

export interface Setting {
  key: string;
  kind: "bool" | "choice" | "text";
  value: string;
  default: string;
  choices: string[];
}

export interface EffectView {
  id: number;
  at: number;
  kind: "startup" | "space";
  what: string[];
  metric: "boot" | "idleRam" | "space";
  before: number | null;
  after: number | null;
  verdict: "better" | "same" | "worse" | "waiting";
  readyAt: number | null;
  refilled: number | null;
}

export interface EventView {
  at: number;
  source: "timeline" | "action" | "alert" | "game" | "device" | "net";
  kind: string;
  level: "info" | "warn" | "risk";
  name: string;
  titleUk: string | null;
  titleEn: string | null;
  bodyUk: string | null;
  bodyEn: string | null;
  data: Record<string, unknown>;
}

export interface JobView {
  name: string;
  everySecs: number;
  heavy: boolean;
  lastRun: number | null;
  lastMs: number;
  runs: number;
  running: boolean;
  nextIn: number;
  waiting: string | null;
}

export interface PhoneCheck {
  listening: boolean;
  addresses: string[];
  port: number;
  firewall: { profile: string; on: boolean | null; allowed: boolean | null; blocked: boolean };
  vpn: boolean;
  lastHit: [number, string] | null;
  checkUrls: string[];
}

export interface ApkOffer {
  available: boolean;
  mb: number;
  urls: string[];
  pages: string[];
  code: string;
}

export interface UsbView {
  watching: boolean;
  present: [string, { name: string; class: string; first: number; last: number }][];
  newToday: number;
  known: number;
}

type None = Record<string, never>;

export interface Commands {
  settings_all: { args: None; result: Setting[] };
  settings_set: { args: { key: string; value: string }; result: null };
  security_live: { args: None; result: LiveData };
  security_guard: { args: None; result: { running: boolean; on: boolean; auto: boolean; elevated: boolean; held: { pid: number; name: string; cmd: string; reason: string; at: number }[]; recent: GuardAction[] } };
  security_usb: { args: None; result: UsbView };
  security_net: { args: None; result: { source: string; libraries: boolean; recent: unknown[]; oddLibraries: unknown[]; programsKnown: number } };
  events_list: { args: { from: number; to?: number; limit?: number }; result: EventView[] };
  effects_list: { args: { days?: number }; result: EffectView[] };
  pcmap_programs: { args: { fresh?: boolean }; result: Program[] };
  pcmap_uninstall: { args: { key: string }; result: null };
  scheduler_status: { args: None; result: { jobs: JobView[]; hold: string | null } };
  companion_check: { args: None; result: PhoneCheck };
  companion_firewall_allow: { args: None; result: null };
  companion_apk: { args: None; result: ApkOffer };
  companion_download: { args: None; result: ApkOffer };
  startup_set: { args: { id: string; target: string }; result: unknown };
  startup_revert: { args: { ids: string[] }; result: { reverted: number; failed: string[] } };
  gamemode_set: { args: { on: boolean }; result: unknown };
}

export type Command = keyof Commands;

/** One call to the Rust side, typed by the command's name. */
export function call<K extends Command>(cmd: K, ...args: Commands[K]["args"] extends None ? [] : [Commands[K]["args"]]): Promise<Commands[K]["result"]> {
  return invoke<Commands[K]["result"]>(cmd, (args[0] ?? {}) as Record<string, unknown>);
}

/** The command names registered in lib.rs's generate_handler! list. */
export function registered(libRs: string): Set<string> {
  const start = libRs.indexOf("generate_handler![");
  const end = libRs.indexOf("])", start);
  const body = libRs.slice(start, end);
  return new Set([...body.matchAll(/(?:[a-z_]+::)*([a-z_][a-z0-9_]*)\s*,?/g)].map((m) => m[1]).filter((x) => x !== "generate_handler"));
}

/** Every command name a piece of interface code calls. */
export function called(source: string): string[] {
  return [...source.matchAll(/\b(?:invoke|call)(?:<[^()]*?>)?\(\s*["']([a-z_][a-z0-9_]*)["']/g)].map((m) => m[1]);
}
