import { describe, expect, it } from "vitest";
import { dailyDue } from "./update";

const at = (d: string) => new Date(d);
const t = (d: string) => new Date(d).getTime();

describe("the daily look for a new DelphEye", () => {
  it("is due once 9:00 has passed since the last look", () => {
    expect(dailyDue(at("2026-12-08T09:01:00"), t("2026-12-07T21:00:00"))).toBe(true);
    expect(dailyDue(at("2026-12-08T09:30:00"), t("2026-12-08T09:01:00"))).toBe(false);
    // Before 9:00 the last slot is yesterday's: a look since then is enough.
    expect(dailyDue(at("2026-12-08T08:00:00"), t("2026-12-07T10:00:00"))).toBe(false);
  });

  it("is due on waking when the PC slept through 9:00", () => {
    // Asleep from 22:00 to 13:00 next day: 9:00 passed while asleep.
    expect(dailyDue(at("2026-12-08T13:00:00"), t("2026-12-07T22:00:00"))).toBe(true);
    // Asleep for days: one look on waking.
    expect(dailyDue(at("2026-12-11T07:00:00"), t("2026-12-07T22:00:00"))).toBe(true);
  });
});
