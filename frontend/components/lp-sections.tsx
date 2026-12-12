import Link from 'next/link';
import Image from 'next/image';
import Icon from './Icon';

// ── できること / できないこと・要相談 ──────────────────────────
export function CapabilityTable({ can, cannot }: { can: string[]; cannot: string[] }) {
  return (
    <div className="grid gap-5 md:grid-cols-2">
      <div className="rounded-2xl border border-emerald-200 bg-emerald-50/60 p-6">
        <div className="mb-4 flex items-center gap-2 text-emerald-700">
          <span className="grid h-7 w-7 place-items-center rounded-full bg-emerald-600 text-white"><Icon name="check" size={16} /></span>
          <h3 className="text-lg font-bold">できること</h3>
        </div>
        <ul className="space-y-2.5">
          {can.map((t) => (
            <li key={t} className="flex gap-2 text-sm text-gray-700">
              <span className="mt-0.5 shrink-0 text-emerald-600"><Icon name="check" size={18} /></span>{t}
            </li>
          ))}
        </ul>
      </div>
      <div className="rounded-2xl border border-gray-200 bg-gray-50 p-6">
        <div className="mb-4 flex items-center gap-2 text-gray-500">
          <span className="grid h-7 w-7 place-items-center rounded-full bg-gray-400 text-white"><Icon name="minus" size={16} /></span>
          <h3 className="text-lg font-bold">できないこと・要相談</h3>
        </div>
        <ul className="space-y-2.5">
          {cannot.map((t) => (
            <li key={t} className="flex gap-2 text-sm text-gray-600">
              <span className="mt-0.5 shrink-0 text-gray-400"><Icon name="cross" size={18} /></span>{t}
            </li>
          ))}
        </ul>
        <p className="mt-4 text-xs text-gray-400">※ できないこと・判断が必要なことは、担当者への転送や折り返しでご対応します（過大な約束はいたしません）。</p>
      </div>
    </div>
  );
}

// ── 比較図（バー＋○△×マトリクス）──────────────────────────
type Mark = '○' | '△' | '×';
const markColor: Record<Mark, string> = { '○': 'text-emerald-600', '△': 'text-amber-500', '×': 'text-gray-300' };
const COLS = ['AIオペレーター24', '電話代行（人手）', 'スタッフ採用', '自社対応（兼任）'];
const BARS: { label: string; pct: number; note: string; accent?: boolean }[] = [
  { label: 'AIオペレーター24', pct: 12, note: '月額 ¥3,980〜（税込）', accent: true },
  { label: '電話代行（人手）', pct: 45, note: '目安 月1〜3万円' },
  { label: 'スタッフ採用', pct: 100, note: '目安 月20万円〜（人件費）' },
];
const MATRIX: { label: string; marks: [Mark, Mark, Mark, Mark] }[] = [
  { label: '24時間対応', marks: ['○', '△', '×', '×'] },
  { label: '予約・折り返し受付', marks: ['○', '○', '○', '△'] },
  { label: '通話の要約・履歴', marks: ['○', '△', '△', '×'] },
  { label: '始めやすさ（月額）', marks: ['○', '△', '×', '○'] },
  { label: '導入スピード', marks: ['○', '△', '×', '○'] },
];

