import { useSyncExternalStore } from "react";

/**
 * The home's messenger, kept on the phone: a conversation with the Eye, one with each PC and server (what
 * happened on it, and messages to it), and one with each family phone paired to the main PC. Every
 * conversation's history stays here (the last 300 messages of each), so nothing is lost when the app closes.
 */
export interface Msg {
  /** Unique within a chat: "a:<node>:<alert id>" for what came from a machine, "m:<time>" for the rest. */
  id: string;
  at: number;
  who: "me" | "them" | "event";
  text: string;
  title?: string;
  level?: "info" | "warn" | "risk";
  /** The Eye answered from plain facts (no model chosen on the PC). */
  plain?: boolean;
  failed?: boolean;
  /** The Eye wrote first and offers answers (2.0): a request to the PC, or a question to the Eye. */
  choices?: { label: string; route?: string; body?: Record<string, unknown>; ask?: string }[];
  /** A small picture shown in the bubble (a photo sent to the Eye), as a data URL. */
  image?: string;
  /** A change the Eye proposes (it happens on the PC only after the person confirms with a fingerprint). */
  plan?: { skill: string; args: unknown; title: string; lines: string[]; warn?: string | null };
  /** What became of the plan: done, or the reason it was not. */
  planState?: "done" | "busy" | string;
  /** The answer chosen, once tapped. */
  chosen?: string;
}

export type ChatKind = "eye" | "pc" | "server" | "phone";
export interface Chat {
  id: string;
  kind: ChatKind;
  name: string;
}

const KEY = "companion.chats";
const READ = "companion.read";
const load = <T,>(k: string, d: T): T => {
  try {
    return JSON.parse(localStorage.getItem(k) ?? "null") ?? d;
  } catch {
    return d;
  }
};

let chats: Record<string, Msg[]> = load(KEY, {});
let read: Record<string, number> = load(READ, {});
let version = 0;
const listeners = new Set<() => void>();
const changed = () => {
  version++;
  localStorage.setItem(KEY, JSON.stringify(chats));
  localStorage.setItem(READ, JSON.stringify(read));
  listeners.forEach((l) => l());
};

export function useChats() {
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => version,
  );
  return { chats, read };
}

export const messages = (id: string) => chats[id] ?? [];

/** Adds messages to a chat (those already there by id are skipped), oldest first, at most 300 kept. */
export function add(id: string, list: Msg[]) {
  const have = chats[id] ?? [];
  const ids = new Set(have.map((m) => m.id));
  const fresh = list.filter((m) => !ids.has(m.id));
  if (!fresh.length) return;
  chats = { ...chats, [id]: [...have, ...fresh].sort((a, b) => a.at - b.at).slice(-300) };
  changed();
}

export function replace(id: string, msgId: string, m: Partial<Msg>) {
  chats = { ...chats, [id]: (chats[id] ?? []).map((x) => (x.id === msgId ? { ...x, ...m } : x)) };
  changed();
}

export function markRead(id: string) {
  read = { ...read, [id]: Date.now() / 1000 };
  changed();
}

export function clear(id: string) {
  const next = { ...chats };
  delete next[id];
  chats = next;
  changed();
}

export const unreadIn = (id: string) => (chats[id] ?? []).filter((m) => m.who !== "me" && m.at > (read[id] ?? 0)).length;

export const now = () => Date.now() / 1000;
export const mid = () => `m:${Date.now()}:${Math.random().toString(36).slice(2, 7)}`;
