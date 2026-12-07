import { useEffect, useState } from "react";
import { Format, scan as scanQr, checkPermissions, requestPermissions } from "@tauri-apps/plugin-barcode-scanner";
import { addNode, mainPc, useHub } from "./hub";
import { parseLink } from "./link";
import { AGENT_PORT, findAll, PC_PORT, pairNode, why, type Found } from "./nodes";

/**
 * Adding a PC or a server: everything with DelphEye (or its agent) on this Wi-Fi is found by itself; pick
 * one and type the code from its screen (a PC: Wi-Fi → Phone; a server: `delpheye-agent code`), or scan
 * the PC's QR code. The phone that opened a PC's QR page joins that PC without the code.
 */
export function AddNode({ done }: { done?: () => void }) {
  const s = useHub();
  const [found, setFound] = useState<Found[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [chosen, setChosen] = useState<Found | null>(null);
  const [code, setCode] = useState("");
  const [manual, setManual] = useState({ host: "", server: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pc = mainPc(s);

  const fresh = (found ?? []).filter((f) => !s.nodes.some((n) => n.name === f.name && n.port === f.port));

  const look = async () => {
    setSearching(true);
    setError(null);
    try {
      const all = await findAll();
      setFound(all);
      // A PC whose QR page this phone opened lets it in without the code.
      for (const f of all.filter((x) => x.kind === "pc" && !s.nodes.some((n) => n.name === x.name && n.port === x.port))) {
        try {
          addNode(await pairNode([f.host], f.port, ""));
          done?.();
          return;
        } catch {
          /* needs the code */
        }
      }
      const left = all.filter((x) => !s.nodes.some((n) => n.name === x.name && n.port === x.port));
      if (left.length === 1) setChosen(left[0]);
    } catch (e) {
      setFound([]);
      setError(why(e));
    } finally {
      setSearching(false);
    }
  };

  useEffect(() => {
    void look();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const join = async (hosts: string[], port: number, c: string) => {
    setBusy(true);
    setError(null);
    try {
      addNode(await pairNode(hosts, port, c));
      setCode("");
      done?.();
    } catch (e) {
      setError(why(e));
    } finally {
      setBusy(false);
    }
  };

  const scanCode = async () => {
    setError(null);
    try {
      let p = await checkPermissions();
      if (p !== "granted") p = await requestPermissions();
      if (p !== "granted") throw new Error("camera");
      const r = await scanQr({ formats: [Format.QRCode], windowed: false });
      const parsed = parseLink(r.content);
      if (!parsed) throw new Error("not-delpheye");
      await join(parsed.hosts, parsed.port, parsed.code);
    } catch (e) {
      const m = String(e);
      setError(m.includes("camera") ? "Потрібен дозвіл на камеру, щоб прочитати QR-код. Або введи код вручну." : m.includes("not-delpheye") ? "Це не QR-код DelphEye." : why(e));
    }
  };

  return (
    <section className="card" data-testid="add-node">
      <h2>Додати пристрій</h2>
      {searching ? (
        <p className="muted">Шукаю ПК з DelphEye і сервери з агентом у твоїй мережі…</p>
      ) : fresh.length ? (
        <div className="choices">
          {fresh.map((f) => (
            <button key={`${f.host}:${f.port}`} className={chosen?.host === f.host && chosen.port === f.port ? "on" : ""} onClick={() => setChosen(f)}>
              {f.kind === "linux" ? "🖥️" : "💻"} {f.name}
            </button>
          ))}
        </div>
      ) : (
        <p className="muted">{found ? "Нових пристроїв із DelphEye у цій мережі не знайдено." : ""}</p>
      )}
      {chosen && (
        <>
          <p className="muted small">
            {chosen.kind === "pc" ? "Код — на екрані ПК: DelphEye → Wi-Fi → Розширений → «Телефон» → «Під'єднати телефон»." : "Код сервера: виконай на ньому  sudo delpheye-agent code"}
          </p>
          <input placeholder="Код (6 цифр)" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} inputMode="numeric" />
          <button className="primary" onClick={() => join([chosen.host], chosen.port, code)} disabled={code.length !== 6 || busy}>
            Під'єднати {chosen.name}
          </button>
        </>
      )}
      <button onClick={scanCode} disabled={busy}>
        Сканувати QR-код ПК
      </button>
      <button className="ghost" onClick={look} disabled={searching || busy}>
        Шукати ще раз
      </button>
      {error && <p className="error">{error}</p>}

      <details>
        <summary>Сервер на Linux</summary>
        <p className="muted small">
          Агент DelphEye — маленька програма для домашнього сервера, NAS чи Raspberry Pi: телефон бачить його стан, а він сповіщає про спроби злому по SSH, повний диск, впалі служби, нові порти й стежить за мережею, коли ПК вимкнені. Встанови його однією командою на сервері:
        </p>
        <pre className="cmd">{pc ? `curl -fsSL http://${pc.host}:${PC_PORT}/agent/install.sh | sudo sh` : "Спершу під'єднай ПК з DelphEye — він роздає агента в мережі."}</pre>
        <p className="muted small">Команда покаже код; потім «Шукати ще раз».</p>
      </details>
      <details>
        <summary>Ввести адресу вручну</summary>
        <input placeholder="Адреса, напр. 192.168.50.181" value={manual.host} onChange={(e) => setManual({ ...manual, host: e.target.value.trim() })} inputMode="decimal" />
        <label className="check">
          <input type="checkbox" checked={manual.server} onChange={(e) => setManual({ ...manual, server: e.target.checked })} /> Це сервер з агентом
        </label>
        <input placeholder="Код (6 цифр)" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} inputMode="numeric" />
        <button onClick={() => join([manual.host], manual.server ? AGENT_PORT : PC_PORT, code)} disabled={!manual.host || code.length !== 6 || busy}>
          Під'єднати
        </button>
      </details>
    </section>
  );
}
