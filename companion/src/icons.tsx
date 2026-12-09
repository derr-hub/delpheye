/**
 * DelphEye's own icons: one stroke, rounded ends, a little "eye" (a dot in a ring) where it fits — the same
 * hand as the PC app's sidebar. 24×24, drawn with currentColor.
 */
const P: Record<string, string> = {
  home: "M4 11.2 12 4.5l8 6.7 M6.2 9.6V19.5h11.6V9.6 M9.4 15.2c1.4-1.7 3.8-1.7 5.2 0-1.4 1.7-3.8 1.7-5.2 0z",
  devices: "M3.5 5.5h12a1.5 1.5 0 0 1 1.5 1.5v7a1.5 1.5 0 0 1-1.5 1.5h-12A1.5 1.5 0 0 1 2 14V7a1.5 1.5 0 0 1 1.5-1.5z M6.5 18.5h6 M19 9.5h1.5a1.5 1.5 0 0 1 1.5 1.5v6.5a1.5 1.5 0 0 1-1.5 1.5H19a1.5 1.5 0 0 1-1.5-1.5V11A1.5 1.5 0 0 1 19 9.5z",
  network: "M12 20.2a1.3 1.3 0 1 0 0-2.6 1.3 1.3 0 0 0 0 2.6z M8.4 15.2a5.2 5.2 0 0 1 7.2 0 M5.4 12.1a9.4 9.4 0 0 1 13.2 0 M2.6 9a13.4 13.4 0 0 1 18.8 0",
  chat: "M20 11.6c0 4-3.6 7.1-8 7.1-1.1 0-2.2-.2-3.1-.6L4.5 19.5l1.2-3.4C4.6 14.9 4 13.3 4 11.6 4 7.6 7.6 4.5 12 4.5s8 3.1 8 7.1z M8.6 11.7h.01 M12 11.7h.01 M15.4 11.7h.01",
  eye: "M2.5 12c2-4 5.6-6.5 9.5-6.5s7.5 2.5 9.5 6.5c-2 4-5.6 6.5-9.5 6.5S4.5 16 2.5 12z M12 15.2a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4z M12 12h.01",
  settings: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z M19.4 13.5a7.6 7.6 0 0 0 0-3l2-1.5-2-3.4-2.4 1a7.5 7.5 0 0 0-2.6-1.5L14 2.5h-4l-.4 2.6A7.5 7.5 0 0 0 7 6.6l-2.4-1-2 3.4 2 1.5a7.6 7.6 0 0 0 0 3l-2 1.5 2 3.4 2.4-1a7.5 7.5 0 0 0 2.6 1.5l.4 2.6h4l.4-2.6a7.5 7.5 0 0 0 2.6-1.5l2.4 1 2-3.4z",
  back: "M15 5l-7 7 7 7",
  send: "M4.5 12 19.5 4.5 16 19.5 11 13.2z M11 13.2 19.5 4.5",
  shield: "M12 3 4.5 6v5.2c0 4.6 3.2 8.4 7.5 9.8 4.3-1.4 7.5-5.2 7.5-9.8V6z M9 12l2.2 2.2L15.2 10",
  compass: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z M15.5 8.5l-2 5-5 2 2-5z",
  plus: "M12 5v14 M5 12h14",
  screenOff: "M3.5 5h17a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1h-17a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z M9 20.5h6 M4 4l16 14",
  restart: "M4.5 12a7.5 7.5 0 1 0 2.2-5.3 M4.5 4.5v3.7h3.7",
  game: "M7 8.5h10a4.5 4.5 0 0 1 0 9c-1.4 0-2.3-.9-3-2h-4c-.7 1.1-1.6 2-3 2a4.5 4.5 0 0 1 0-9z M7.5 11v3 M6 12.5h3 M16 12h.01 M18 13.5h.01",
  sun: "M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M12 2.5v2 M12 19.5v2 M4.6 4.6l1.4 1.4 M18 18l1.4 1.4 M2.5 12h2 M19.5 12h2 M4.6 19.4 6 18 M18 6l1.4-1.4",
  moon: "M19.5 14.5A8 8 0 0 1 9.5 4.5a8 8 0 1 0 10 10z",
  auto: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z M12 3v18 M12 7.5a4.5 4.5 0 0 1 0 9",
  pc: "M3.5 5h17a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1h-17a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z M9 20.5h6 M12 17v3.5",
  phone: "M8 2.5h8a1.5 1.5 0 0 1 1.5 1.5v16A1.5 1.5 0 0 1 16 21.5H8A1.5 1.5 0 0 1 6.5 20V4A1.5 1.5 0 0 1 8 2.5z M11 18.5h2",
  server: "M4.5 4h15a1 1 0 0 1 1 1v4.5a1 1 0 0 1-1 1h-15a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z M4.5 13.5h15a1 1 0 0 1 1 1V19a1 1 0 0 1-1 1h-15a1 1 0 0 1-1-1v-4.5a1 1 0 0 1 1-1z M7 7.2h.01 M7 16.8h.01 M11 7.2h5 M11 16.8h5",
  router: "M4 14h16a1 1 0 0 1 1 1v3.5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V15a1 1 0 0 1 1-1z M7 16.8h.01 M10 16.8h.01 M16 14l2-6 M8.5 6.5a5 5 0 0 1 7 0 M6.4 4.4a8 8 0 0 1 11.2 0",
  tv: "M3.5 5.5h17a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1h-17a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1z M8 21l4-3.5 4 3.5",
  printer: "M7 8V3.5h10V8 M5 8h14a2 2 0 0 1 2 2v6h-4 M7 16H3v-6a2 2 0 0 1 2-2 M7 13h10v7.5H7z",
  camera: "M3 7.5h3.5L8.5 5h7l2 2.5H21a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1z M12 17a3.6 3.6 0 1 0 0-7.2 3.6 3.6 0 0 0 0 7.2z",
  nas: "M6 3h12a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z M5 9h14 M5 15h14 M9 6h.01 M9 12h.01 M9 18h.01",
  iot: "M9.5 18h5 M10 21h4 M12 3a6 6 0 0 0-3.6 10.8c.7.6 1.1 1.4 1.1 2.2h5c0-.8.4-1.6 1.1-2.2A6 6 0 0 0 12 3z",
  console: "M7 8.5h10a4.5 4.5 0 0 1 0 9c-1.4 0-2.3-.9-3-2h-4c-.7 1.1-1.6 2-3 2a4.5 4.5 0 0 1 0-9z M7.5 11v3 M6 12.5h3 M16 12h.01 M18 13.5h.01",
  speaker: "M7 2.5h10a1 1 0 0 1 1 1v17a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1v-17a1 1 0 0 1 1-1z M12 17.5a3 3 0 1 0 0-6 3 3 0 0 0 0 6z M12 7h.01",
  unknown: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z M9.6 9.3a2.5 2.5 0 0 1 4.8.9c0 1.7-2.4 2.1-2.4 3.6 M12 17h.01",
  lock: "M6 10.5h12a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1z M8 10.5V8a4 4 0 0 1 8 0v2.5",
  power: "M12 3v8 M6.3 6.8a8 8 0 1 0 11.4 0",
  bell: "M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z M10 20.5a2.2 2.2 0 0 0 4 0",
  check: "M5 12.5l4.5 4.5L19 7.5",
  close: "M6 6l12 12 M18 6 6 18",
  spark: "M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z M18.5 16.5l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7z",
};

export type IconName = keyof typeof P | string;

export function Icon({ name, size }: { name: IconName; size?: number }) {
  const d = P[name] ?? P.unknown;
  return (
    <svg className="i" viewBox="0 0 24 24" style={size ? { width: size, height: size } : undefined} aria-hidden>
      {d.split(" M").map((seg, i) => (
        <path key={i} d={i === 0 ? seg : `M${seg}`} />
      ))}
    </svg>
  );
}

/** The icon for a device's kind on the network. */
export const KIND_ICON: Record<string, IconName> = {
  router: "router",
  pc: "pc",
  phone: "phone",
  tv: "tv",
  printer: "printer",
  camera: "camera",
  nas: "nas",
  server: "server",
  iot: "iot",
  console: "console",
  speaker: "speaker",
  delpheye: "eye",
  agent: "server",
  unknown: "unknown",
};
