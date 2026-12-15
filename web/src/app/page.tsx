import { Icon } from "@/components/icons";
import { AdBanner } from "@/components/ads/ad-banner";
import Link from "next/link";
import { Suspense } from "react";
import { TodayIwasawa, TodayIwasawaSkeleton } from "@/components/home/today-iwasawa";
import { FavoriteSpots } from "@/components/spots/favorite-spots";
import { Brand } from "@/components/brand";
import { SiteFooter } from "@/components/site-footer";
import { MAIN_NAV } from "@/lib/nav";
import { SITE } from "@/lib/site";
import { SlotFill, SlotImage } from "@/components/site-image";
import { slotSrc } from "@/lib/images";
import type { ImageSlotKey } from "@/lib/images";

// 「今日の岩沢」を10分ごとに更新
export const revalidate = 600;

const SERVICES: { title: string; desc: string; slot: ImageSlotKey }[] = [
  { title: "オンラインスクール", desc: "海に入る前の不安を、家で解消。", slot: "service-learn" },
  { title: "ギアレンタル", desc: "ボードもウェットも、手ぶらで。", slot: "service-rent" },
  { title: "移動サポート", desc: "駅・ICから海まで、来やすく。", slot: "service-access" },
  { title: "ローカルガイド", desc: "その日の海を、地元の目線で。", slot: "service-guide" },
];