export function CompareDiagram() {
  return (
    <div className="grid gap-8 lg:grid-cols-2">
      {/* バーチャート（月額目安） */}
      <div className="rounded-2xl border bg-white p-6 shadow-sm">
        <h3 className="text-base font-bold text-gray-900">月額の目安（ざっくり比較）</h3>
        <div className="mt-6 space-y-4">
          {BARS.map((b) => (
            <div key={b.label}>
              <div className="mb-1 flex items-baseline justify-between text-sm">
                <span className={b.accent ? 'font-bold text-brand' : 'text-gray-600'}>{b.label}</span>
                <span className="text-xs text-gray-500">{b.note}</span>
              </div>
              <div className="h-3 w-full overflow-hidden rounded-full bg-gray-100">
                <div className={`h-full rounded-full ${b.accent ? 'bg-brand' : 'bg-gray-300'}`} style={{ width: `${b.pct}%` }} />
              </div>
            </div>
          ))}
        </div>
        <p className="mt-5 text-xs text-gray-400">※ 電話代行・採用の金額は一般的な相場をもとにした目安で、金額を保証するものではありません。各社の最新条件は公式をご確認ください。AIオペレーター24は基本料で、着信・通話は従量加算です。</p>
      </div>
      {/* ○△×マトリクス */}
      <div className="overflow-x-auto rounded-2xl border bg-white p-6 shadow-sm">
        <table className="w-full min-w-[460px] border-collapse text-sm">
          <thead>
            <tr className="border-b">
              <th className="p-2 text-left text-gray-400"></th>
              {COLS.map((c, i) => (
                <th key={c} className={`p-2 text-center text-xs ${i === 0 ? 'font-bold text-brand' : 'font-medium text-gray-500'}`}>{c}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {MATRIX.map((r) => (
              <tr key={r.label} className="border-b last:border-0">
                <td className="p-2 font-medium text-gray-700">{r.label}</td>
                {r.marks.map((m, i) => (
                  <td key={i} className={`p-2 text-center text-lg font-bold ${markColor[m]}`}>{m}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-3 text-xs text-gray-400">○＝対応しやすい／△＝条件により可・コスト高／×＝難しい（一般的な比較の目安）。</p>
      </div>
    </div>
  );
}

// ── 紹介動画（ポスター＋ネイティブcontrols。自動再生なし・ミュート）──
export function VideoSection({ poster, src = '/chatbot-avatar.mp4', title = '紹介動画', note }: { poster?: string; src?: string; title?: string; note?: string }) {
  return (
    <section className="mx-auto max-w-4xl px-6 py-16">
      <h2 className="flex items-center justify-center gap-2 text-center text-2xl font-bold">
        <span className="text-brand"><Icon name="play" size={22} /></span>{title}
      </h2>
      <div className="mt-8 overflow-hidden rounded-2xl border shadow-sm" style={{ borderColor: 'var(--brand-light)' }}>
        <video className="aspect-video h-full w-full bg-black object-cover" controls muted playsInline preload="none" poster={poster || undefined}>
          <source src={src} type="video/mp4" />
          お使いのブラウザは動画再生に対応していません。
        </video>
      </div>
      <p className="mt-3 text-center text-xs text-gray-400">{note ?? '※ サンプル動画です。正式な紹介動画に差し替え可能です。'}</p>
    </section>
  );
}

// ── CTAバナー（写真＋業種色グラデ＋訴求文）──────────────────
export function Banner({ image, title, sub, cta = '無料で相談する', href = '/contact' }: { image?: string; title: string; sub?: string; cta?: string; href?: string }) {
  return (
    <section className="mx-auto max-w-6xl px-6 py-8">
      <div className="relative overflow-hidden rounded-2xl shadow-md" style={!image ? { background: 'linear-gradient(90deg, var(--brand-dark), var(--brand))' } : undefined}>
        {image && <Image src={image} alt="" fill sizes="(max-width:1024px) 100vw, 1100px" className="object-cover" />}
        <div className="absolute inset-0" style={{ background: image ? 'linear-gradient(90deg, var(--brand-dark) 0%, rgba(0,0,0,.55) 60%, rgba(0,0,0,.2) 100%)' : 'transparent' }} />
        <div className="relative flex flex-col items-start gap-4 p-8 sm:flex-row sm:items-center sm:justify-between sm:p-10">
          <div className="text-white">
            <p className="text-xl font-bold drop-shadow sm:text-2xl">{title}</p>
            {sub && <p className="mt-1 text-sm text-white/90 drop-shadow">{sub}</p>}
          </div>
          <Link href={href} className="shrink-0 rounded-xl bg-white px-6 py-3 font-bold text-brand shadow-lg hover:bg-gray-100">{cta}</Link>
        </div>
      </div>
    </section>
  );
}

// ── 活用シーン＋事例枠（実データが無い間は「掲載準備中」）──────────
export function UseScenesAndCases({ name, scenes }: { name: string; scenes: string[] }) {
  return (
    <section className="bg-gray-50 py-16">
      <div className="mx-auto max-w-6xl px-6">
        <h2 className="text-center text-2xl font-bold">こんな現場で使えます</h2>
        <p className="mt-2 text-center text-sm text-gray-500">{name}での活用シーンの例です。</p>
        <div className="mt-8 grid gap-5 sm:grid-cols-3">
          {scenes.map((s, i) => (
            <div key={i} className="rounded-2xl border bg-white p-6 shadow-sm">
              <div className="grid h-9 w-9 place-items-center rounded-full text-white" style={{ background: 'var(--brand)' }}>
                <Icon name="sparkles" size={18} />
              </div>
              <p className="mt-3 text-sm leading-relaxed text-gray-700">{s}</p>
            </div>
          ))}
        </div>
        {/* 導入事例・お客様の声（実データ待ち） */}
        <div className="mt-10 rounded-2xl border border-dashed bg-white p-8 text-center">
          <h3 className="text-base font-bold text-gray-700">導入事例・お客様の声</h3>
          <p className="mt-2 text-sm text-gray-400">掲載準備中です（実際の導入先・ご感想を順次ご紹介予定）。</p>
        </div>
      </div>
    </section>
  );
}
