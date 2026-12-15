import { Icon, WeatherIcon } from "@/components/icons";
import Link from "next/link";
import {
  getWaveReport,
  waveSizeLabel,
  windLabel,
  compass,
  weatherLabel,
  vibe,
} from "@/lib/waves";
import { DEMO, demoWaveReport } from "@/lib/demo";
import { SITE } from "@/lib/site";

/** WV-01: コンパクトな波情報ウィジェット（フィード上部などに置く） */
export async function WaveWidget() {
  const report = (await getWaveReport()) ?? (DEMO ? demoWaveReport : null);

  if (!report) {
    return (
      <Link
        href="/waves"
        className="block rounded-2xl border border-navy/10 bg-white p-4 text-sm text-navy/60"
      >
        <Icon name="wave" size={16} className="mr-1 text-ocean" />
        波情報は現在取得できません。
        <span className="text-ocean"> 詳しく見る →</span>
      </Link>
    );
  }

  const { now } = report;
  const v = vibe(now);
  const w = weatherLabel(now.weatherCode);
  const tone =
    v.tone === "good"
      ? "border-teal/40 bg-teal/10"
      : v.tone === "ok"
        ? "border-ocean/30 bg-ocean/5"
        : "border-navy/10 bg-white";

  return (
    <Link
      href="/waves"
      className={`block rounded-2xl border p-4 transition hover:shadow-sm ${tone}`}
    >
      <div className="flex items-center justify-between">
        <div>
          <p className="text-xs text-navy/50">{SITE.region.beach}・いまの波</p>
          <p className="mt-0.5 text-lg font-semibold text-navy">
            {waveSizeLabel(now.waveHeight)}
            {now.waveHeight != null ? (
              <span className="ml-1 text-sm font-normal text-navy/50">
                ({now.waveHeight.toFixed(1)}m)
              </span>
            ) : null}
          </p>
        </div>
        <div className="text-right text-xs text-navy/60">
          <p className="flex items-center justify-end gap-1">
            <WeatherIcon code={now.weatherCode} size={15} className="text-ocean" />
            {w.text}
          </p>
          <p>風 {compass(now.windDirection)}・{windLabel(now.windSpeed)}</p>
          <p>
            {now.temperature != null ? `気温${Math.round(now.temperature)}℃` : ""}
            {now.waterTemp != null ? `・水温${Math.round(now.waterTemp)}℃` : ""}
          </p>
        </div>
      </div>
      <p className="mt-2 text-xs text-navy/70">{v.text}</p>
    </Link>
  );
}
