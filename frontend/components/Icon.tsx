// 汎用SVGアイコン（線画・currentColorで業種色を継承）。外部画像を使わずコードで描画。
import type { SVGProps } from 'react';

type IconName =
  | 'phone' | 'calendar' | 'refresh' | 'chat' | 'doc' | 'bell' | 'chart' | 'transfer'
  | 'clock' | 'moon' | 'shield' | 'check' | 'cross' | 'minus' | 'play'
  | 'scissors' | 'tooth' | 'chair' | 'key' | 'building' | 'scales' | 'car' | 'sparkles' | 'users' | 'mappin' | 'cup';

const P: Record<IconName, React.ReactNode> = {
  phone: <path d="M4 4h4l2 5-3 2a14 14 0 0 0 6 6l2-3 5 2v4a2 2 0 0 1-2 2A17 17 0 0 1 2 6a2 2 0 0 1 2-2Z" />,
  calendar: <><rect x="3" y="4" width="18" height="17" rx="2" /><path d="M3 9h18M8 2v4M16 2v4" /></>,
  refresh: <path d="M3 12a9 9 0 0 1 15-6.7L21 8M21 3v5h-5M21 12a9 9 0 0 1-15 6.7L3 16M3 21v-5h5" />,
  chat: <path d="M21 12a8 8 0 0 1-11.5 7.2L3 21l1.8-6.5A8 8 0 1 1 21 12Z" />,
  doc: <><path d="M6 2h8l4 4v16H6z" /><path d="M14 2v4h4M9 13h6M9 17h6M9 9h2" /></>,
  bell: <path d="M6 9a6 6 0 0 1 12 0c0 5 2 6 2 6H4s2-1 2-6M10 20a2 2 0 0 0 4 0" />,
  chart: <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />,
  transfer: <path d="M4 7h11l-3-3M20 17H9l3 3" />,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
  moon: <path d="M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5Z" />,
  shield: <path d="M12 2l8 3v6c0 5-3.5 8-8 11-4.5-3-8-6-8-11V5l8-3ZM9 12l2 2 4-4" />,
  check: <path d="M4 12l5 5L20 6" />,
  cross: <path d="M6 6l12 12M18 6L6 18" />,
  minus: <path d="M5 12h14" />,
  play: <path d="M8 5v14l11-7z" />,
  scissors: <><circle cx="6" cy="6" r="2.5" /><circle cx="6" cy="18" r="2.5" /><path d="M8 7.5 20 18M8 16.5 20 6M12 12l-4 2.5" /></>,
  tooth: <path d="M7 3c-2.5 0-4 2-4 5 0 4 1.5 5 2 9 .3 2.5 2 3 2.5 0 .4-2 .5-3 2-3s1.6 1 2 3c.5 3 2.2 2.5 2.5 0 .5-4 2-5 2-9 0-3-1.5-5-4-5-1.6 0-2 1-3 1s-1.4-1-3-1Z" />,
  chair: <path d="M6 3v7h12V3M5 10h14l-1 5H6zM8 15v6M16 15v6" />,
  key: <><circle cx="8" cy="8" r="4" /><path d="M11 11l8 8M16 16l2-2M18 18l2-2" /></>,
  building: <><rect x="4" y="3" width="16" height="18" rx="1" /><path d="M8 7h2M14 7h2M8 11h2M14 11h2M8 15h2M14 15h2M10 21v-3h4v3" /></>,
  scales: <path d="M12 3v18M7 21h10M5 7h14M5 7 2 13h6zM19 7l-3 6h6zM5 7l7-2 7 2" />,
  car: <path d="M3 13l2-5a2 2 0 0 1 2-1h10a2 2 0 0 1 2 1l2 5v5h-3v-2H6v2H3zM6.5 16h.01M17.5 16h.01" />,
  sparkles: <path d="M12 3l1.8 4.2L18 9l-4.2 1.8L12 15l-1.8-4.2L6 9l4.2-1.8zM19 14l.9 2.1L22 17l-2.1.9L19 20l-.9-2.1L16 17l2.1-.9z" />,
  users: <path d="M16 20v-1a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v1M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7M22 20v-1a4 4 0 0 0-3-3.9M16 4.1a3.5 3.5 0 0 1 0 6.8" />,
  mappin: <path d="M12 22s7-6 7-12A7 7 0 0 0 5 10c0 6 7 12 7 12ZM12 10h.01" />,
  cup: <path d="M4 8h13v4a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5zM17 9h2a2 2 0 0 1 0 4h-2M4 21h13" />,
};

export default function Icon({ name, size = 24, ...rest }: { name: IconName; size?: number } & SVGProps<SVGSVGElement>) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...rest}>
      {P[name]}
    </svg>
  );
}

export type { IconName };
