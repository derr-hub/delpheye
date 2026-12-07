import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { FolderOpen, Gamepad2, Loader2, RefreshCw, Trash2, Download } from "lucide-react";
import { Button, Card } from "../../components/ui";
import { useFmt } from "../../lib/format";
import { loadSpace, showFolder, trashDownloads, uninstallSteam, useSpace } from "../../lib/space";

const days = (u: number) => Math.max(0, Math.round((Date.now() / 1000 - u) / 86_400));

/**
 * "What could go": games not played for a month or more, and old files in Downloads. Only advice: a game is
 * removed by its own launcher, files go to the Recycle Bin after the person picks them.
 */
export function SpaceAdvice() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const { advice, loading } = useSpace();
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [confirm, setConfirm] = useState(false);
  const [done, setDone] = useState<number | null>(null);
  useEffect(() => {
    if (!advice && !loading) loadSpace().catch(() => {});
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const pickedBytes = useMemo(() => advice?.oldDownloads.filter((f) => picked.has(f.path)).reduce((s, f) => s + f.bytes, 0) ?? 0, [advice, picked]);
  if (!advice) {
    return (
      <Card className="flex items-center gap-3 text-[0.8125rem] text-muted">
        <Loader2 size={16} className="animate-spin" />
        {t("disk.space.loading")}
      </Card>
    );
  }
  const idleBytes = advice.idleGames.reduce((s, g) => s + g.bytes, 0);
  const played = (u: number | null) =>
    u ? t("disk.space.played", { count: days(u) }) : advice.recordingSince ? t("disk.space.notSince", { count: days(advice.recordingSince) }) : t("disk.space.noRecord");

  return (
    <div className="grid gap-4" data-testid="space-advice">
      <Card className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <h3 className="text-[0.9375rem] font-semibold">{t("disk.space.title")}</h3>
          <p className="text-[0.75rem] leading-relaxed text-muted">{t("disk.space.lead", { games: advice.gamesCount, size: fmt.bytes(advice.gamesBytes) })}</p>
        </div>
        <Button className="h-8 px-3 text-[0.75rem]" icon={loading ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />} onClick={() => loadSpace()} disabled={loading}>
          {t("disk.space.refresh")}
        </Button>
      </Card>

      <Card className="grid gap-2">
        <div className="flex items-center gap-2">
          <Gamepad2 size={16} className="text-accent" />
          <h4 className="flex-1 text-[0.875rem] font-semibold">{t("disk.space.games")}</h4>
          {advice.idleGames.length > 0 && <span className="num text-[0.8125rem] font-semibold">{fmt.bytes(idleBytes)}</span>}
        </div>
        {!advice.idleGames.length ? (
          <p className="text-[0.75rem] text-muted">{t("disk.space.noGames")}</p>
        ) : (
          <ul className="grid">
            {advice.idleGames.map((g) => (
              <li key={g.path} className="flex flex-wrap items-center gap-3 border-b border-line/60 py-2 last:border-b-0" data-testid="space-game">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[0.8125rem] font-medium">{g.name}</div>
                  <div className="text-[0.6875rem] text-muted">
                    {t(`disk.space.source.${g.source}`)} · {played(g.lastPlayed)}
                  </div>
                </div>
                <span className="num shrink-0 text-[0.8125rem] font-semibold">{fmt.bytes(g.bytes)}</span>
                <button onClick={() => showFolder(g.path)} className="rounded-lg p-1.5 text-muted hover:bg-raised" title={t("disk.space.open")}>
                  <FolderOpen size={14} />
                </button>
                {g.uninstall ? (
                  <Button className="h-7 px-2.5 text-[0.6875rem]" onClick={() => uninstallSteam(g.uninstall!)}>
                    {t("disk.space.uninstallSteam")}
                  </Button>
                ) : (
                  <span className="text-[0.6875rem] text-muted">{t(`disk.space.removeIn.${g.source}`)}</span>
                )}
              </li>
            ))}
          </ul>
        )}
        <p className="text-[0.6875rem] text-muted">{t("disk.space.gamesNote")}</p>
      </Card>

      <Card className="grid gap-2">
        <div className="flex items-center gap-2">
          <Download size={16} className="text-accent" />
          <h4 className="flex-1 text-[0.875rem] font-semibold">{t("disk.space.downloads")}</h4>
          {advice.oldDownloads.length > 0 && <span className="num text-[0.8125rem] font-semibold">{fmt.bytes(advice.oldDownloadsBytes)}</span>}
        </div>
        {!advice.oldDownloads.length ? (
          <p className="text-[0.75rem] text-muted">{t("disk.space.noDownloads")}</p>
        ) : (
          <>
            <ul className="grid max-h-72 overflow-y-auto">
              {advice.oldDownloads.map((f) => (
                <li key={f.path} className="flex items-center gap-3 border-b border-line/60 py-1.5 last:border-b-0">
                  <input
                    type="checkbox"
                    className="accent-[var(--color-accent)]"
                    checked={picked.has(f.path)}
                    onChange={() => setPicked((p) => (p.has(f.path) ? new Set([...p].filter((x) => x !== f.path)) : new Set([...p, f.path])))}
                    aria-label={f.path}
                  />
                  <span className="min-w-0 flex-1 truncate text-[0.75rem]" title={f.path}>
                    {f.path.split("\\").pop()}
                  </span>
                  <span className="shrink-0 text-[0.6875rem] text-muted">{t("disk.space.age", { count: days(f.modified) })}</span>
                  <span className="num w-20 shrink-0 text-right text-[0.75rem]">{fmt.bytes(f.bytes)}</span>
                </li>
              ))}
            </ul>
            <div className="flex flex-wrap items-center gap-2">
              <button onClick={() => setPicked(new Set(advice.oldDownloads.map((f) => f.path)))} className="text-[0.75rem] text-accent hover:underline">
                {t("disk.space.pickAll")}
              </button>
              <span className="flex-1" />
              {confirm ? (
                <>
                  <span className="text-[0.75rem]">{t("disk.space.sure", { count: picked.size, size: fmt.bytes(pickedBytes) })}</span>
                  <Button className="h-8 px-3 text-[0.75rem]" onClick={() => setConfirm(false)}>
                    {t("disk.space.cancel")}
                  </Button>
                  <Button
                    variant="primary"
                    className="h-8 px-3 text-[0.75rem]"
                    icon={<Trash2 size={14} />}
                    onClick={() =>
                      trashDownloads([...picked]).then((n) => {
                        setDone(n);
                        setPicked(new Set());
                        setConfirm(false);
                      })
                    }
                  >
                    {t("disk.space.toBin")}
                  </Button>
                </>
              ) : (
                <Button variant="primary" className="h-8 px-3 text-[0.75rem]" icon={<Trash2 size={14} />} disabled={!picked.size} onClick={() => setConfirm(true)}>
                  {t("disk.space.toBinCount", { count: picked.size, size: fmt.bytes(pickedBytes) })}
                </Button>
              )}
            </div>
          </>
        )}
        {done !== null && <p className="text-[0.75rem] text-safe">{t("disk.space.done", { count: done })}</p>}
      </Card>
      <p className="text-[0.6875rem] text-muted">{t("disk.space.more")}</p>
    </div>
  );
}
