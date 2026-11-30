import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { open as pickFile, save as pickSave } from "@tauri-apps/plugin-dialog";
import { invoke } from "@tauri-apps/api/core";
import { FileDown, Languages, Palette, Plus, Trash2 } from "lucide-react";
import { Button, Switch } from "../components/ui";
import { ModulesPanel } from "./security/Modules";
import { installModule, languageTemplate, loadModules, removeModule, setModule, themeTemplate, useModules, type ModuleItem } from "../lib/modules";
import { setTheme, useTheme } from "../lib/theme";

const ERRORS = ["big", "json", "format", "fields", "kind", "lang", "strings", "base", "tokens", "path"];

/** An add-on module: a language or a theme. */
function AddonRow({ m }: { m: ModuleItem }) {
  const { t, i18n } = useTranslation();
  const pref = useTheme((s) => s.pref);
  const Icon = m.kind === "language" ? Languages : Palette;
  const active = m.kind === "language" ? i18n.language === m.lang : pref === `module:${m.id}`;
  return (
    <li className="flex flex-wrap items-center gap-3 border-b border-line/60 px-4 py-3 last:border-b-0" data-testid={`addon-${m.id}`}>
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent">
        <Icon size={16} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-[0.8125rem] font-medium">
          {m.name} <span className="text-[0.6875rem] font-normal text-muted">{m.version}</span>
        </div>
        <div className="text-[0.6875rem] text-muted">
          {t(`modules.kind.${m.kind}`)}
          {m.kind === "language" ? ` · ${m.short} (${m.lang})` : ` · ${t(`modules.base.${m.base}`)}`}
          {m.author && ` · ${m.author}`}
        </div>
      </div>
      {m.on && !active && (
        <Button className="!h-8 text-[0.75rem]" onClick={() => (m.kind === "language" ? i18n.changeLanguage(m.lang) : setTheme(`module:${m.id}`))} data-testid={`addon-use-${m.id}`}>
          {t(m.kind === "language" ? "modules.useLanguage" : "modules.useTheme")}
        </Button>
      )}
      {active && <span className="text-[0.75rem] text-safe">{t("modules.inUse")}</span>}
      <Switch on={m.on} onChange={() => setModule(m.id, !m.on)} label={m.name} />
      <button
        className="rounded-md p-1.5 text-muted hover:bg-raised hover:text-risk"
        title={t("modules.remove")}
        aria-label={t("modules.remove")}
        onClick={() => {
          if (active && m.kind === "theme") setTheme("system");
          if (active && m.kind === "language") i18n.changeLanguage("en");
          removeModule(m.id);
        }}
        data-testid={`addon-remove-${m.id}`}
      >
        <Trash2 size={15} />
      </button>
    </li>
  );
}

/** Built-in modules: what each may do, and whether it may act at all. */
function Contracts({ items }: { items: ModuleItem[] }) {
  const { t } = useTranslation();
  return (
    <section className="rounded-card border border-line bg-surface p-5" data-testid="modules-contracts">
      <h2 className="text-[0.9375rem] font-semibold">{t("modules.contracts.title")}</h2>
      <p className="mt-1 max-w-[80ch] text-[0.75rem] leading-relaxed text-muted">{t("modules.contracts.lead")}</p>
      <ul className="mt-3 grid gap-2 md:grid-cols-2">
        {items.map((m) => (
          <li key={m.id} className="flex items-start gap-3 rounded-xl border border-line bg-raised/40 px-3.5 py-3" data-testid={`contract-${m.id}`}>
            <div className="min-w-0 flex-1">
              <div className="text-[0.8125rem] font-medium">{t(`modules.name.${m.id}`)}</div>
              <div className="mt-1.5 flex flex-wrap gap-1">
                {m.actions.map((a) => (
                  <span key={a} className="rounded bg-raised px-1.5 py-0.5 text-[0.625rem] text-muted">
                    {t(`modules.action.${a}`, { defaultValue: a })}
                  </span>
                ))}
                {m.rights.map((r) => (
                  <span key={r} className="rounded bg-warn/10 px-1.5 py-0.5 text-[0.625rem] text-warn">
                    {t("modules.admin", { what: t(`modules.action.${r.replace(/^admin:/, "")}`, { defaultValue: r }) })}
                  </span>
                ))}
              </div>
            </div>
            <Switch on={m.on} onChange={() => setModule(m.id, !m.on)} label={t(`modules.name.${m.id}`)} />
          </li>
        ))}
      </ul>
    </section>
  );
}

