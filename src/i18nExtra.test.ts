import { describe, expect, it } from "vitest";
import i18n from "./i18n";
import { extra } from "./i18nExtra";

// The new views and libraries, as text: every literal key they ask for must exist in both languages.
const sources = import.meta.glob(
  ["./pages/security/DefenseMap.tsx", "./pages/wifi/Phone.tsx", "./pages/Programs.tsx", "./pages/HomeNet.tsx", "./components/TopThree.tsx", "./pages/journal/*.tsx", "./pages/modules/*.tsx", "./lib/sections.ts"],
  { query: "?raw", import: "default", eager: true },
) as Record<string, string>;

const has = (lng: string, key: string) => i18n.exists(key, { lng }) || i18n.exists(key, { lng, count: 1 }) || i18n.exists(key, { lng, count: 5 });

describe("0.8.0 texts", () => {
  it("are merged into both languages", () => {
    expect(i18n.t("security.line.state.holding", { lng: "uk" })).toBe("Тримає удар");
    expect(i18n.t("security.line.state.holding", { lng: "en" })).toBe("Holding a hit");
    // Merged deep: the older texts beside them are still there.
    expect(i18n.t("security.map.stage.data.name", { lng: "uk" })).toBe("Твої файли");
    expect(i18n.t("nav.programs", { lng: "uk" })).toBe("Програми");
    // What's New reads whatsnew.items.<id>: every 0.8.0 item has a title and text in both languages.
    for (const id of ["homeNet", "liveLine", "deepWatch", "programsMap", "topThree", "eyeActs", "effects", "phoneOneQr", "oneScheduler"])
      for (const lng of ["uk", "en"]) for (const f of ["title", "text"]) expect(i18n.exists(`whatsnew.items.${id}.${f}`, { lng }), `${lng} ${id}.${f}`).toBe(true);
    // The older items are still there beside them.
    expect(i18n.exists("whatsnew.items.defenseLine.title", { lng: "uk" })).toBe(true);
  });

  it("every key the new views use exists in Ukrainian and English", () => {
    const missing: string[] = [];
    for (const [file, text] of Object.entries(sources)) {
      // The section contract wraps its keys as t("insight…") under "sections.".
      const prefix = file.endsWith("sections.ts") ? "sections." : "";
      for (const m of text.matchAll(/\bt\(\s*"([a-zA-Z][\w.-]+)"/g)) {
        const key = prefix + m[1];
        for (const lng of ["uk", "en"]) if (!has(lng, key)) missing.push(`${file} ${lng}: ${key}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("Ukrainian plurals have every form", () => {
    const walk = (o: Record<string, unknown>, path: string, out: string[]) => {
      for (const [k, v] of Object.entries(o)) {
        if (v && typeof v === "object") walk(v as Record<string, unknown>, `${path}${k}.`, out);
        else if (k.endsWith("_one")) {
          const base = k.slice(0, -4);
          for (const f of ["_few", "_many", "_other"]) if (!(base + f in o)) out.push(`${path}${base}${f}`);
        }
      }
      return out;
    };
    expect(walk(extra.uk as Record<string, unknown>, "", [])).toEqual([]);
  });
});
