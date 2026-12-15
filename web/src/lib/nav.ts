// サイト共通のナビゲーション（ヘッダー・スマホのメニューで共用）

import type { IconName } from "@/components/icons";

export type NavLink = { href: string; label: string; icon: IconName };

/** ヘッダー（PC）に並べる主要ページ */
export const MAIN_NAV: NavLink[] = [
  { href: "/waves", label: "波情報", icon: "wave" },
  { href: "/spots", label: "全国ポイント", icon: "map" },
  { href: "/instructors", label: "スクール", icon: "surfboard" },
  { href: "/courses", label: "講座", icon: "cap" },
  { href: "/rules", label: "海のルール", icon: "lifebuoy" },
  { href: "/partners", label: "周辺ガイド", icon: "car" },
  { href: "/community", label: "コミュニティ", icon: "chat" },
];

/** スマホ下部のタブ（よく使う4つ＋メニュー） */
export const TAB_NAV: NavLink[] = [
  { href: "/", label: "ホーム", icon: "home" },
  { href: "/waves", label: "波情報", icon: "wave" },
  { href: "/spots", label: "ポイント", icon: "map" },
  { href: "/instructors", label: "スクール", icon: "surfboard" },
];

/** スマホの「メニュー」に出す全ページ */
export const MENU_NAV: NavLink[] = [
  { href: "/start", label: "はじめての方へ", icon: "beginner" },
  ...MAIN_NAV,
  { href: "/articles", label: "プロのブログ", icon: "pen" },
  { href: "/skills", label: "スキル掲示板", icon: "handshake" },
  { href: "/faq", label: "よくある質問", icon: "question" },
  { href: "/about", label: "私たちについて", icon: "island" },
  { href: "/contact", label: "お問い合わせ", icon: "mail" },
  { href: "/ads", label: "広告掲載", icon: "megaphone" },
];
