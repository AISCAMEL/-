/**
 * サイト画像の差し替え口（スロット）一覧。
 *
 * 画像が届いたら:
 *   1. `public` 配下の `file` の場所に、同じファイル名で置く（JPEG推奨・sRGB・長辺2400〜2560px）
 *   2. そのスロットの `ready` を true にする
 * これだけで、ページ側の next/image（sizes・preload・object-position 設定済み）に反映されます。
 * `ready: false` のスロットは、`fallback` があればそれを、なければ現在のグラデーション表示のままにします
 * （外部の画像URLは使いません）。
 *
 * 一覧と撮影指示は docs/image-inventory.md / docs/google-flow-shotlist.md を参照。
 */

export type ImageSlot = {
  /** 置き場所（public からの絶対パス） */
  file: string;
  /** 画像が配置済みなら true */
  ready: boolean;
  /** 未配置のあいだ代わりに使う既存画像（無ければ非表示・グラデーションのまま） */
  fallback?: string;
  /** 代替テキスト（装飾目的なら空文字） */
  alt: string;
  /** 推奨の書き出しサイズ（縦横比の基準） */
  width: number;
  height: number;
  /** 切り抜き位置：スマホ（〜767px） */
  posMobile: string;
  /** 切り抜き位置：タブレット・PC（768px〜） */
  posDesktop: string;
  /** next/image の sizes */
  sizes: string;
  /** ファーストビューに出る画像（LCP候補）なら true → preload */
  preload?: boolean;
};

const CARD_SIZES = "(min-width: 800px) 768px, calc(100vw - 32px)";

export const IMAGES = {
  /** トップ：ファーストビュー全面 */
  "home-hero": {
    file: "/images/home/hero.jpg",
    ready: true,
    fallback: "/hero.png",
    alt: "朝の岩沢海岸。サーフボードを抱えて波打ち際を歩くサーファー",
    width: 2000,
    height: 1125,
    // サーファーは横75%付近。スマホの縦長切り抜きで、人物が見出しの右寄りに来る位置
    posMobile: "72% 50%",
    posDesktop: "50% 60%",
    sizes: "100vw",
    preload: true,
  },
  /** トップ：サーフィンスクール帯の背景 */
  "home-school": {
    file: "/images/home/school-band.jpg",
    ready: false,
    alt: "",
    width: 2560,
    height: 1080,
    posMobile: "40% 50%",
    posDesktop: "50% 50%",
    sizes: "100vw",
  },
  /** トップ：4サービスのカード */
  "service-learn": {
    file: "/images/home/service-learn.jpg",
    ready: false,
    alt: "砂浜でボードを置き、立ち上がり方を練習する初心者",
    width: 1200,
    height: 800,
    posMobile: "50% 50%",
    posDesktop: "50% 50%",
    sizes: "(min-width: 1024px) 220px, (min-width: 640px) 45vw, calc(100vw - 48px)",
  },
  "service-rent": {
    file: "/images/home/service-rent.jpg",
    ready: false,
    alt: "砂浜に並べられたレンタル用のサーフボードとウェットスーツ",
    width: 1200,
    height: 800,
    posMobile: "50% 50%",
    posDesktop: "50% 50%",
    sizes: "(min-width: 1024px) 220px, (min-width: 640px) 45vw, calc(100vw - 48px)",
  },
  "service-access": {
    file: "/images/home/service-access.jpg",
    ready: false,
    alt: "海沿いの道を走る、サーフボードを積んだ車",
    width: 1200,
    height: 800,
    posMobile: "50% 50%",
    posDesktop: "50% 50%",
    sizes: "(min-width: 1024px) 220px, (min-width: 640px) 45vw, calc(100vw - 48px)",
  },
  "service-guide": {
    file: "/images/home/service-guide.jpg",
    ready: false,
    alt: "波打ち際で海の様子を指さして説明するローカルガイド",
    width: 1200,
    height: 800,
    posMobile: "50% 50%",
    posDesktop: "50% 50%",
    sizes: "(min-width: 1024px) 220px, (min-width: 640px) 45vw, calc(100vw - 48px)",
  },
  /** 波情報ページの見出しカード */
  "waves-hero": {
    file: "/images/waves/hero.jpg",
    ready: false,
    alt: "岩沢海岸に寄せるうねりと白波",
    width: 2400,
    height: 1350,
    posMobile: "50% 60%",
    posDesktop: "50% 60%",
    sizes: CARD_SIZES,
    preload: true,
  },
  /** 全国サーフポイントガイドの見出しカード */
  "spots-hero": {
    file: "/images/spots/hero.jpg",
    ready: false,
    alt: "朝の太平洋に面したビーチブレイクを高い位置から見た様子",
    width: 2400,
    height: 1350,
    posMobile: "50% 50%",
    posDesktop: "50% 50%",
    sizes: CARD_SIZES,
    preload: true,
  },
  /** はじめての方へ：ページ冒頭 */
  "start-cover": {
    file: "/images/start/cover.jpg",
    ready: false,
    alt: "浅瀬でインストラクターに押してもらい、初めて波に乗るサーファー",
    width: 2400,
    height: 1350,
    posMobile: "45% 50%",
    posDesktop: "50% 50%",
    sizes: CARD_SIZES,
    preload: true,
  },
  /** サーフィンスクール（講師一覧）の見出しカード */
  "school-hero": {
    file: "/images/school/hero.jpg",
    ready: false,
    alt: "波打ち際で生徒にボードの扱いを教えるインストラクター",
    width: 2400,
    height: 1350,
    posMobile: "40% 50%",
    posDesktop: "50% 50%",
    sizes: CARD_SIZES,
    preload: true,
  },
  /** オンライン講座の見出しカード */
  "courses-hero": {
    file: "/images/courses/hero.jpg",
    ready: false,
    alt: "海の見える部屋で、サーフィンの講座動画を見ながら準備をする様子",
    width: 2400,
    height: 1350,
    posMobile: "50% 50%",
    posDesktop: "50% 50%",
    sizes: CARD_SIZES,
    preload: true,
  },
  /** 周辺ガイドの見出しカード */
  "partners-hero": {
    file: "/images/partners/hero.jpg",
    ready: false,
    alt: "海沿いの町並みと、サーフボードを積んだ車が停まる小さなカフェ",
    width: 2400,
    height: 1350,
    posMobile: "50% 50%",
    posDesktop: "50% 50%",
    sizes: CARD_SIZES,
    preload: true,
  },
  /** 私たちについて：ページ冒頭 */
  "about-cover": {
    file: "/images/about/cover.jpg",
    ready: false,
    // 専用写真が届くまではトップのヒーロー写真を使う
    fallback: "/images/home/hero.jpg",
    alt: "夜明けの岩沢海岸",
    width: 2400,
    height: 1350,
    posMobile: "55% 50%",
    posDesktop: "50% 50%",
    sizes: CARD_SIZES,
    preload: true,
  },
} satisfies Record<string, ImageSlot>;

export type ImageSlotKey = keyof typeof IMAGES;

/** 表示に使う画像パス（未配置かつ代替なしなら null） */
export function slotSrc(key: ImageSlotKey): string | null {
  const s: ImageSlot = IMAGES[key];
  return s.ready ? s.file : (s.fallback ?? null);
}

/**
 * OGP（SNSで共有したときのカード画像）。1200×630。
 * トップのヒーロー写真を 1200×630 に切り抜き、ロゴと文字を重ねて作成（差し替え時は ?v= の番号を上げる）。
 */
export const OG_IMAGE = { url: "/og.jpg?v=2", width: 1200, height: 630 } as const;