export function Modules() {
  const { t } = useTranslation();
  const items = useModules((s) => s.items);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    loadModules().catch(() => {});
  }, []);
  const addons = items.filter((m) => !m.builtin);
  const builtin = items.filter((m) => m.builtin);

  const add = async () => {
    const path = await pickFile({ multiple: false, filters: [{ name: t("modules.fileType"), extensions: ["delpheye-module", "json"] }] }).catch(() => null);
    if (typeof path !== "string") return;
    try {
      const m = await installModule(path);
      setNote({ ok: true, text: t("modules.added", { name: m.name }) });
    } catch (e) {
      const code = String(e);
      setNote({ ok: false, text: t(`modules.err.${ERRORS.includes(code) ? code : "other"}`, { message: code }) });
    }
  };

  const template = async (kind: "language" | "theme") => {
    const path = await pickSave({ defaultPath: kind === "language" ? "my-language.delpheye-module" : "my-theme.delpheye-module", filters: [{ name: t("modules.fileType"), extensions: ["delpheye-module"] }] }).catch(() => null);
    if (!path) return;
    const file = path.endsWith(".delpheye-module") ? path : `${path}.delpheye-module`;
    await invoke("module_save", { path: file, content: kind === "language" ? languageTemplate() : themeTemplate() })
      .then(() => setNote({ ok: true, text: t("modules.saved") }))
      .catch((e) => setNote({ ok: false, text: t("modules.err.other", { message: String(e) }) }));
  };

  return (
    <div className="grid gap-4 pb-6" data-testid="modules-page">
      <section className="rounded-card border border-line bg-surface p-5">
        <div className="flex flex-wrap items-start gap-4">
          <div className="min-w-0 flex-1">
            <p className="max-w-[80ch] text-[0.8125rem] leading-relaxed text-muted">{t("modules.lead")}</p>
          </div>
          <Button variant="primary" icon={<Plus size={15} />} onClick={add} data-testid="module-add">
            {t("modules.add")}
          </Button>
        </div>
        {note && <p className={`mt-3 text-[0.75rem] ${note.ok ? "text-safe" : "text-risk"}`} role="status">{note.text}</p>}

        <h3 className="mt-5 text-[0.8125rem] font-medium">{t("modules.addons")}</h3>
        {addons.length ? (
          <ul className="mt-2 overflow-clip rounded-xl border border-line">{addons.map((m) => <AddonRow key={m.id} m={m} />)}</ul>
        ) : (
          <p className="mt-1 text-[0.75rem] text-muted">{t("modules.none")}</p>
        )}
        <div className="mt-4 flex flex-wrap items-center gap-2 text-[0.75rem] text-muted">
          <span>{t("modules.make")}</span>
          <Button variant="quiet" className="!h-8 text-[0.75rem]" icon={<FileDown size={14} />} onClick={() => template("language")}>
            {t("modules.templateLanguage")}
          </Button>
          <Button variant="quiet" className="!h-8 text-[0.75rem]" icon={<FileDown size={14} />} onClick={() => template("theme")}>
            {t("modules.templateTheme")}
          </Button>
        </div>
        <p className="mt-2 text-[0.6875rem] leading-relaxed text-muted">{t("modules.safe")}</p>
      </section>

      <ModulesPanel />
      {builtin.length > 0 && <Contracts items={builtin} />}
    </div>
  );
}
