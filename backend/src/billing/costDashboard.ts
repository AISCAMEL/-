import type { FastifyInstance } from 'fastify';
import { config } from '../config.js';
import {
  USD_JPY, COST_USD_PER_MIN, billableMinutes, aiCostJpy, transferAddCostJpy,
} from './rates.js';

// 画面アクセス用キー（未設定なら STAFF_PHONE_PIN、それも無ければ診断キー）。
function viewKey(): string {
  return process.env.COST_VIEW_KEY ?? config.twilio.staffPin ?? 'diag2026';
}

// 音声合成(ElevenLabs)・音声認識(Google STT)の概算原価（USD/分）。環境変数で調整可。
const RATE_TTS = Number(process.env.RATE_TTS ?? 0.07);
const RATE_STT = Number(process.env.RATE_STT ?? 0.02);

function round2(n: number): number { return Math.round(n * 100) / 100; }

// 1通話の概算原価（円）。内訳：Twilio通話(relay+着信) + AI + 音声合成/認識 + 転送分。
function callCostJpy(durationSec: number | null | undefined, transferred: boolean): { min: number; jpy: number } {
  const min = billableMinutes(durationSec);
  if (min === 0) return { min: 0, jpy: 0 };
  let jpy = aiCostJpy(min); // relay + inbound + llm
  jpy += round2(min * (RATE_TTS + RATE_STT) * USD_JPY); // 音声合成 + 音声認識
  if (transferred) jpy += transferAddCostJpy(min); // 転送した通話のみ
  return { min, jpy: round2(jpy) };
}

