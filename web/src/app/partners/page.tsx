/* eslint-disable @next/next/no-img-element */
import { PhotoCard } from "@/components/site-image";
import { Icon, type IconName } from "@/components/icons";
import { AdBanner } from "@/components/ads/ad-banner";
import Link from "next/link";
import type { Metadata } from "next";
import {
  PARTNER_CATEGORIES,
  PARTNER_CATEGORY_LABEL,
  PARTNER_CATEGORY_ICON,
  PARTNER_CATEGORY_GRADIENT,
  isPartnerCategory,
} from "@/lib/partners";
import { DEMO, demoPartners, type DemoPartner } from "@/lib/demo";
import { SITE } from "@/lib/site";

export const metadata: Metadata = {
  title: "周辺ガイド｜レンタカー・宿泊・食べる",
  description:
    "海の一日を、まちごと楽しむ。岩沢海岸周辺のレンタカー・宿泊・食べるところと提携。掲載は無料です。",
};

type Props = { searchParams: Promise<{ category?: string }> };

export default async function PartnersPage({ searchParams }: Props) {
  const { category } = await searchParams;
  const active = category && isPartnerCategory(category) ? category : null;

  // 提携事業者のサンプルはデモモードのときだけ表示する（本番に架空の店舗を出さない）。
  // 本番の掲載店は、掲載申込（/partners/business）を受けて運営が追加する。将来は partners テーブル。
  const source: DemoPartner[] = DEMO ? demoPartners : [];
  const partners = active ? source.filter((p) => p.category === active) : source;

  return (
    <main className="mx-auto max-w-3xl px-4 py-8">
      {/* Hero */}
      <PhotoCard slot="partners-hero">
        <p className="text-xs tracking-[0.3em] text-teal">IWASAWA AREA GUIDE</p>
        <h1 className="mt-2 text-2xl font-semibold">岩沢海岸 周辺ガイド</h1>
        <p className="mt-1 text-sm text-sand/90">
          泊まる・借りる・食べる。海の一日を、まちごと楽しむ。
        </p>
      </PhotoCard>

      {/* 事業者向け導線（掲載無料） */}
      <Link
        href="/partners/business"
        className="mt-4 flex items-center justify-between rounded-2xl border border-teal/30 bg-teal/10 px-5 py-4 transition hover:bg-teal/20"
      >
        <div>
          <p className="text-sm font-semibold text-navy">
            事業者の方へ：掲載は<span className="text-ocean">無料</span>です。
          </p>
          <p className="mt-0.5 text-xs text-navy/60">
            レンタカー・宿泊・飲食店の方は、こちらから無料で掲載を申し込めます。
          </p>
        </div>
        <span className="shrink-0 text-teal">→</span>
      </Link>

      {/* 説明（会員特典） */}
      <p className="mt-4 rounded-xl border border-ocean/20 bg-white px-4 py-3 text-xs text-navy/60">
        <Icon name="info" size={14} className="mr-1 text-ocean" />
        {SITE.region.beach}周辺の提携スポットです。
        <span className="font-medium text-navy/80">会員はタイアップ特典</span>
        （割引やサービス）を受けられます。掲載内容・特典は各事業者の提供によるものです。
      </p>

      {/* スポンサー広告 */}
      <AdBanner placement="partners" className="mt-6" />

      {/* カテゴリ */}
      <nav className="mt-6 flex flex-wrap gap-2">
        <Chip label="すべて" href="/partners" active={!active} />
        {PARTNER_CATEGORIES.map((c) => (
          <Chip
            key={c.key}
            label={c.label}
            icon={c.icon}
            href={`/partners?category=${c.key}`}
            active={active === c.key}
          />
        ))}
      </nav>

      {/* 一覧 */}
      {partners.length > 0 ? (
        <div className="mt-6 grid gap-4 sm:grid-cols-2">
          {partners.map((p) => (
            <PartnerCard key={p.id} partner={p} />
          ))}
        </div>
      ) : (
        <div className="mt-6 rounded-2xl border-2 border-dashed border-teal/40 bg-white p-8 text-center">
          <p className="flex justify-center gap-3 text-teal">
            <Icon name="bed" size={28} />
            <Icon name="utensils" size={28} />
            <Icon name="car" size={28} />
          </p>
          <p className="mt-2 font-semibold text-navy">掲載店を募集中です</p>
          <p className="mt-1 text-sm text-navy/60">
            {SITE.region.beach}周辺のレンタカー・宿・飲食店の方は、無料で掲載できます。
          </p>
          <Link
            href="/partners/business"
            className="mt-4 inline-block rounded-full bg-ocean px-5 py-2 text-sm font-medium text-foam hover:bg-navy"
          >
            無料で掲載を申し込む
          </Link>
        </div>
      )}

      <p className="mt-8 text-center text-xs text-navy/40">
        情報は予告なく変更される場合があります。ご利用の際は各事業者に直接ご確認ください。
      </p>
    </main>
  );
}

