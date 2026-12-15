import Link from "next/link";
import { SITE } from "@/lib/site";

/**
 * ロゴマーク（朝日＋巻き波）。favicon / アプリアイコン（public/brand/logo-mark.svg）と同じ図形。
 * 背景はCSSグラデーションで描くため、同じページに複数置いてもSVGのid衝突が起きない。
 */
export function LogoMark({ size = 36, className = "" }: { size?: number; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={`inline-flex shrink-0 items-center justify-center overflow-hidden ${className}`}
      style={{
        width: size,
        height: size,
        borderRadius: size * 0.234,
        background: "linear-gradient(160deg, #0b2540 0%, #0a5f9c 55%, #14c6a6 100%)",
      }}
    >
      <svg viewBox="0 0 64 64" width={size} height={size} focusable="false">
        <circle cx="45" cy="19" r="6.5" fill="#f2e7d2" />
        <path
          d="M9 45c9.5 0 13.5-15.5 24.5-18.5 7.5-2 13.5 2 12.5 8.5-.8 5-6.8 6.3-9.2 2.6-1.8-2.8.6-5.8 3.6-4.6"
          fill="none"
          stroke="#fff"
          strokeWidth="4.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M8 53c5.3-2.6 9.4 2.6 14.7 0s9.4 2.6 14.7 0 9.4 2.6 14.7 0"
          fill="none"
          stroke="#bdeefc"
          strokeWidth="3.2"
          strokeLinecap="round"
          opacity="0.9"
        />
      </svg>
    </span>
  );
}

/** サイトのロゴ（マーク＋2段ワードマーク） */
export function Brand({
  href = "/",
  light = false,
  mark = true,
}: {
  href?: string;
  light?: boolean;
  mark?: boolean;
}) {
  return (
    <Link
      href={href}
      aria-label={`${SITE.name} トップへ`}
      className="inline-flex items-center gap-2.5"
    >
      {mark && <LogoMark size={34} />}
      <span className="inline-flex flex-col leading-none">
        <span
          className={`text-lg font-semibold tracking-[0.2em] ${
            light ? "text-foam" : "text-navy"
          }`}
        >
          {SITE.wordmark.line1}
        </span>
        <span
          className={`text-[0.65rem] tracking-[0.45em] ${
            light ? "text-teal" : "text-ocean"
          }`}
        >
          {SITE.wordmark.line2}
        </span>
      </span>
    </Link>
  );
}