// JSTの YYYY-MM-DD / YYYY-MM を返す。
function jstYmd(d: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

interface CallRow {
  started_at: string | null;
  from_number: string | null;
  duration_sec: number | null;
  transferred_to: string | null;
  status: string | null;
  summary: string | null;
}

export async function registerCostRoutes(app: FastifyInstance): Promise<void> {
  // 料金データ（JSON）。画面がこれを取得して表示する。
  app.get('/api/costs', async (req, reply) => {
    const q = (req.query ?? {}) as Record<string, string>;
    if (String(q.key ?? '') !== viewKey()) {
      return reply.code(401).send({ ok: false, message: 'キーが違います。' });
    }
    const { query } = await import('../db/index.js');
    const rows = await query<CallRow>(
      `select started_at, from_number, duration_sec, transferred_to, status, summary
         from calls where tenant_id = $1 order by started_at desc nulls last limit 500`,
      [config.demoTenantId],
    ).catch(() => [] as CallRow[]);

    const todayYmd = jstYmd(new Date());
    const monthYm = todayYmd.slice(0, 7);
    const agg = {
      today: { calls: 0, min: 0, jpy: 0 },
      month: { calls: 0, min: 0, jpy: 0 },
      all: { calls: 0, min: 0, jpy: 0 },
    };
    const recent: Array<Record<string, unknown>> = [];
    for (const r of rows) {
      const transferred = Boolean(r.transferred_to);
      const { min, jpy } = callCostJpy(r.duration_sec, transferred);
      agg.all.calls++; agg.all.min += min; agg.all.jpy += jpy;
      const ymd = r.started_at ? jstYmd(new Date(r.started_at)) : '';
      if (ymd.slice(0, 7) === monthYm) { agg.month.calls++; agg.month.min += min; agg.month.jpy += jpy; }
      if (ymd === todayYmd) { agg.today.calls++; agg.today.min += min; agg.today.jpy += jpy; }
      if (recent.length < 60) {
        recent.push({
          at: r.started_at,
          from: r.from_number,
          sec: r.duration_sec ?? 0,
          min, jpy,
          transferred,
          summary: (r.summary ?? '').slice(0, 40),
        });
      }
    }
    for (const k of ['today', 'month', 'all'] as const) agg[k].jpy = round2(agg[k].jpy);
    return reply.send({ ok: true, usd_jpy: USD_JPY, rates: { relay: COST_USD_PER_MIN.relay, inbound: COST_USD_PER_MIN.inbound, llm: COST_USD_PER_MIN.llm, tts: RATE_TTS, stt: RATE_STT }, agg, recent, generated_at: new Date().toISOString() });
  });

  // 料金ダッシュボード画面。
  app.get('/staff/costs', async (_req, reply) => {
    reply.header('content-type', 'text/html; charset=utf-8');
    return reply.send(renderCostHtml());
  });
}

function renderCostHtml(): string {
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>BUYMO 料金ダッシュボード</title>
<style>
  :root { --bg:#0f1115; --card:#1b1f27; --fg:#f4f6fb; --mut:#9aa3b2; --line:#2a2f3a; --accent:#2f6fed; --ok:#1f9d57; }
  @media (prefers-color-scheme: light){ :root{ --bg:#f3f5f9; --card:#fff; --fg:#111418; --mut:#5a6473; --line:#e2e6ee; } }
  *{box-sizing:border-box;-webkit-tap-highlight-color:transparent;}
  body{margin:0;background:var(--bg);color:var(--fg);font-family:system-ui,-apple-system,"Hiragino Kaku Gothic ProN","Noto Sans JP",sans-serif;display:flex;justify-content:center;}
  .wrap{width:100%;max-width:720px;padding:16px;}
  h1{font-size:18px;margin:8px 0 2px;}
  .sub{color:var(--mut);font-size:12px;margin:0 0 14px;line-height:1.6;}
  .card{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:16px;margin-bottom:14px;}
  label{font-size:12px;color:var(--mut);display:block;margin-bottom:6px;}
  input{width:100%;font-size:18px;padding:12px 14px;border-radius:12px;border:1px solid var(--line);background:transparent;color:var(--fg);}
  .btn{width:100%;font-size:16px;font-weight:700;padding:14px;border-radius:12px;border:none;cursor:pointer;color:#fff;background:var(--accent);margin-top:12px;}
  .tiles{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;}
  .tile{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:14px;text-align:center;}
  .tile .lbl{font-size:12px;color:var(--mut);}
  .tile .yen{font-size:24px;font-weight:800;margin:6px 0 2px;font-variant-numeric:tabular-nums;}
  .tile .det{font-size:11px;color:var(--mut);}
  table{width:100%;border-collapse:collapse;font-size:13px;}
  th,td{padding:8px 6px;border-bottom:1px solid var(--line);text-align:left;}
  th{color:var(--mut);font-weight:600;font-size:11px;}
  td.num,th.num{text-align:right;font-variant-numeric:tabular-nums;}
  .err{color:#d6433b;font-size:13px;margin-top:8px;min-height:18px;}
  .note{font-size:11px;color:var(--mut);line-height:1.7;margin-top:10px;}
  .hidden{display:none;}
  .refresh{background:transparent;color:var(--mut);border:1px solid var(--line);border-radius:10px;padding:8px 12px;font-size:12px;cursor:pointer;}
  .row-top{display:flex;align-items:center;gap:8px;margin-bottom:10px;}
  .row-top .grow{flex:1;}
</style>
</head>
<body>
<div class="wrap">
  <h1>💴 BUYMO 料金ダッシュボード</h1>
  <p class="sub">電話1本ごとの概算コストを自動で記録・合計します（Twilio通話＋AI＋音声合成/認識の概算）。</p>

  <div class="card" id="gate">
    <label>閲覧キー</label>
    <input id="key" type="password" placeholder="キーを入力" autocomplete="off" />
    <button class="btn" id="go">表示する</button>
    <div class="err" id="gerr"></div>
    <div class="note">キーは管理者にご確認ください（STAFF_PHONE_PIN、または設定したCOST_VIEW_KEY）。</div>
  </div>

  <div id="main" class="hidden">
    <div class="row-top">
      <div class="grow sub" id="genat"></div>
      <button class="refresh" id="reload">更新</button>
    </div>
    <div class="tiles" style="margin-bottom:14px">
      <div class="tile"><div class="lbl">今日</div><div class="yen" id="t_today">¥0</div><div class="det" id="d_today">0件 / 0分</div></div>
      <div class="tile"><div class="lbl">今月</div><div class="yen" id="t_month">¥0</div><div class="det" id="d_month">0件 / 0分</div></div>
      <div class="tile"><div class="lbl">累計</div><div class="yen" id="t_all">¥0</div><div class="det" id="d_all">0件 / 0分</div></div>
    </div>
    <div class="card">
      <table>
        <thead><tr><th>日時</th><th>相手</th><th class="num">秒</th><th class="num">概算</th></tr></thead>
        <tbody id="rows"></tbody>
      </table>
      <div class="note" id="ratenote"></div>
    </div>
  </div>
</div>
<script>
(function(){
  var $=function(i){return document.getElementById(i);};
  try{var k=localStorage.getItem('buymo_cost_key'); if(k) $('key').value=k;}catch(_){}
  function fmtYen(n){ return '¥'+Math.round(n).toLocaleString('ja-JP'); }
  function fmtAt(s){ if(!s) return '-'; var d=new Date(s); return new Intl.DateTimeFormat('ja-JP',{timeZone:'Asia/Tokyo',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}).format(d); }
  function mask(p){ if(!p) return '不明'; p=String(p); return p.length>6? p.slice(0,p.length-4).replace(/./g,'*')+p.slice(-4): p; }
  async function load(){
    var key=$('key').value.trim(); if(!key){ $('gerr').textContent='キーを入力してください'; return; }
    $('gerr').textContent='';
    try{
      var r=await fetch('/api/costs?key='+encodeURIComponent(key));
      var d=await r.json();
      if(!r.ok||!d.ok){ $('gerr').textContent=(d&&d.message)||'取得に失敗しました'; return; }
      try{localStorage.setItem('buymo_cost_key',key);}catch(_){}
      $('gate').classList.add('hidden'); $('main').classList.remove('hidden');
      $('t_today').textContent=fmtYen(d.agg.today.jpy); $('d_today').textContent=d.agg.today.calls+'件 / '+d.agg.today.min+'分';
      $('t_month').textContent=fmtYen(d.agg.month.jpy); $('d_month').textContent=d.agg.month.calls+'件 / '+d.agg.month.min+'分';
      $('t_all').textContent=fmtYen(d.agg.all.jpy); $('d_all').textContent=d.agg.all.calls+'件 / '+d.agg.all.min+'分';
      var tb=$('rows'); tb.innerHTML='';
      (d.recent||[]).forEach(function(c){
        var tr=document.createElement('tr');
        tr.innerHTML='<td>'+fmtAt(c.at)+'</td><td>'+mask(c.from)+(c.transferred?' <span style="color:var(--accent)">転送</span>':'')+'</td><td class="num">'+c.sec+'</td><td class="num">'+fmtYen(c.jpy)+'</td>';
        tb.appendChild(tr);
      });
      $('genat').textContent='更新: '+fmtAt(d.generated_at)+'（1ドル='+d.usd_jpy+'円換算の概算）';
      $('ratenote').textContent='概算の内訳(1分あたり/USD): 通話relay '+d.rates.relay+' + 着信 '+d.rates.inbound+' + AI '+d.rates.llm+' + 音声合成 '+d.rates.tts+' + 音声認識 '+d.rates.stt+'。正確な請求は各サービス(Twilio/ElevenLabs/Anthropic)の管理画面でご確認ください。';
    }catch(err){ $('gerr').textContent='通信エラー: '+(err&&err.message||err); }
  }
  $('go').addEventListener('click',load);
  $('key').addEventListener('keydown',function(e){if(e.key==='Enter')load();});
  $('reload').addEventListener('click',load);
})();
</script>
</body>
</html>`;
}
