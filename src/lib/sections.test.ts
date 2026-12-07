import { describe, expect, it } from "vitest";
import { actTool, allActions, match, rank, type Insight } from "./sections";

const ins = (id: string, weight: number, tone: Insight["tone"]): Insight => ({ id, section: "x", weight, tone, title: id, text: "" });

describe("the section contract", () => {
  it("ranks by weight, the worse tone first among equals", () => {
    expect(rank([ins("a", 20, "good"), ins("b", 90, "warn"), ins("c", 20, "bad")]).map((x) => x.id)).toEqual(["b", "c", "a"]);
  });

  it("finds what the person called it", () => {
    const list = [{ n: "Steam" }, { n: "Steam Client WebHelper" }, { n: "Discord" }];
    expect(match(list, "steam", (x) => [x.n])?.n).toBe("Steam");
    expect(match(list, "disc", (x) => [x.n])?.n).toBe("Discord");
    expect(match(list, "telegram", (x) => [x.n])).toBeUndefined();
    expect(match(list, "", (x) => [x.n])).toBeUndefined();
  });

  it("makes the Eye's action tool from every section's actions", () => {
    const tool = actTool();
    const ids = allActions().map((a) => a.id);
    expect(ids).toEqual(expect.arrayContaining(["startup.off", "shield.set", "gamemode.set", "program.uninstall"]));
    expect(tool.parameters.properties.action.enum).toEqual(ids);
    for (const id of ids) expect(tool.description).toContain(id);
  });

  it("every action that changes a setting can be taken back", () => {
    for (const id of ["startup.off", "shield.set", "gamemode.set"]) expect(allActions().find((a) => a.id === id)?.undo).toBeTypeOf("function");
    expect(allActions().find((a) => a.id === "program.uninstall")?.undo).toBeUndefined();
  });
});
