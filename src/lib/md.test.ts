import { describe, expect, it } from "vitest";
import { parse } from "./md";

describe("Markdown for the Eye", () => {
  it("splits an answer into blocks", () => {
    const b = parse("## Мережа\n**Усе гаразд.**\n\n- ПК\n  - диск 40%\n- телефон\n\n| Пристрій | Стан |\n|---|:-:|\n| ПК | працює |\n\n> Увага\n\n---\n\n```chart\n{\"labels\":[\"a\"],\"values\":[1]}\n```\n1. крок");
    expect(b.map((x) => x.k)).toEqual(["h", "p", "list", "table", "quote", "hr", "code", "list"]);
    const list = b[2] as { k: "list"; items: { children: unknown[] }[] };
    expect(list.items).toHaveLength(2);
    expect(list.items[0].children).toHaveLength(1);
    const table = b[3] as { k: "table"; head: string[]; align: string[]; rows: string[][] };
    expect(table.head).toEqual(["Пристрій", "Стан"]);
    expect(table.align).toEqual(["left", "center"]);
    expect(table.rows).toEqual([["ПК", "працює"]]);
    expect((b[7] as { ordered: boolean }).ordered).toBe(true);
  });

  it("keeps a plain sentence a paragraph", () => {
    expect(parse("Усе гаразд, 3 пристрої вдома.")).toEqual([{ k: "p", text: "Усе гаразд, 3 пристрої вдома." }]);
  });
});
