import { useEffect, useState } from "react";
import { Format, scan as scanQr, checkPermissions, requestPermissions } from "@tauri-apps/plugin-barcode-scanner";
import { addNode, mainPc, useHub } from "./hub";
import { parseLink } from "./link";
import { AGENT_PORT, findAll, PC_PORT, pairNode, why, type Found } from "./nodes";
import { L } from "./lang";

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

  const join = async (hosts: string[], port: number, c: string, key?: string, invite?: string) => {
    setBusy(true);
    setError(null);
    try {
      addNode(await pairNode(hosts, port, c, key, invite));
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
      await join(parsed.hosts, parsed.port, parsed.code, parsed.key, parsed.invite);
    } catch (e) {
      const m = String(e);
      setError(m.includes("camera") ? L("Потрібен дозвіл на камеру, щоб прочитати QR-код. Або введи код вручну.", "The camera permission is needed to read the QR code. Or type the code.") : m.includes("not-delpheye") ? L("Це не QR-код DelphEye.", "This is not a DelphEye QR code.") : why(e));
    }
  };

  return (
    <section className="card" data-testid="add-node">
      <h2>{L("Додати пристрій", "Add a device")}</h2>
      {searching ? (
        <p className="muted">{L("Шукаю ПК з DelphEye і сервери з агентом у твоїй мережі…", "Looking for PCs with DelphEye and servers with the agent on your network…")}</p>
      ) : fresh.length ? (
        <div className="choices">
          {fresh.map((f) => (
            <button key={`${f.host}:${f.port}`} className={chosen?.host === f.host && chosen.port === f.port ? "on" : ""} onClick={() => setChosen(f)}>
              {f.kind === "linux" ? "🖥️" : "💻"} {f.name}
            </button>
          ))}
        </div>
      ) : (
        <p className="muted">{found ? L("Нових пристроїв із DelphEye у цій мережі не знайдено.", "No new devices with DelphEye found on this network.") : ""}</p>
      )}
      {chosen && (
        <>
          <p className="muted small">
            {chosen.kind === "pc" ? L("Код — на екрані ПК: DelphEye → «Телефон» у лівій панелі.", "The code is on the PC's screen: DelphEye → Home → \u201cPhones\u201d → \u201cConnect a phone\u201d.") : L("Код сервера: виконай на ньому  sudo delpheye-agent code", "The server's code: run on it  sudo delpheye-agent code")}
          </p>
          <input placeholder={L("Код (6 цифр)", "Code (6 digits)")} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} inputMode="numeric" />
          <button className="primary" onClick={() => join([chosen.host], chosen.port, code)} disabled={code.length !== 6 || busy}>
            {L(`Під'єднати ${chosen.name}`, `Connect ${chosen.name}`)}
          </button>
        </>
      )}
      <button onClick={scanCode} disabled={busy}>
        {L("Сканувати QR-код ПК", "Scan the PC's QR code")}
      </button>
      <button className="ghost" onClick={look} disabled={searching || busy}>
        {L("Шукати ще раз", "Look again")}
      </button>
      {error && <p className="error">{error}</p>}

      <details>
        <summary>{L("Сервер на Linux", "A Linux server")}</summary>
        <p className="muted small">
          {L("Агент DelphEye — маленька програма для домашнього сервера, NAS чи Raspberry Pi: телефон бачить його стан, а він сповіщає про спроби злому по SSH, повний диск, впалі служби, нові порти й стежить за мережею, коли ПК вимкнені. Встанови його однією командою на сервері:", "The DelphEye agent is a small program for a home server, NAS or Raspberry Pi: the phone sees its state, and it tells about SSH break-in attempts, a full disk, fallen services and new ports, and watches the network while the PCs are off. Install it with one command on the server:")}
        </p>
        <pre className="cmd">{pc ? `curl -fsSL http://${pc.host}:${PC_PORT}/agent/install.sh | sudo sh` : L("Спершу під'єднай ПК з DelphEye — він роздає агента в мережі.", "First connect a PC with DelphEye — it hands the agent out on the network.")}</pre>
        <p className="muted small">{L("Команда покаже код; потім «Шукати ще раз».", "The command shows a code; then \u201cLook again\u201d.")}</p>
      </details>
      <details>
        <summary>{L("Ввести адресу вручну", "Type the address")}</summary>
        <input placeholder={L("Адреса, напр. 192.168.50.181", "Address, e.g. 192.168.50.181")} value={manual.host} onChange={(e) => setManual({ ...manual, host: e.target.value.trim() })} inputMode="decimal" />
        <label className="check">
          <input type="checkbox" checked={manual.server} onChange={(e) => setManual({ ...manual, server: e.target.checked })} /> {L("Це сервер з агентом", "This is a server with the agent")}
        </label>
        <input placeholder={L("Код (6 цифр)", "Code (6 digits)")} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} inputMode="numeric" />
        <button onClick={() => join([manual.host], manual.server ? AGENT_PORT : PC_PORT, code)} disabled={!manual.host || code.length !== 6 || busy}>
          {L("Під'єднати", "Connect")}
        </button>
      </details>
    </section>
  );
}
