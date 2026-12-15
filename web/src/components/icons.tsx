// ============================================================
// IWASAWA SURF BASE アイコンセット（線画SVG）
// ------------------------------------------------------------
// - 24×24 の枠、線幅 1.75、線端・角は丸め（round）で統一
// - 色は currentColor（文字色を継承）。サイズは size（px）で指定
// - 装飾として使うときは aria-hidden、意味を持たせるときは label を渡す
//   （label があると role="img" と aria-label を付ける）
// ============================================================

import type { SVGProps } from "react";

const PATHS = {
  // ---- 海・気象 ----
  wave: (
    <>
      <path d="M2 10c1.7 0 2.5-2 4.2-2s2.5 2 4.2 2 2.5-2 4.2-2 2.5 2 4.2 2 1.7-.6 3.2-1.4" />
      <path d="M2 15c1.7 0 2.5-2 4.2-2s2.5 2 4.2 2 2.5-2 4.2-2 2.5 2 4.2 2 1.7-.6 3.2-1.4" />
      <path d="M2 20c1.7 0 2.5-2 4.2-2s2.5 2 4.2 2 2.5-2 4.2-2 2.5 2 4.2 2 1.7-.6 3.2-1.4" />
    </>
  ),
  swell: (
    <>
      <path d="M3 17c3-1 5-4 5-8a4 4 0 0 1 7.2-2.4" />
      <path d="M15.2 6.6A3 3 0 1 0 12 10" />
      <path d="M3 21h18" />
      <path d="M13 17c2.2 0 3.5-1.5 6-1.5" />
    </>
  ),
  wind: (
    <>
      <path d="M3 8h10.5a2.5 2.5 0 1 0-2.5-2.5" />
      <path d="M3 12h15.5a2.5 2.5 0 1 1-2.5 2.5" />
      <path d="M3 16h7" />
    </>
  ),
  tide: (
    <>
      <path d="M12 3v10" />
      <path d="m8.5 6.5 3.5-3.5 3.5 3.5" />
      <path d="m8.5 9.5 3.5 3.5 3.5-3.5" />
      <path d="M3 18c1.5 0 2.2-1.5 3.8-1.5s2.2 1.5 3.8 1.5 2.2-1.5 3.8-1.5 2.2 1.5 3.8 1.5 1.4-.5 2.8-1.1" />
    </>
  ),
  thermometer: (
    <>
      <path d="M14 14.8V4.5a2 2 0 0 0-4 0v10.3a4 4 0 1 0 4 0Z" />
      <path d="M12 9v8" />
    </>
  ),
  droplet: <path d="M12 3.5c3.5 4 6 7.2 6 10.3a6 6 0 0 1-12 0c0-3.1 2.5-6.3 6-10.3Z" />,
  umbrella: (
    <>
      <path d="M3 12a9 9 0 0 1 18 0Z" />
      <path d="M12 12v6.5a2 2 0 0 1-4 0" />
      <path d="M12 3v.01" />
    </>
  ),
  sunrise: (
    <>
      <path d="M12 3v4" />
      <path d="m9 5 3-3 3 3" />
      <path d="M5.6 10.6 4.2 9.2" />
      <path d="M18.4 10.6l1.4-1.4" />
      <path d="M2 18h20" />
      <path d="M7 18a5 5 0 0 1 10 0" />
      <path d="M5 22h14" />
    </>
  ),
  sunset: (
    <>
      <path d="M12 7V3" />
      <path d="m9 5 3 3 3-3" />
      <path d="M5.6 10.6 4.2 9.2" />
      <path d="M18.4 10.6l1.4-1.4" />
      <path d="M2 18h20" />
      <path d="M7 18a5 5 0 0 1 10 0" />
      <path d="M5 22h14" />
    </>
  ),
  sun: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </>
  ),
  "cloud-sun": (
    <>
      <path d="M12 2.5v1.5M5.6 5.1l1 1M2.5 11.5H4M17.4 5.1l-1 1" />
      <path d="M7.6 12.3A4.5 4.5 0 0 1 16 10" />
      <path d="M17.5 21H9a4 4 0 1 1 .9-7.9A5 5 0 0 1 19.4 15a3 3 0 0 1-1.9 6Z" />
    </>
  ),
  cloud: <path d="M17.5 19H8a5 5 0 1 1 1.2-9.9A6 6 0 0 1 20.5 12a3.6 3.6 0 0 1-3 7Z" />,
  fog: (
    <>
      <path d="M16.5 13H8a4 4 0 1 1 1-7.9A5 5 0 0 1 18.6 8.5 2.3 2.3 0 0 1 16.5 13Z" />
      <path d="M4 17h16M6 21h12" />
    </>
  ),
  "cloud-drizzle": (
    <>
      <path d="M16.5 14H8a4.5 4.5 0 1 1 1.1-8.9A5.5 5.5 0 0 1 19.6 8.6 2.8 2.8 0 0 1 16.5 14Z" />
      <path d="M8 18v.5M12 19v.5M16 18v.5M10 21.5v.5M14 21.5v.5" />
    </>
  ),
  "cloud-rain": (
    <>
      <path d="M16.5 14H8a4.5 4.5 0 1 1 1.1-8.9A5.5 5.5 0 0 1 19.6 8.6 2.8 2.8 0 0 1 16.5 14Z" />
      <path d="m8 17-1 3M12 17l-1 3M16 17l-1 3" />
    </>
  ),
  "cloud-snow": (
    <>
      <path d="M16.5 14H8a4.5 4.5 0 1 1 1.1-8.9A5.5 5.5 0 0 1 19.6 8.6 2.8 2.8 0 0 1 16.5 14Z" />
      <path d="M8 18h.01M12 18h.01M16 18h.01M10 21h.01M14 21h.01" />
    </>
  ),
  "cloud-lightning": (
    <>
      <path d="M16.5 14H8a4.5 4.5 0 1 1 1.1-8.9A5.5 5.5 0 0 1 19.6 8.6 2.8 2.8 0 0 1 16.5 14Z" />
      <path d="m12.5 14-2.5 4h4l-2.5 4" />
    </>
  ),
  // ---- 状態・お知らせ ----
  alert: (
    <>
      <path d="M10.3 4.2 2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 4.2a2 2 0 0 0-3.4 0Z" />
      <path d="M12 9.5v4" />
      <path d="M12 17h.01" />
    </>
  ),
  "check-circle": (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="m8.5 12.2 2.4 2.4 4.6-4.8" />
    </>
  ),
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5.5" />
      <path d="M12 7.5h.01" />
    </>
  ),
  lightbulb: (
    <>
      <path d="M9 18h6M10 21.5h4" />
      <path d="M12 3a6 6 0 0 0-3.6 10.8c.6.5 1 1.2 1 2V16h5.2v-.2c0-.8.4-1.5 1-2A6 6 0 0 0 12 3Z" />
    </>
  ),
  sparkle: (
    <>
      <path d="M12 3.5 13.9 9l5.6 1.9-5.6 1.9L12 18.5l-1.9-5.7-5.6-1.9L10.1 9Z" />
      <path d="M19 3v3M17.5 4.5h3" />
    </>
  ),
  // ---- 場所・地図 ----
  pin: (
    <>
      <path d="M12 21.5s-7-6.1-7-11.5a7 7 0 0 1 14 0c0 5.4-7 11.5-7 11.5Z" />
      <circle cx="12" cy="10" r="2.5" />
    </>
  ),
  map: (
    <>
      <path d="M9 4 3 6.2v13.6l6-2.2 6 2.2 6-2.2V4l-6 2.2Z" />
      <path d="M9 4v13.6M15 6.2v13.6" />
    </>
  ),
  home: (
    <>
      <path d="M3.5 10.5 12 3.5l8.5 7" />
      <path d="M5.5 9v11h13V9" />
      <path d="M10 20v-5.5h4V20" />
    </>
  ),
  // ---- サービス ----
  surfboard: (
    <>
      <path d="M5 19.5C6.5 12.5 12 5 19.5 4.5c-.5 7.5-8 13-14.5 15Z" />
      <path d="M8.5 15.5 12 12" />
      <path d="m6.5 17.5 1.8 1.8" />
    </>
  ),
  cap: (
    <>
      <path d="M2 9.5 12 4.5l10 5-10 5Z" />
      <path d="M6 11.5v4.8c3.5 2.3 8.5 2.3 12 0v-4.8" />
      <path d="M22 9.5v5" />
    </>
  ),
  book: (
    <>
      <path d="M12 6.5C10.5 5 8 4.5 3.5 4.5v14c4.5 0 7 .5 8.5 2 1.5-1.5 4-2 8.5-2v-14c-4.5 0-7 .5-8.5 2Z" />
      <path d="M12 6.5v14" />
    </>
  ),
  lifebuoy: (
    <>
      <circle cx="12" cy="12" r="9" />
      <circle cx="12" cy="12" r="3.8" />
      <path d="m5.6 5.6 3.7 3.7M14.7 14.7l3.7 3.7M18.4 5.6l-3.7 3.7M9.3 14.7l-3.7 3.7" />
    </>
  ),
  car: (
    <>
      <path d="M5 16.5H3.5V12l2-5h13l2 5v4.5H19" />
      <path d="M3.5 12h17" />
      <circle cx="7.5" cy="16.5" r="2" />
      <circle cx="16.5" cy="16.5" r="2" />
      <path d="M9.5 16.5h5" />
    </>
  ),
  bed: (
    <>
      <path d="M2.5 19V6M21.5 19v-6.5a3 3 0 0 0-3-3h-7.5v6" />
      <path d="M2.5 15.5h19" />
      <circle cx="6.8" cy="11.3" r="2" />
    </>
  ),
  utensils: (
    <>
      <path d="M7 3v7.5M4.5 3v5a2.5 2.5 0 0 0 5 0V3M7 10.5V21" />
      <path d="M17 21V3c-2.5 1.5-3.5 4.5-3.5 8h3.5" />
    </>
  ),
  chat: (
    <>
      <path d="M4 5.5h16v10H9l-5 4v-14Z" />
      <path d="M8 9.5h8M8 12.5h5" />
    </>
  ),
  users: (
    <>
      <circle cx="9" cy="8" r="3.2" />
      <path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6" />
      <path d="M15.5 4.9a3.2 3.2 0 0 1 0 6.2M17.5 14.3c2.1.8 3.5 2.9 3.5 5.7" />
    </>
  ),
  pen: (
    <>
      <path d="M15.5 4.5 19.5 8.5 8.5 19.5H4.5v-4Z" />
      <path d="m13 7 4 4" />
    </>
  ),
  handshake: (
    <>
      <path d="m11 17 2 2a1.5 1.5 0 0 0 2.1-2.1" />
      <path d="m13.5 14.5 2.5 2.5a1.5 1.5 0 0 0 2.1-2.1l-3.9-3.9a2.1 2.1 0 0 0-3 0l-.9.9a1.5 1.5 0 1 1-2.1-2.1l2.8-2.8a3.7 3.7 0 0 1 4.6-.5l.5.3a2 2 0 0 0 1.4.3L21 7" />
      <path d="m21 3 1 11h-2M3 3 2 14l6.5 6.5a1.5 1.5 0 0 0 2.1-2.1M3 4h8" />
    </>
  ),
  question: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M9.4 9.3a2.7 2.7 0 0 1 5.2 1c0 1.8-2.6 2.5-2.6 4" />
      <path d="M12 17.3h.01" />
    </>
  ),
  mail: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="m3.5 6.5 8.5 7 8.5-7" />
    </>
  ),
  megaphone: (
    <>
      <path d="M3.5 10v4a1 1 0 0 0 1 1H7l9 4.5v-15L7 9H4.5a1 1 0 0 0-1 1Z" />
      <path d="M7 15v4a1.5 1.5 0 0 0 3 0v-2.5" />
      <path d="M19.5 9.5a3.5 3.5 0 0 1 0 5" />
    </>
  ),
  beginner: (
    <>
      <path d="M12 9.5 5 4.5v9l7 7Z" />
      <path d="M12 9.5l7-5v9l-7 7Z" />
    </>
  ),
  island: (
    <>
      <path d="M12 21v-9" />
      <path d="M12 12c-1-3-4-4.5-7-3.5 2-2.5 5.5-2.5 7 0 1.5-2.5 5-2.5 7 0-3-1-6 .5-7 3.5Z" />
      <path d="M3 21c3-2 15-2 18 0" />
    </>
  ),
  menu: <path d="M4 6.5h16M4 12h16M4 17.5h16" />,
  close: <path d="M6 6l12 12M18 6 6 18" />,
  // ---- お気に入り・評価・課金 ----
  star: (
    <path d="m12 3.5 2.6 5.4 5.9.8-4.3 4.1 1 5.8L12 16.8l-5.2 2.8 1-5.8-4.3-4.1 5.9-.8Z" />
  ),
  gift: (
    <>
      <rect x="3.5" y="8" width="17" height="4" rx="1" />
      <path d="M5 12v8.5h14V12M12 8v12.5" />
      <path d="M12 8C10.5 4 6.5 4.5 7.5 7c.4 1 2.5 1 4.5 1ZM12 8c1.5-4 5.5-3.5 4.5-1-.4 1-2.5 1-4.5 1Z" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  phone: (
    <path d="M5 4h3.5l1.5 4-2.2 1.3a11 11 0 0 0 4.9 4.9L14 12l4 1.5V17a2 2 0 0 1-2 2A13 13 0 0 1 3 6a2 2 0 0 1 2-2Z" />
  ),
  calendar: (
    <>
      <rect x="3.5" y="5" width="17" height="15.5" rx="2" />
      <path d="M3.5 10h17M8 3v4M16 3v4" />
    </>
  ),
  lock: (
    <>
      <rect x="4.5" y="10.5" width="15" height="10" rx="2" />
      <path d="M8 10.5V7.5a4 4 0 0 1 8 0v3" />
    </>
  ),
  unlock: (
    <>
      <rect x="4.5" y="10.5" width="15" height="10" rx="2" />
      <path d="M8 10.5V7.5a4 4 0 0 1 7.7-1.5" />
    </>
  ),
  eye: (
    <>
      <path d="M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12Z" />
      <circle cx="12" cy="12" r="2.8" />
    </>
  ),
  play: <path d="M7.5 4.5v15l12-7.5Z" />,
  coin: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M9 7.5 12 12l3-4.5M8.5 12.5h7M8.5 15h7M12 12v5" />
    </>
  ),
  ruler: (
    <>
      <path d="m3.5 16.5 13-13 4 4-13 13Z" />
      <path d="m7.5 12.5 2 2M10.5 9.5l2 2M13.5 6.5l2 2" />
    </>
  ),
  shirt: (
    <path d="M8.5 3.5 4 6l1.5 4.5 2-.8V20.5h9V9.7l2 .8L20 6l-4.5-2.5a3.5 3.5 0 0 1-7 0Z" />
  ),
  // ---- 矢印 ----
  "trend-up": (
    <>
      <path d="m3.5 17 6-6 4 4 7-7.5" />
      <path d="M15 7.5h5.5V13" />
    </>
  ),
  "trend-down": (
    <>
      <path d="m3.5 7 6 6 4-4 7 7.5" />
      <path d="M15 16.5h5.5V11" />
    </>
  ),
  "arrow-right": <path d="M4.5 12h15M13.5 6l6 6-6 6" />,
  // ---- キャラクター ----
  namisuke: (
    <>
      <path d="M12 4.5c3.8 2.2 6.5 5.6 6.5 9.3a6.5 6.5 0 0 1-13 0c0-3.7 2.7-7.1 6.5-9.3Z" />
      <path d="M8.3 8.6c1.4-1.4 3.2-1.6 4.4-.5.8.7 1.9.7 2.8.1" />
      <path d="M9.8 13.6h.01M14.2 13.6h.01" strokeWidth="2.4" />
      <path d="M10.3 16.4c1 .8 2.4.8 3.4 0" />
    </>
  ),
} as const;

