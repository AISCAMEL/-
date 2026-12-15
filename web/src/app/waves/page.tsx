import { PhotoCard } from "@/components/site-image";
import { Icon, WeatherIcon } from "@/components/icons";
import Link from "next/link";
import { Suspense } from "react";
import { AiWaveAdvice, AiWaveAdviceSkeleton } from "@/components/spots/ai-wave-advice";
import { JmaWarnings } from "@/components/spots/jma-warnings";
import { TideCard } from "@/components/spots/tide-card";
import type { Metadata } from "next";
import { CommunityHeader } from "@/components/community/community-header";
import { createClient } from "@/lib/supabase/server";
import {
  getWaveReport,
  waveSizeLabel,
  windLabel,
  compass,
  weatherLabel,
  wetsuitHint,
  vibe,
  hhmm,
  type WaveHour,
} from "@/lib/waves";
import { DEMO, demoWaveReport, demoLocalWaves } from "@/lib/demo";
import { AdBanner } from "@/components/ads/ad-banner";
import { SITE } from "@/lib/site";

export const metadata: Metadata = {
  title: "波情報",
  description: `${SITE.region.beach}の天気・波・風・水温と、ローカルの声。`,
};

type LocalWave = {
  id: string;
  body: string;
  created_at: string;
  author: { display_name: string | null } | null;
};

function dayLabel(iso: string) {
  const d = new Date(iso);
  return d.toLocaleDateString("ja-JP", { month: "numeric", day: "numeric", weekday: "short" });
}

