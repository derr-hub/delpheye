import type { CSSProperties, ReactNode } from "react";

/**
 * DelphEye's own icons. One thin line, rounded ends, a 24-unit grid, and one signature: a small solid
 * "pupil" in every icon, the Eye looking at the thing the section is about. The outline can take a light
 * wash of colour (fill + fillOpacity) for the chosen section; the pupil always stays solid.
 */
export interface IconProps {
  size?: number;
  className?: string;
  style?: CSSProperties;
  strokeWidth?: number;
  fill?: string;
  fillOpacity?: number;
}

function make(name: string, body: ReactNode, pupil: [number, number]) {
  const Icon = ({ size = 18, className, style, strokeWidth = 1.7, fill = "none", fillOpacity = 0 }: IconProps) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" className={className} style={style} aria-hidden data-icon={name}>
      <g fill={fill} fillOpacity={fillOpacity}>{body}</g>
      <circle cx={pupil[0]} cy={pupil[1]} r={1.65} fill="currentColor" stroke="none" />
    </svg>
  );
  Icon.displayName = `Eye${name}`;
  return Icon;
}

export const EyeIcons = {
  overview: make(
    "Overview",
    <>
      <rect x="3.5" y="3.5" width="7" height="7" rx="2" />
      <rect x="13.5" y="3.5" width="7" height="7" rx="2" />
      <rect x="3.5" y="13.5" width="7" height="7" rx="2" />
      <circle cx="17" cy="17" r="3.6" />
    </>,
    [17, 17],
  ),
  cleanup: make(
    "Cleanup",
    <>
      <path d="M5 19.5l7.2-7.2" />
      <path d="M12.2 12.3l3.1-3.1a2.2 2.2 0 0 1 3.1 3.1l-3.1 3.1" />
      <path d="M12.2 12.3l3.1 3.1" />
      <path d="M3.5 14.5h3M3 17.5h2" />
    </>,
    [18.5, 5],
  ),
  home: make(
    "Home",
    <>
      <path d="M3.5 11L12 4l8.5 7" />
      <path d="M6 9.5V20h12V9.5" />
      <path d="M9 15.2c1.6-1.9 4.4-1.9 6 0-1.6 1.9-4.4 1.9-6 0z" />
    </>,
    [12, 15.2],
  ),
  phone: make(
    "Phone",
    <>
      <rect x="6.5" y="2.8" width="11" height="18.4" rx="2.6" />
      <path d="M10.5 18.2h3" />
      <path d="M9.2 9.6c1.5-1.8 4.1-1.8 5.6 0-1.5 1.8-4.1 1.8-5.6 0z" />
    </>,
    [12, 9.6],
  ),
  programs: make(
    "Programs",
    <>
      <rect x="3.5" y="4" width="17" height="13" rx="2.2" />
      <path d="M3.5 8h17M9 20.5h6M12 17v3.5" />
    </>,
    [12, 12.5],
  ),
  leftovers: make(
    "Leftovers",
    <>
      <path d="M4 8l8-4 8 4v8l-8 4-8-4z" />
      <path d="M4 8l8 4 8-4M12 12v8" />
    </>,
    [16.2, 14.6],
  ),
  startup: make(
    "Startup",
    <>
      <path d="M12 3c3.2 2.2 5 6.3 4.2 11H7.8C7 9.3 8.8 5.2 12 3z" />
      <path d="M7.8 14L5.5 17.5h3.2M16.2 14l2.3 3.5h-3.2M10.5 18.5h3l-1.5 2.5z" />
      <circle cx="12" cy="9" r="2.4" />
    </>,
    [12, 9],
  ),
  updates: make(
    "Updates",
    <>
      <path d="M20 12a8 8 0 1 1-2.9-6.2" />
      <path d="M20.5 3.5v4.5H16" />
      <circle cx="12" cy="12" r="3.2" />
    </>,
    [12, 12],
  ),
  disk: make(
    "Disk",
    <>
      <rect x="3" y="6" width="18" height="12" rx="3" />
      <path d="M3 13h18" />
    </>,
    [16.5, 15.6],
  ),
  monitoring: make(
    "Monitoring",
    <>
      <path d="M2.5 12h4l2.2-5.5 4.4 11 2.2-5.5h2.7" />
    </>,
    [20, 12],
  ),
  timeline: make(
    "Timeline",
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 6.8V12l3.4 2.2" />
    </>,
    [12, 12],
  ),
  processes: make(
    "Processes",
    <>
      <path d="M9.5 6h10.5M9.5 12h10.5M9.5 18h10.5" />
      <circle cx="5" cy="12" r="1.3" />
      <circle cx="5" cy="18" r="1.3" />
    </>,
    [5, 6],
  ),
  network: make(
    "Network",
    <>
      <circle cx="12" cy="5" r="2.4" />
      <circle cx="5" cy="18.5" r="2.4" />
      <circle cx="19" cy="18.5" r="2.4" />
      <path d="M10.8 7.1L6.2 16.4M13.2 7.1l4.6 9.3M7.4 18.5h9.2" />
    </>,
    [12, 5],
  ),
  wifi: make(
    "Wifi",
    <>
      <path d="M3.5 9a12.5 12.5 0 0 1 17 0" />
      <path d="M6.8 12.6a7.6 7.6 0 0 1 10.4 0" />
      <path d="M9.8 15.8a3.2 3.2 0 0 1 4.4 0" />
    </>,
    [12, 18.6],
  ),
  privacy: make(
    "Privacy",
    <>
      <circle cx="12" cy="11" r="6.5" />
      <circle cx="12" cy="11" r="3" />
      <path d="M9 20.5h6M12 17.5v3" />
    </>,
    [12, 11],
  ),
  security: make(
    "Security",
    <>
      <path d="M12 3l7 2.8v5.4c0 4.6-3 8.3-7 9.8-4-1.5-7-5.2-7-9.8V5.8z" />
      <path d="M8.2 11.8c2.1-2.6 5.5-2.6 7.6 0-2.1 2.6-5.5 2.6-7.6 0z" />
    </>,
    [12, 11.8],
  ),
  watcher: make(
    "Watcher",
    <>
      <path d="M6 16.5v-5a6 6 0 0 1 12 0v5l1.5 2h-15z" />
      <path d="M10 20.8a2.2 2.2 0 0 0 4 0" />
    </>,
    [12, 12.2],
  ),
  journal: make(
    "Journal",
    <>
      <path d="M5.5 5.5A2.5 2.5 0 0 1 8 3h10.5v15H8a2.5 2.5 0 0 0-2.5 2.5z" />
      <path d="M5.5 20.5V5.5M9.5 8h5M9.5 11.5h3" />
    </>,
    [15, 14.5],
  ),
  modules: make(
    "Modules",
    <>
      <rect x="3.5" y="3.5" width="7" height="7" rx="1.5" />
      <rect x="13.5" y="3.5" width="7" height="7" rx="1.5" />
      <rect x="3.5" y="13.5" width="7" height="7" rx="1.5" />
      <path d="M17 13.5v7M13.5 17h7" />
    </>,
    [7, 7],
  ),
  lab: make(
    "Answers",
    <>
      <path d="M4 6.5A3 3 0 0 1 7 3.5h10a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3h-6.5L6 19.5v-4A3 3 0 0 1 4 12.5z" />
    </>,
    [12, 9.5],
  ),
  widgets: make(
    "Widgets",
    <>
      <rect x="3.5" y="3.5" width="7.5" height="7.5" rx="2" />
      <rect x="13" y="3.5" width="7.5" height="7.5" rx="2" />
      <rect x="3.5" y="13" width="17" height="7.5" rx="2" />
    </>,
    [16.75, 7.25],
  ),
};
export type EyeIconName = keyof typeof EyeIcons;
