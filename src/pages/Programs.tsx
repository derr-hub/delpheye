import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { AlertTriangle, FolderOpen, Gamepad2, Globe, Play, Rocket, Search, Trash2 } from "lucide-react";
import { Button, Modal } from "../components/ui";
import { go } from "../lib/app";
import { useFmt } from "../lib/format";
import { pick, unused, type Filter, type Program, type Sort } from "../lib/pcmap";

const DAY = 86_400;

/**
 * The map of the PC: every program once, whatever part of DelphEye knows it — Apps & features, a game
 * launcher, autostart, the time machine's use and crash records, the network. One card per program says all of
 * it together: how big, how used, what starts with Windows, what goes online, what crashes.
 */

export function Programs() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const [list, setList] = useState<Program[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [sort, setSort] = useState<Sort>("size");
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Program | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const now = Date.now() / 1000;

  const load = (fresh = false) =>
    invoke<Program[]>("pcmap_programs", { fresh })
      .then((l) => {
        setList(l);
        setError(null);
      })
      .catch((e) => setError(String(e)));
  useEffect(() => {
    load();
  }, []);

  const shown = useMemo(() => (list ? pick(list, filter, query, sort, now) : []), [list, filter, query, sort]);
  const program = list?.find((p) => p.key === chosen) ?? shown[0] ?? null;
  const counts = useMemo(() => {
    const c: Record<Filter, number> = { all: 0, running: 0, autostart: 0, unused: 0, online: 0, games: 0, crashes: 0 };
    for (const f of Object.keys(c) as Filter[]) c[f] = list ? pick(list, f, "", "size", now).length : 0;
    return c;
  }, [list]);
  const total = list?.reduce((a, p) => a + (p.bytes ?? 0), 0) ?? 0;
  const idle = list?.filter((p) => unused(p, now)) ?? [];
  const idleBytes = idle.reduce((a, p) => a + (p.bytes ?? 0), 0);

  const ago = (at: number | null, running: boolean) => {
    if (running) return t("programs.now");
    if (at === null) return t("programs.never");
    const days = Math.floor((now - at) / DAY);
    return days < 1 ? t("programs.today") : t("programs.daysAgo", { count: days });
  };

  const uninstall = (p: Program) => {
    setRemoving(null);
    invoke("pcmap_uninstall", { key: p.key })
      .then(() => setNote(t("programs.uninstallStarted", { name: p.name })))
      .catch((e) => setNote(t("programs.uninstallFailed", { error: String(e) })));
  };

  if (error) return <p className="text-[0.8125rem] text-risk">{t("programs.error", { error })}</p>;
  if (!list) return <p className="text-[0.8125rem] text-muted" data-testid="programs-loading">{t("programs.loading")}</p>;

  return (
    <div className="grid gap-4" data-testid="programs-page">
      <p className="max-w-[80ch] text-[0.8125rem] leading-relaxed text-muted">{t("programs.lead")}</p>
      <div className="grid gap-3 sm:grid-cols-3">
        {[
          [t("programs.stat.count"), fmt.int(list.length)],
          [t("programs.stat.size"), fmt.bytes(total)],
          [t("programs.stat.unused"), idle.length ? t("programs.stat.unusedValue", { count: idle.length, size: fmt.bytes(idleBytes) }) : "0"],
        ].map(([l, v]) => (
          <div key={l} className="rounded-card border border-line bg-surface px-4 py-3">
            <div className="text-[0.6875rem] text-muted">{l}</div>
            <div className="num mt-0.5 font-display text-[1.25rem] font-semibold">{v}</div>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <label className="flex h-9 min-w-[14rem] flex-1 items-center gap-2 rounded-lg border border-line bg-surface px-3 text-[0.8125rem]">
          <Search size={14} className="text-muted" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("programs.search")} className="min-w-0 flex-1 bg-transparent outline-none" data-testid="programs-search" />
        </label>
        <select value={sort} onChange={(e) => setSort(e.target.value as Sort)} className="h-9 rounded-lg border border-line bg-surface px-2 text-[0.8125rem]" aria-label={t("programs.sortLabel")}>
          {(["size", "recent", "use"] as Sort[]).map((s) => (
            <option key={s} value={s}>
              {t(`programs.sort.${s}`)}
            </option>
          ))}
        </select>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {(Object.keys(counts) as Filter[]).map((f) => (
          <button
            key={f}
            aria-pressed={filter === f}
            onClick={() => setFilter(f)}
            className={`rounded-full border px-3 py-1 text-[0.75rem] ${filter === f ? "border-accent/50 bg-accent/12 text-accent" : "border-line text-muted hover:text-fg"}`}
            data-testid={`programs-filter-${f}`}
          >
            {t(`programs.filter.${f}`)} <span className="num opacity-70">{counts[f]}</span>
          </button>
        ))}
      </div>
      {note && <p className="text-[0.75rem] text-muted">{note}</p>}

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <ul className="overflow-hidden rounded-card border border-line bg-surface" data-testid="programs-list">
          {shown.length === 0 && <li className="px-4 py-6 text-center text-[0.8125rem] text-muted">{t("programs.none")}</li>}
          {shown.map((p) => (
            <li key={p.key} className="border-b border-line/50 last:border-0">
              <button onClick={() => setChosen(p.key)} className={`flex w-full items-center gap-3 px-4 py-2.5 text-left ${program?.key === p.key ? "bg-raised/70" : "hover:bg-raised/40"}`} data-program={p.key}>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5 text-[0.8125rem] font-medium">
                    <span className="truncate">{p.name}</span>
                    {p.running && <Play size={11} className="shrink-0 text-safe" aria-label={t("programs.chip.running")} />}
                    {p.autostart.length > 0 && <Rocket size={11} className="shrink-0 text-accent" aria-label={t("programs.chip.autostart")} />}
                    {p.online && <Globe size={11} className="shrink-0 text-muted" aria-label={t("programs.chip.online")} />}
                    {p.game && <Gamepad2 size={11} className="shrink-0 text-muted" aria-label={t("programs.chip.game")} />}
                    {p.crashes > 0 && <AlertTriangle size={11} className="shrink-0 text-warn" aria-label={t("programs.chip.crashes")} />}
                  </span>
                  <span className="block truncate text-[0.6875rem] text-muted">{p.publisher ?? t(`programs.source.${p.source}`)}</span>
                </span>
                <span className="num w-20 shrink-0 text-right text-[0.75rem] text-muted">{ago(p.lastUsed, p.running)}</span>
                <span className="num w-20 shrink-0 text-right text-[0.75rem]">{p.bytes ? fmt.bytes(p.bytes) : "—"}</span>
              </button>
            </li>
          ))}
        </ul>

        {program && (
          <aside className="sticky top-16 rounded-card border border-line bg-surface p-5 text-[0.8125rem]" data-testid="program-card">
            <h2 className="font-display text-[1.0625rem] font-semibold leading-tight">{program.name}</h2>
            <p className="mt-0.5 text-[0.75rem] text-muted">{[program.publisher, program.version].filter(Boolean).join(" · ") || t(`programs.source.${program.source}`)}</p>
            <dl className="mt-4 grid grid-cols-[7.5rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-[0.75rem]">
              <dt className="text-muted">{t("programs.f.size")}</dt>
              <dd className="num">{program.bytes ? fmt.bytes(program.bytes) : "—"}</dd>
              <dt className="text-muted">{t("programs.f.installed")}</dt>
              <dd className="num">{program.installed ? fmt.date(program.installed) : "—"}</dd>
              <dt className="text-muted">{t("programs.f.lastUsed")}</dt>
              <dd>{ago(program.lastUsed, program.running)}</dd>
              <dt className="text-muted">{t("programs.f.use")}</dt>
              <dd className="num">{t("programs.f.useValue", { hours: Math.round(program.useMinutes / 6) / 10, runs: program.runs })}</dd>
              {program.running && (
                <>
                  <dt className="text-muted">{t("programs.f.memory")}</dt>
                  <dd className="num">{fmt.bytes(program.memory)}</dd>
                </>
              )}
              <dt className="text-muted">{t("programs.f.crashes")}</dt>
              <dd className={program.crashes ? "text-warn" : ""}>{program.crashes ? t("programs.f.crashesValue", { count: program.crashes }) : t("programs.f.noCrashes")}</dd>
              <dt className="text-muted">{t("programs.f.autostart")}</dt>
              <dd>{program.autostart.length ? program.autostart.join(", ") : t("programs.f.no")}</dd>
              <dt className="text-muted">{t("programs.f.online")}</dt>
              <dd>{program.online ? t("programs.f.yes") : t("programs.f.notSeen")}</dd>
              {program.exes.length > 0 && (
                <>
                  <dt className="text-muted">{t("programs.f.files")}</dt>
                  <dd className="break-all">{program.exes.slice(0, 4).join(", ")}</dd>
                </>
              )}
              {program.folder && (
                <>
                  <dt className="text-muted">{t("programs.f.folder")}</dt>
                  <dd className="break-all text-muted">{program.folder}</dd>
                </>
              )}
            </dl>
            {unused(program, now) && <p className="mt-3 rounded-lg bg-accent/10 px-3 py-2 text-[0.75rem] text-accent">{t("programs.unusedHint")}</p>}
            <div className="mt-4 flex flex-wrap gap-2">
              {program.folder && (
                <Button icon={<FolderOpen size={14} />} onClick={() => revealItemInDir(program.folder!).catch(() => {})}>
                  {t("programs.a.folder")}
                </Button>
              )}
              {program.autostart.length > 0 && (
                <Button icon={<Rocket size={14} />} onClick={() => go("startup")}>
                  {t("programs.a.autostart")}
                </Button>
              )}
              {program.canUninstall && (
                <Button variant="danger" icon={<Trash2 size={14} />} onClick={() => setRemoving(program)} data-testid="program-uninstall">
                  {t("programs.a.uninstall")}
                </Button>
              )}
            </div>
          </aside>
        )}
      </div>

      <Modal open={!!removing} onClose={() => setRemoving(null)}>
        {removing && (
          <>
            <h2 className="font-display text-[1.0625rem] font-semibold">{t("programs.confirm.title", { name: removing.name })}</h2>
            <p className="mt-2 text-[0.8125rem] leading-relaxed text-muted">{t("programs.confirm.text")}</p>
            <div className="mt-5 flex justify-end gap-2">
              <Button onClick={() => setRemoving(null)}>{t("programs.confirm.cancel")}</Button>
              <Button variant="danger" onClick={() => uninstall(removing)} data-testid="program-uninstall-confirm">
                {t("programs.confirm.go")}
              </Button>
            </div>
          </>
        )}
      </Modal>
    </div>
  );
}