export default async function WavesPage() {
  // デモ環境でも実際の予報を優先し、取得できない時だけサンプルを表示
  const report = (await getWaveReport()) ?? (DEMO ? demoWaveReport : null);

  let localWaves: LocalWave[] = [];
  if (DEMO) {
    localWaves = demoLocalWaves.map((w) => ({
      id: w.id,
      body: w.body,
      created_at: "2026-06-16T00:00:00+09:00",
      author: { display_name: w.author },
    }));
  } else {
    const supabase = await createClient();
    const { data } = await supabase
      .from("posts")
      .select("id, body, created_at, author:members!posts_author_id_fkey(display_name)")
      .eq("status", "published")
      .eq("category", "waves")
      .order("created_at", { ascending: false })
      .limit(5);
    localWaves = (data ?? []) as unknown as LocalWave[];
  }

  const w = report ? weatherLabel(report.now.weatherCode) : null;

  return (
    <div className="min-h-screen bg-foam">
      <CommunityHeader />
      <main className="mx-auto max-w-3xl px-4 py-8">
        <PhotoCard slot="waves-hero">
          <p className="text-xs tracking-[0.3em] text-teal">WAVE REPORT</p>
          <h1 className="mt-2 text-2xl font-semibold">{SITE.region.beach}の波</h1>
          <p className="mt-1 text-sm text-sand/90">
            天気・波・水温（Open-Meteo）と、地元のひと言。「今日入れる？」に答えます。
          </p>
        </PhotoCard>

        {report ? (
          <>
            <section className="mt-6 rounded-2xl bg-ocean-gradient p-6 text-foam">
              <div className="flex items-start justify-between">
                <div>
                  <p className="text-sm text-sand/80">いまのコンディション</p>
                  <div className="mt-2 flex items-end gap-3">
                    <span className="text-3xl font-semibold">
                      {waveSizeLabel(report.now.waveHeight)}
                    </span>
                    {report.now.waveHeight != null ? (
                      <span className="text-sand/80">
                        {report.now.waveHeight.toFixed(1)}m
                        {report.now.wavePeriod != null
                          ? `・周期${report.now.wavePeriod.toFixed(0)}s`
                          : ""}
                      </span>
                    ) : null}
                  </div>
                </div>
                {w ? (
                  <div className="text-right">
                    <WeatherIcon code={report.now.weatherCode} size={36} className="ml-auto" />
                    <div className="text-xs text-sand/80">{w.text}</div>
                  </div>
                ) : null}
              </div>

              <div className="mt-4 grid grid-cols-4 gap-2 text-sm">
                <Stat label="うねり" value={compass(report.now.waveDirection)} />
                <Stat
                  label="風"
                  value={`${compass(report.now.windDirection)}・${windLabel(report.now.windSpeed)}`}
                />
                <Stat
                  label="気温"
                  value={report.now.temperature != null ? `${Math.round(report.now.temperature)}℃` : "—"}
                />
                <Stat
                  label="水温"
                  value={report.now.waterTemp != null ? `${Math.round(report.now.waterTemp)}℃` : "—"}
                />
              </div>

              <p className="mt-4 rounded-xl bg-white/10 px-4 py-2.5 text-sm">
                {vibe(report.now).text}
              </p>
              {report.now.waterTemp != null ? (
                <p className="mt-2 text-xs text-sand/80">
                  <Icon name="shirt" size={14} className="mr-1" />ウェット目安：{wetsuitHint(report.now.waterTemp)}
                </p>
              ) : null}
            </section>

            {/* 気象庁の警報・注意報 */}
            <div className="mt-6">
              <JmaWarnings spotIds={["iwasawa"]} />
            </div>

            {/* AI波解説（Claude） */}
            <div className="mt-6">
              <Suspense fallback={<AiWaveAdviceSkeleton />}>
                <AiWaveAdvice placeId="iwasawa" />
              </Suspense>
            </div>

            {/* 潮回り */}
            <div className="mt-6">
              <TideCard spotId="iwasawa" />
            </div>

            {report.today.length > 0 ? (
              <section className="mt-6">
                <h2 className="text-sm font-semibold text-navy/70">今日の波の推移</h2>
                <div className="mt-3 rounded-2xl border border-navy/10 bg-white p-4">
                  <WaveTrend hours={report.today} nowTime={report.now.time} />
                </div>
              </section>
            ) : null}

            <section className="mt-6">
              <h2 className="text-sm font-semibold text-navy/70">これからの数日</h2>
              <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
                {report.days.slice(0, 4).map((d, i) => {
                  const dw = weatherLabel(d.weatherCode);
                  return (
                    <div
                      key={d.date}
                      className={`rounded-2xl border bg-white p-4 text-center ${
                        i === 0 ? "border-ocean/40" : "border-navy/10"
                      }`}
                    >
                      <p className="text-xs text-navy/50">
                        {i === 0 ? "今日" : dayLabel(d.date)}
                      </p>
                      <WeatherIcon code={d.weatherCode} size={30} label={dw.text} className="mx-auto mt-1 text-ocean" />
                      <p className="mt-1 text-sm font-semibold text-navy">
                        {waveSizeLabel(d.waveHeightMax)}
                      </p>
                      {d.waveHeightMax != null ? (
                        <p className="text-xs text-navy/50">最大 {d.waveHeightMax.toFixed(1)}m</p>
                      ) : null}
                      <div className="mt-2 space-y-0.5 text-[0.7rem] text-navy/50">
                        {d.tempMax != null ? (
                          <p className="flex items-center justify-center gap-1"><Icon name="thermometer" size={13} />{Math.round(d.tempMin ?? 0)}〜{Math.round(d.tempMax)}℃</p>
                        ) : null}
                        {d.precipProb != null ? <p className="flex items-center justify-center gap-1"><Icon name="umbrella" size={13} label="降水確率" />{d.precipProb}%</p> : null}
                        {d.windMax != null ? <p className="flex items-center justify-center gap-1"><Icon name="wind" size={13} />最大{Math.round(d.windMax)}km/h</p> : null}
                        {d.sunrise && d.sunset ? (
                          <p className="flex items-center justify-center gap-1"><Icon name="sunrise" size={13} label="日の出" />{hhmm(d.sunrise)}<Icon name="sunset" size={13} label="日の入り" className="ml-1" />{hhmm(d.sunset)}</p>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
              <p className="mt-2 text-right text-xs text-navy/40">
                データ：Open-Meteo（30分ごとに更新）
              </p>
            </section>
          </>
        ) : (
          <section className="mt-6 rounded-2xl border border-dashed border-navy/20 bg-white p-8 text-center text-sm text-navy/60">
            天気・波データを取得できませんでした（API制限などの可能性）。
            <br />
            下の「ローカルの声」を参考にしてください。
          </section>
        )}

        {/* スポンサー広告枠 */}
        <div className="mt-8">
          <AdBanner placement="waves" />
        </div>

        <section className="mt-10">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-navy/70">ローカルの声</h2>
            <Link href="/community?category=waves" className="text-xs text-ocean hover:underline">
              すべて見る →
            </Link>
          </div>
          <div className="mt-3 space-y-3">
            {localWaves.length === 0 ? (
              <p className="rounded-xl border border-navy/10 bg-white p-4 text-sm text-navy/50">
                まだローカルの投稿がありません。Local メンバーの「今日の雰囲気」をお待ちください🌊
              </p>
            ) : (
              localWaves.map((wv) => (
                <Link
                  key={wv.id}
                  href={`/community/posts/${wv.id}`}
                  className="block rounded-xl border border-navy/10 bg-white p-4 transition hover:border-ocean/40"
                >
                  <p className="line-clamp-2 text-sm text-navy/80">{wv.body}</p>
                  <p className="mt-2 text-xs text-navy/40">
                    {wv.author?.display_name ?? "Local"}
                  </p>
                </Link>
              ))
            )}
          </div>
        </section>
      </main>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl bg-white/10 px-2.5 py-2">
      <p className="text-[0.7rem] text-sand/70">{label}</p>
      <p className="mt-0.5 text-sm font-medium">{value}</p>
    </div>
  );
}

/** 今日の波高を、3時間ごとの簡易バーで表示 */
/** 今日の波高の推移をエリアチャート（SVG）で描く。デモ(3時間毎)でも実データ(毎時)でも見栄えする。 */
function WaveTrend({ hours, nowTime }: { hours: WaveHour[]; nowTime: string | null }) {
  const pts = hours
    .map((h) => ({ time: h.time, v: h.waveHeight }))
    .filter((p): p is { time: string; v: number } => p.v != null);

  if (pts.length < 2) {
    return (
      <p className="py-6 text-center text-xs text-navy/40">
        波高の推移データが取得できませんでした。
      </p>
    );
  }

  const W = 640;
  const H = 180;
  const padX = 16;
  const padTop = 26;
  const padBottom = 24;
  const innerW = W - padX * 2;
  const innerH = H - padTop - padBottom;
  const n = pts.length;
  const vMax = Math.max(0.6, ...pts.map((p) => p.v)) * 1.18;
  const x = (i: number) => padX + (innerW * i) / (n - 1);
  const y = (v: number) => padTop + innerH * (1 - v / vMax);
  const baseline = padTop + innerH;

  const line = pts
    .map((p, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(p.v).toFixed(1)}`)
    .join(" ");
  const area = `${line} L${x(n - 1).toFixed(1)},${baseline} L${x(0).toFixed(1)},${baseline} Z`;

  // ピーク（最大波高）と現在時刻に最も近い点
  let peak = 0;
  pts.forEach((p, i) => {
    if (p.v > pts[peak].v) peak = i;
  });
  const target = nowTime ? nowTime.slice(0, 13) : null;
  const cur = target ? pts.findIndex((p) => p.time.slice(0, 13) === target) : -1;

  // 時刻の目盛り（最大5つ）
  const tickCount = Math.min(5, n);
  const tickIdx = Array.from({ length: tickCount }, (_, k) =>
    Math.round((k * (n - 1)) / (tickCount - 1)),
  );

  const peakAnchor = peak === 0 ? "start" : peak === n - 1 ? "end" : "middle";

  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{ height: "auto" }} role="img" aria-label="今日の波高の推移">
      <defs>
        <linearGradient id="waveFill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#0e8ac7" stopOpacity="0.28" />
          <stop offset="100%" stopColor="#0e8ac7" stopOpacity="0" />
        </linearGradient>
      </defs>

      <line x1={padX} y1={baseline} x2={W - padX} y2={baseline} stroke="#0B2540" strokeOpacity="0.08" />
      <path d={area} fill="url(#waveFill)" />
      <path
        d={line}
        fill="none"
        stroke="#0e8ac7"
        strokeWidth="2.5"
        strokeLinejoin="round"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />

      {pts.map((p, i) => (
        <circle
          key={p.time}
          cx={x(i)}
          cy={y(p.v)}
          r={i === cur ? 4.5 : 3}
          fill={i === cur ? "#14c6a6" : "#0e8ac7"}
          stroke="#fff"
          strokeWidth="1.5"
        >
          <title>{`${hhmm(p.time)}　${p.v.toFixed(1)}m`}</title>
        </circle>
      ))}

      <text
        x={x(peak)}
        y={y(pts[peak].v) - 9}
        textAnchor={peakAnchor}
        fontSize="12"
        fontWeight="600"
        fill="#0B2540"
      >
        最大 {pts[peak].v.toFixed(1)}m
      </text>

      {tickIdx.map((i) => (
        <text key={i} x={x(i)} y={H - 7} textAnchor="middle" fontSize="11" fill="#0B2540" fillOpacity="0.45">
          {hhmm(pts[i].time).slice(0, 2)}時
        </text>
      ))}
    </svg>
  );
}
