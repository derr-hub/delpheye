/**
 * What the computer's QR code says: the app's own link "delpheye://pair?h=192.168.50.181,10.0.0.2&p=47811&c=123456",
 * or the one QR that also downloads this app, "http://192.168.50.181:47811/get?c=123456".
 */
export function parseLink(text: string): { hosts: string[]; port: number; code: string } | null {
  const t = text.trim();
  const m = t.match(/^delpheye:\/\/pair\?(.*)$/);
  if (m) {
    const q = new URLSearchParams(m[1]);
    const hosts = (q.get("h") ?? "").split(",").filter(Boolean);
    const port = Number(q.get("p") ?? 47811);
    const code = q.get("c") ?? "";
    return hosts.length && code ? { hosts, port, code } : null;
  }
  const w = t.match(/^http:\/\/(\d{1,3}(?:\.\d{1,3}){3})(?::(\d{1,5}))?\/(?:get)?\?(.*)$/i);
  if (!w) return null;
  const code = new URLSearchParams(w[3]).get("c") ?? "";
  return /^\d{6}$/.test(code) ? { hosts: [w[1]], port: Number(w[2] ?? 80), code } : null;
}