export type IconName = keyof typeof PATHS;

/** 塗りつぶしにする（☆→★ のように状態を表す）アイコン */
const FILLABLE: ReadonlySet<IconName> = new Set<IconName>(["star", "play", "droplet"]);

type Props = Omit<SVGProps<SVGSVGElement>, "children"> & {
  name: IconName;
  size?: number;
  /** 意味を伝えるときのラベル（無ければ装飾扱いで aria-hidden） */
  label?: string;
  /** star などを塗りつぶし表示に */
  filled?: boolean;
  strokeWidth?: number;
};

export function Icon({ name, size = 20, label, filled = false, strokeWidth = 1.75, className = "", ...rest }: Props) {
  const fill = filled && FILLABLE.has(name) ? "currentColor" : "none";
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill={fill}
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`inline-block shrink-0 align-[-0.15em] ${className}`}
      {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true, focusable: false })}
      {...rest}
    >
      {PATHS[name]}
    </svg>
  );
}

// ---- 天気（WMO天気コード → アイコン） ----------------------------

export function weatherIconName(code: number | null): IconName {
  if (code == null) return "cloud";
  if (code === 0 || code === 1) return "sun";
  if (code === 2) return "cloud-sun";
  if (code === 3) return "cloud";
  if (code === 45 || code === 48) return "fog";
  if (code >= 51 && code <= 57) return "cloud-drizzle";
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return "cloud-rain";
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return "cloud-snow";
  if (code >= 95) return "cloud-lightning";
  return "cloud";
}

