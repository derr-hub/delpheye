import { describe, expect, it } from "vitest";
import { barriers, hitOf, judge, line, strengthen, worst, type GuardAction, type LiveData } from "./defense";
import type { ScanReport } from "./security";

const NOW = 1_800_000_000;

const live = (over: Partial<LiveData> = {}): LiveData => ({ elevated: false, reflex: true, guard: true, auto: true, starts: "off", net: "table", libraries: false, ransom: 6, ransomLast: 0, usb: true, watchdog: true, ...over });

const report = (over: Partial<ScanReport> = {}): ScanReport => ({
  elevated: false,
  durationMs: 1,
  limited: [],
  findings: [],
  hardening: {
    score: 80,
    tests: [
      { id: "firewall", outcome: "pass", weight: 1, detail: null, fix: null },
      { id: "antivirus", outcome: "pass", weight: 1, detail: null, fix: null },
      { id: "antivirus-updates", outcome: "fail", weight: 1, detail: null, fix: null },
      { id: "uac", outcome: "pass", weight: 1, detail: null, fix: null },
      { id: "rdp", outcome: "fail", weight: 1, detail: null, fix: null },
    ],
  },
  extensions: [],
  backup: { score: 50, tests: [{ id: "file-history", outcome: "fail", weight: 1, detail: null, fix: null }] },
  exposure: { open: [], publicNetworks: [], privateNetworks: [] },
  ...over,
});

const act = (id: number, action: string, at = NOW - 60, details: Partial<GuardAction["details"]> = {}): GuardAction => ({ id, at, undone: false, details: { action, ...details } });
const stage = (v: ReturnType<typeof line>, id: string) => v.find((s) => s.id === id)!;

describe("the live line", () => {
  it("works where live defenders run, stands where only Windows' settings hold", () => {
    const v = line(report(), live(), [], {}, NOW);
    expect(stage(v, "network").live).toBe("works");
    expect(stage(v, "execution").live).toBe("works");
    expect(stage(v, "data").live).toBe("works");
    expect(stage(v, "signin").live).toBe("standing");
    // No sign that updates or Defender were switched off counts as holding.
    expect(stage(v, "core").live).toBe("standing");
    expect(worst(v)).toBeNull();
  });

  it("old antivirus signatures are advice, not a defender down", () => {
    const v = line(report(), live(), [], {}, NOW);
    expect(stage(v, "execution").defenders.find((d) => d.id === "antivirus")?.on).toBe(true);
    expect(strengthen(v).map((b) => b.id)).toContain("antivirus");
  });

  it("holds a hit for ten minutes, then calms down", () => {
    expect(stage(line(report(), live(), [act(1, "pause")], {}, NOW), "execution").live).toBe("holding");
    expect(stage(line(report(), live(), [act(1, "pause", NOW - 700)], {}, NOW), "execution").live).toBe("works");
    // Taken back: not a hit any more.
    expect(stage(line(report(), live(), [{ ...act(1, "pause"), undone: true }], {}, NOW), "execution").live).toBe("works");
  });

  it("ransomware that could not be paused is a breach; paused, it is held", () => {
    const loose = line(report(), live(), [act(2, "ransom", NOW - 60, { paused: false, name: "evil.exe", files: 40 })], {}, NOW);
    expect(stage(loose, "data").live).toBe("breached");
    expect(worst(loose)?.id).toBe("data");
    const held = line(report(), live(), [act(2, "ransom", NOW - 60, { paused: true })], {}, NOW);
    expect(stage(held, "data").live).toBe("holding");
  });

  it("a defender switched off makes its stage down, and it is not repeated as advice", () => {
    const v = line(report(), live(), [], { shield_ransom: "0" }, NOW);
    expect(stage(v, "data").live).toBe("down");
    expect(stage(v, "data").downs.map((d) => d.id)).toEqual(["ransom"]);
    const fw = line(report({ hardening: { score: 1, tests: [{ id: "firewall", outcome: "fail", weight: 1, detail: null, fix: null }] } }), live(), [], {}, NOW);
    expect(stage(fw, "network").live).toBe("down");
    expect(strengthen(fw).map((b) => b.id)).not.toContain("firewall");
  });

  it("new things are noticed, not alarms", () => {
    const v = line(report(), live(), [act(3, "usb", NOW - 30, { level: "warn", name: "Keyboard" })], {}, NOW);
    expect(stage(v, "execution").live).toBe("noticed");
    expect(stage(v, "execution").cause?.usb).toBe(true);
  });

  it("an open port is a gap, never a breach", () => {
    const r = report({ exposure: { open: [{ port: 3389, ports: [3389], name: "x", exe: null, service: null, risk: "high", windows: true }], publicNetworks: [], privateNetworks: [] } });
    expect(barriers(r).network.find((b) => b.id === "ports")?.mark).toBe("weak");
    expect(stage(line(r, live(), [], {}, NOW), "network").live).toBe("works");
  });

  it("a planted autostart entry found by the check is a breach", () => {
    const r = report({ findings: [{ id: "f", area: "persistence" as never, kind: "run-command", reason: null, severity: "high", title: "", detail: "", location: "", file: null, pid: null, key: null }] });
    expect(stage(line(r, live(), [], {}, NOW), "execution").live).toBe("breached");
  });

  it("knows where each record of the guard belongs", () => {
    expect(hitOf(act(1, "proxy"))?.stage).toBe("network");
    expect(hitOf(act(1, "dll"))?.kind).toBe("notice");
    expect(hitOf(act(1, "undo"))).toBeNull();
  });

  it("judges the worst first", () => {
    const j = judge("data", [], [{ id: "ransom", on: false, key: true }], [{ id: 1, at: NOW, stage: "data", kind: "hit", action: "ransom", name: "", undone: false }], NOW);
    expect(j.live).toBe("holding");
  });
});
