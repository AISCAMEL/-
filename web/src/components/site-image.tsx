import Image from "next/image";
import type { CSSProperties, ReactNode } from "react";
import { IMAGES, slotSrc, type ImageSlot, type ImageSlotKey } from "@/lib/images";

/** スロットの切り抜き位置を CSS 変数で渡し、ブレークポイントで切り替える */
function posVars(s: ImageSlot): CSSProperties {
  return { "--pos-m": s.posMobile, "--pos-d": s.posDesktop } as CSSProperties;
}
const POS_CLASS = "object-cover object-[var(--pos-m)] md:object-[var(--pos-d)]";

/**
 * スロットの画像を、親要素いっぱいに敷く（親は relative ＋ 大きさ確定済みであること）。
 * 未配置なら何も描かない。
 */
export function SlotFill({
  slot,
  className = "",
  decorative = false,
}: {
  slot: ImageSlotKey;
  className?: string;
  /** 文字を重ねる背景なら true（alt を空に） */
  decorative?: boolean;
}) {
  const s: ImageSlot = IMAGES[slot];
  const src = slotSrc(slot);
  if (!src) return null;
  return (
    <Image
      src={src}
      alt={decorative ? "" : s.alt}
      fill
      sizes={s.sizes}
      preload={s.preload ?? false}
      className={`${POS_CLASS} ${className}`}
      style={posVars(s)}
    />
  );
}

/**
 * 縦横比を固定した写真枠（レイアウトずれ防止）。未配置なら枠ごと出さない。
 * ratio を省略するとスロットの推奨サイズの比率。"" を渡すと className の aspect-* に任せる。
 */
export function SlotImage({
  slot,
  ratio,
  className = "",
}: {
  slot: ImageSlotKey;
  ratio?: string;
  className?: string;
}) {
  const s: ImageSlot = IMAGES[slot];
  if (!slotSrc(slot)) return null;
  return (
    <div
      className={`relative w-full overflow-hidden bg-navy/10 ${className}`}
      style={ratio === "" ? undefined : { aspectRatio: ratio ?? `${s.width} / ${s.height}` }}
    >
      <SlotFill slot={slot} />
    </div>
  );
}

/**
 * 写真つき見出しカード。画像が無いあいだは従来どおりのグラデーションカード。
 * 画像があるときは、文字が読めるよう濃紺〜ティールのグラデーションを重ねる。
 */
export function PhotoCard({
  slot,
  children,
  className = "",
}: {
  slot: ImageSlotKey;
  children: ReactNode;
  className?: string;
}) {
  const has = Boolean(slotSrc(slot));
  return (
    <div
      className={`relative isolate overflow-hidden rounded-2xl bg-ocean-gradient p-6 text-foam ${
        has ? "flex min-h-52 flex-col justify-end sm:min-h-60" : ""
      } ${className}`}
    >
      {has ? (
        <>
          <SlotFill slot={slot} decorative className="-z-20" />
          <div
            aria-hidden="true"
            className="absolute inset-0 -z-10 bg-linear-to-t from-navy/90 via-navy/60 to-navy/30"
          />
        </>
      ) : null}
      {children}
    </div>
  );
}