export default function Home() {
  return (
    <div className="flex min-h-screen flex-col">
      {/* ヘッダー */}
      <header className="mx-auto flex w-full max-w-5xl items-center justify-between gap-3 px-6 py-4">
        <Brand />
        <nav className="flex items-center gap-3 text-sm">
          {MAIN_NAV.map((l) => (
            <Link key={l.href} href={l.href} className="hidden text-navy/70 hover:text-ocean lg:inline">
              {l.label}
            </Link>
          ))}
          <Link href="/login" className="text-navy/70 hover:text-ocean">
            ログイン
          </Link>
          <Link
            href="/signup"
            className="rounded-lg bg-ocean px-4 py-2 font-medium text-foam transition hover:bg-navy"
          >
            仲間になる
          </Link>
        </nav>
      </header>

      {/* Hero */}
      <section className="bg-ocean-gradient relative isolate flex min-h-[34rem] flex-1 flex-col items-center justify-center overflow-hidden px-6 py-24 text-center text-foam">
        {/* 写真：/images/home/hero.jpg（未配置のあいだは /hero.png）。src/lib/images.ts の home-hero */}
        <SlotFill slot="home-hero" decorative className="-z-20" />
        <div
          aria-hidden="true"
          className="absolute inset-0 -z-10"
          style={{
            background:
              "linear-gradient(180deg, rgba(11,37,64,0.55) 0%, rgba(11,37,64,0.38) 45%, rgba(10,95,156,0.30) 75%, rgba(11,37,64,0.55) 100%)",
          }}
        />
        <p className="text-sm font-medium tracking-[0.4em] text-foam/90 [text-shadow:0_1px_8px_rgba(11,37,64,0.6)]">{SITE.name}</p>
        <h1 className="mt-6 text-4xl font-semibold leading-tight [text-shadow:0_2px_18px_rgba(11,37,64,0.55)] md:text-6xl">
          {SITE.tagline}
        </h1>
        <p className="mt-6 max-w-md text-sand [text-shadow:0_1px_10px_rgba(11,37,64,0.7)]">
          初めてでも、また来たくなる海へ。
          {SITE.region.beach}で、学んで・借りて・つながる。
        </p>
        <div className="mt-10 flex gap-3">
          <Link
            href="/signup"
            className="rounded-full bg-teal px-6 py-3 font-medium text-navy transition hover:bg-foam"
          >
            仲間になる
          </Link>
          <Link
            href="/start"
            className="rounded-full border border-foam/40 px-6 py-3 font-medium text-foam transition hover:border-foam"
          >
            はじめての方へ
          </Link>
        </div>
      </section>

      {/* 今日の岩沢（波・風・潮・警報） */}
      <section className="relative z-[1] -mt-10 px-4 sm:px-6">
        <div className="mx-auto max-w-3xl">
          <Suspense fallback={<TodayIwasawaSkeleton />}>
            <TodayIwasawa />
          </Suspense>
          <FavoriteSpots className="mt-4" />
        </div>
      </section>

      {/* 4サービス */}
      <section className="bg-foam px-6 py-16">
        <div className="mx-auto max-w-4xl">
          <h2 className="text-center text-xl font-semibold text-navy">
            学べる / 借りられる / 移動できる / 案内される
          </h2>
          <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {SERVICES.map((s) => (
              <div
                key={s.title}
                className="overflow-hidden rounded-2xl border border-navy/10 bg-white shadow-sm"
              >
                <SlotImage slot={s.slot} ratio="3 / 2" />
                <div className="p-5">
                  <h3 className="font-semibold text-ocean">{s.title}</h3>
                  <p className="mt-2 text-sm text-navy/60">{s.desc}</p>
                </div>
              </div>
            ))}
          </div>
          <div className="mt-10 flex flex-wrap justify-center gap-3 text-sm">
            <Link
              href="/instructors"
              className="rounded-full border border-ocean/30 px-5 py-2 font-medium text-ocean transition hover:bg-ocean hover:text-foam"
            >
              サーフィンスクール
            </Link>
            <Link
              href="/community"
              className="rounded-full border border-ocean/30 px-5 py-2 font-medium text-ocean transition hover:bg-ocean hover:text-foam"
            >
              コミュニティを見る
            </Link>
            <Link
              href="/courses"
              className="rounded-full border border-ocean/30 px-5 py-2 font-medium text-ocean transition hover:bg-ocean hover:text-foam"
            >
              オンライン講座
            </Link>
            <Link
              href="/skills"
              className="rounded-full border border-ocean/30 px-5 py-2 font-medium text-ocean transition hover:bg-ocean hover:text-foam"
            >
              スキル掲示板
            </Link>
            <Link
              href="/waves"
              className="rounded-full border border-teal/40 px-5 py-2 font-medium text-teal transition hover:bg-teal hover:text-navy"
            >
              <Icon name="wave" size={18} className="mr-1.5" />
              今日の波情報
            </Link>
            <Link
              href="/spots"
              className="rounded-full border border-ocean/30 px-5 py-2 font-medium text-ocean transition hover:bg-ocean hover:text-foam"
            >
              <Icon name="map" size={18} className="mr-1.5" />
              全国サーフポイント
            </Link>
            <Link
              href="/partners"
              className="rounded-full border border-ocean/30 px-5 py-2 font-medium text-ocean transition hover:bg-ocean hover:text-foam"
            >
              <Icon name="car" size={18} className="mr-1.5" />
              周辺ガイド
            </Link>
          </div>
          <div className="mt-8 rounded-2xl border border-teal/30 bg-teal/5 p-5 text-center">
            <p className="text-sm font-semibold text-navy">
              <Icon name="lifebuoy" size={18} className="mr-1.5 text-teal" />
              海に入る前に、ルールとマナーを。
            </p>
            <p className="mt-1 text-xs text-navy/60">
              道具を揃えて終わり、ではなく——知って、プロに習って、海に入る。
            </p>
            <Link
              href="/rules"
              className="mt-3 inline-block rounded-full bg-navy px-5 py-2 text-sm font-medium text-foam transition hover:bg-ocean"
            >
              海のルールを学ぶ →
            </Link>
          </div>
        </div>
      </section>

      {/* スポンサー広告 */}
      <section className="bg-foam px-6 pb-12">
        <AdBanner placement="top" className="mx-auto max-w-3xl" />
      </section>

      {/* サーフィンスクール（プロ講師）*/}
      <section className="bg-ocean-gradient relative isolate overflow-hidden px-6 py-16 text-foam">
        <SlotFill slot="home-school" decorative className="-z-20" />
        {/* 写真があるときだけ、文字が読めるよう濃紺を重ねる */}
        {slotSrc("home-school") ? (
          <div aria-hidden="true" className="absolute inset-0 -z-10 bg-linear-to-b from-navy/80 via-deep/60 to-navy/85" />
        ) : null}
        <div className="mx-auto max-w-3xl text-center">
          <p className="text-xs tracking-[0.3em] text-teal">SURF SCHOOL</p>
          <h2 className="mt-3 text-2xl font-semibold">プロと、海へ。</h2>
          <p className="mt-3 text-sm text-sand/90">
            トッププロ・トップアマ・認定インストラクターが、
            初めての一本から丁寧にサポート。登録は無料、受講は月額制。
          </p>
          <div className="mt-8 flex flex-wrap justify-center gap-3 text-sm">
            <Link
              href="/instructors"
              className="rounded-full bg-teal px-6 py-2.5 font-medium text-navy transition hover:bg-foam"
            >
              講師を探す
            </Link>
            <Link
              href="/articles"
              className="rounded-full border border-foam/40 px-6 py-2.5 font-medium text-foam transition hover:border-foam"
            >
              プロのブログを読む
            </Link>
          </div>
        </div>
      </section>

      <SiteFooter />
    </div>
  );
}
