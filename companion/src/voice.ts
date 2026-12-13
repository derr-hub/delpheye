import { invoke } from "@tauri-apps/api/core";
import { lang } from "./lang";
import { call, type Node } from "./nodes";

/**
 * The Eye's voice (2.0). "android": the phone's own voice (Google's neural voices where installed), free and
 * offline — the default. "natural": a near-human voice made by the home's PC with the GPT key given to its
 * Eye — each person turns it on for themselves (it spends a little of that key's money).
 */
export type Voice = "android" | "natural";
const KEY = "companion.voice";
export const voice = (): Voice => (localStorage.getItem(KEY) as Voice | null) ?? "android";
export const setVoice = (v: Voice) => localStorage.setItem(KEY, v);

/** Markdown as it is said: no marks, no tables' pipes, no code blocks, lists as pauses. */
export function spoken(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, "")
    .split("\n")
    .filter((l) => !/^\s*\|?\s*:?-{2,}/.test(l))
    .map((l) => l.replace(/^\s*#{1,6}\s*/, "").replace(/^\s*>\s?/, "").replace(/^\s*[-*•]\s+/, "").replace(/^\s*\d+\.\s+/, "").replace(/\|/g, ", ").replace(/[*_~`]/g, ""))
    .filter((l) => l.trim())
    .join(". ")
    .replace(/\.\s*\./g, ".")
    .slice(0, 2500);
}

let playing: HTMLAudioElement | null = null;

/** Says it aloud and returns when it has been said. The natural voice falls back to the phone's own. */
export async function sayAloud(md: string, pc: Node | null) {
  const text = spoken(md);
  if (!text) return;
  if (voice() === "natural" && pc) {
    try {
      const r = await call<{ mp3: string }>(pc, "/speak", { text, en: lang() !== "uk" }, 60_000);
      playing = new Audio(`data:audio/mpeg;base64,${r.mp3}`);
      await new Promise<void>((done) => {
        playing!.onended = () => done();
        playing!.onerror = () => done();
        void playing!.play().catch(() => done());
      });
      playing = null;
      return;
    } catch {
      /* the phone's own voice says it instead */
    }
  }
  await invoke("speak", { text, lang: lang() === "uk" ? "uk-UA" : "en-US" }).catch(() => {});
}

export function hush() {
  playing?.pause();
  playing = null;
  void invoke("stop_speaking").catch(() => {});
}