export function WeatherIcon({ code, size = 20, label, className = "" }: { code: number | null; size?: number; label?: string; className?: string }) {
  return <Icon name={weatherIconName(code)} size={size} label={label} className={className} />;
}

// ---- 月齢（満ち欠けを描く） ---------------------------------------

/** 月齢（0〜29.5）から、光っている部分を塗った月を描く */
export function MoonIcon({ age, size = 18, label, className = "" }: { age: number; size?: number; label?: string; className?: string }) {
  const p = (((age % 29.53) + 29.53) % 29.53) / 29.53; // 0=新月 0.5=満月
  const r = 8;
  const cx = 12;
  const cy = 12;
  // 明るい部分：右側（満ちていく）→ 左側（欠けていく）
  const waxing = p < 0.5;
  const k = Math.cos(2 * Math.PI * p); // 1→-1→1
  const rx = Math.abs(k) * r;
  const outer = waxing ? 1 : 0; // 外側の半円の向き
  const inner = k > 0 ? (waxing ? 0 : 1) : waxing ? 1 : 0;
  const d =
    p < 0.02 || p > 0.98
      ? ""
      : `M${cx} ${cy - r} A${r} ${r} 0 0 ${outer} ${cx} ${cy + r} A${rx} ${r} 0 0 ${inner} ${cx} ${cy - r}Z`;
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      className={`inline-block shrink-0 align-[-0.15em] ${className}`}
      {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true, focusable: false })}
    >
      <circle cx={cx} cy={cy} r={r} fill="none" stroke="currentColor" strokeWidth="1.5" opacity="0.5" />
      {d ? <path d={d} fill="currentColor" /> : null}
    </svg>
  );
}

// ---- 星評価 -------------------------------------------------------

export function Stars({ value, size = 14, className = "" }: { value: number; size?: number; className?: string }) {
  const full = Math.round(Math.max(0, Math.min(5, value)));
  return (
    <span className={`inline-flex items-center gap-0.5 ${className}`} role="img" aria-label={`5段階中${full}`}>
      {[0, 1, 2, 3, 4].map((i) => (
        <Icon key={i} name="star" size={size} filled={i < full} className={i < full ? "" : "opacity-35"} />
      ))}
    </span>
  );
}