function PartnerCard({ partner: p }: { partner: DemoPartner }) {
  return (
    <div className="flex flex-col overflow-hidden rounded-2xl border border-navy/10 bg-white shadow-sm transition hover:border-ocean/40">
      {/* ビジュアル（画像 or カテゴリ帯グラデ＋アイコン） */}
      <div
        className="relative flex aspect-[16/9] items-center justify-center"
        style={p.image_url ? undefined : { backgroundImage: PARTNER_CATEGORY_GRADIENT[p.category] }}
      >
        {p.image_url ? (
          <img src={p.image_url} alt={p.name} loading="lazy" decoding="async" className="h-full w-full object-cover" />
        ) : (
          <Icon name={PARTNER_CATEGORY_ICON[p.category]} size={56} strokeWidth={1.4} className="text-white drop-shadow-sm" />
        )}
        <span className="absolute left-3 top-3 rounded-full bg-white/85 px-2.5 py-0.5 text-[0.65rem] font-medium text-navy backdrop-blur">
          {PARTNER_CATEGORY_LABEL[p.category]}
        </span>
        {p.featured ? (
          <span className="absolute right-3 top-3 rounded-full bg-teal px-2.5 py-0.5 text-[0.65rem] font-semibold text-navy">
            おすすめ
          </span>
        ) : null}
      </div>

      <div className="flex flex-1 flex-col p-4">
        <p className="text-[0.7rem] text-ocean">{p.area}</p>
        <p className="mt-0.5 font-semibold text-navy">{p.name}</p>
        <p className="mt-0.5 text-sm text-navy/70">{p.tagline}</p>
        <p className="mt-2 text-xs leading-relaxed text-navy/60">{p.description}</p>

        {p.perk ? (
          <p className="mt-3 rounded-lg bg-teal/10 px-3 py-2 text-xs font-medium text-navy">
            <span className="mr-1 inline-flex items-center gap-1 text-teal">
              <Icon name="gift" size={14} />
              会員特典
            </span>
            {p.perk}
          </p>
        ) : null}

        <dl className="mt-3 space-y-1 text-[0.7rem] text-navy/50">
          {p.access ? (
            <div className="flex gap-1.5">
              <dt className="shrink-0"><Icon name="pin" size={14} label="アクセス" /></dt>
              <dd>{p.access}</dd>
            </div>
          ) : null}
          {p.hours ? (
            <div className="flex gap-1.5">
              <dt className="shrink-0"><Icon name="clock" size={14} label="営業時間" /></dt>
              <dd>{p.hours}</dd>
            </div>
          ) : null}
          {p.tel ? (
            <div className="flex gap-1.5">
              <dt className="shrink-0"><Icon name="phone" size={14} label="電話" /></dt>
              <dd>{p.tel}</dd>
            </div>
          ) : null}
        </dl>
      </div>
    </div>
  );
}

function Chip({
  label,
  href,
  active,
  icon,
}: {
  label: string;
  href: string;
  active: boolean;
  icon?: IconName;
}) {
  return (
    <Link
      href={href}
      className={`inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-sm transition ${
        active
          ? "border-ocean bg-ocean text-foam"
          : "border-navy/15 bg-white text-navy/70 hover:border-ocean"
      }`}
    >
      {icon ? <Icon name={icon} size={16} /> : null}
      {label}
    </Link>
  );
}
