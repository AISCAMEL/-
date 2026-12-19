import type { FastifyInstance } from 'fastify';
import { config } from '../config.js';
import { accessKeyMatches } from '../util/accessKey.js';
import {
  USD_JPY, COST_USD_PER_MIN, billableMinutes, aiCostJpy, transferAddCostJpy, planDef,
} from './rates.js';
import { getUsageSummary } from '../db/queries.js';

// 閲覧キー。当社(アイズ)用＝原価・利益も見える。クライアント用＝売価のみ。
// 未設定（空）のときは誰も admin 表示にならない（以前は空のキーで admin 表示になり得た）。
function adminKey(): string { return (process.env.COST_VIEW_KEY ?? '').trim() || config.twilio.staffPin; }
function clientKey(): string | null { return process.env.CLIENT_VIEW_KEY ?? null; }

// 音声合成(ElevenLabs)・音声認識(STT)の概算原価（USD/分）。環境変数で調整可。
const RATE_TTS = Number(process.env.RATE_TTS ?? 0.07);
const RATE_STT = Number(process.env.RATE_STT ?? 0.02);

function round2(n: number): number { return Math.round(n * 100) / 100; }

// 1通話の当社原価（仕切り・円）。Twilio通話 + AI + 音声合成/認識 + 転送分。
function callCostJpy(durationSec: number | null | undefined, transferred: boolean): { min: number; jpy: number } {
  const min = billableMinutes(durationSec);
  if (min === 0) return { min: 0, jpy: 0 };
  let jpy = aiCostJpy(min); // relay + inbound + llm
  jpy += round2(min * (RATE_TTS + RATE_STT) * USD_JPY); // 音声合成 + 音声認識
  if (transferred) jpy += transferAddCostJpy(min);
  return { min, jpy: round2(jpy) };
}

function jstYmd(d: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

interface CallRow {
  started_at: string | null; from_number: string | null; duration_sec: number | null;
  transferred_to: string | null; status: string | null; summary: string | null;
}

export async function registerCostRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/costs', async (req, reply) => {
    const q = (req.query ?? {}) as Record<string, string>;
    const key = String(q.key ?? '');
    const ck = clientKey();
    const view: 'admin' | 'client' | null = accessKeyMatches(key, adminKey(), 4) ? 'admin'
      : (accessKeyMatches(key, ck, 4) ? 'client' : null);
    if (!view) return reply.code(401).send({ ok: false, message: 'キーが違います。' });

    const tenantId = config.demoTenantId;
    // 今月の請求サマリ（売価=毎月の利用料／原価／利益）。
    const summary = await getUsageSummary(tenantId).catch(() => null) as any;
    const plan = planDef(summary?.plan?.key);

    // 直近通話（一覧＋今日分の集計）。
    const { query } = await import('../db/index.js');
    const rows = await query<CallRow>(
      `select started_at, from_number, duration_sec, transferred_to, status, summary
         from calls where tenant_id = $1 order by started_at desc nulls last limit 500`,
      [tenantId],
    ).catch(() => [] as CallRow[]);

    const todayYmd = jstYmd(new Date());
    const today = { calls: 0, min: 0, cost: 0, client: 0 };
    const recent: Array<Record<string, unknown>> = [];
    for (const r of rows) {
      const transferred = Boolean(r.transferred_to);
      const { min, jpy: cost } = callCostJpy(r.duration_sec, transferred);
      // 1通話のクライアント売価（変動分）＝着信対応料 + 通話料（基本料は月額で別）。
      const clientCall = plan.perCallJpy + min * plan.overageJpyPerMin;
      const ymd = r.started_at ? jstYmd(new Date(r.started_at)) : '';
      if (ymd === todayYmd) { today.calls++; today.min += min; today.cost += cost; today.client += clientCall; }
      if (recent.length < 60) {
        const row: Record<string, unknown> = {
          at: r.started_at, from: r.from_number, sec: r.duration_sec ?? 0, min,
          client_jpy: round2(clientCall), summary: (r.summary ?? '').slice(0, 40), transferred,
        };
        if (view === 'admin') row.cost_jpy = cost;
        recent.push(row);
      }
    }

    // 月次（権威値は getUsageSummary、取得不可なら recent から簡易計算）。
    const monthClient = summary?.revenue_jpy ?? (plan.baseJpy /* fallback */);
    const monthCost = summary?.cost?.total_jpy ?? 0;
    const resp: Record<string, unknown> = {
      ok: true, view, usd_jpy: USD_JPY,
      plan: { key: summary?.plan?.key ?? 'starter', label: plan.label, base_jpy: plan.baseJpy, per_call_jpy: plan.perCallJpy, overage_jpy_per_min: plan.overageJpyPerMin },
      month: {
        label: summary?.month ?? todayYmd.slice(0, 7),
        calls: summary?.calls ?? 0,
        minutes: summary?.billable_minutes ?? 0,
        client_jpy: monthClient,                         // 毎月の利用料（クライアント請求）
        breakdown: {
          base_jpy: plan.baseJpy,                        // 基本料（月額）
          call_charge_jpy: summary?.call_charge_jpy ?? 0, // 着信対応料
          minute_charge_jpy: summary?.minute_charge_jpy ?? 0, // 通話料
        },
      },
      today: { calls: today.calls, minutes: today.min, client_jpy: round2(today.client) },
      recent,
      generated_at: new Date().toISOString(),
    };
    // 当社(アイズ)用のみ：仕切り(原価)と利益を付与。
    if (view === 'admin') {
      (resp.month as any).cost_jpy = monthCost;
      (resp.month as any).margin_jpy = summary?.margin_jpy ?? round2(monthClient - monthCost);
      (resp.month as any).margin_rate = summary?.margin_rate ?? 0;
      (resp.today as any).cost_jpy = round2(today.cost);
      resp.rates = { relay: COST_USD_PER_MIN.relay, inbound: COST_USD_PER_MIN.inbound, llm: COST_USD_PER_MIN.llm, tts: RATE_TTS, stt: RATE_STT };
    }
    return reply.send(resp);
  });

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
  :root{--bg:#0f1115;--card:#1b1f27;--fg:#f4f6fb;--mut:#9aa3b2;--line:#2a2f3a;--accent:#2f6fed;--ok:#1f9d57;--gold:#c9972b;}
  @media (prefers-color-scheme: light){:root{--bg:#f3f5f9;--card:#fff;--fg:#111418;--mut:#5a6473;--line:#e2e6ee;}}
  *{box-sizing:border-box;-webkit-tap-highlight-color:transparent;}
  body{margin:0;background:var(--bg);color:var(--fg);font-family:system-ui,-apple-system,"Hiragino Kaku Gothic ProN","Noto Sans JP",sans-serif;display:flex;justify-content:center;}
  .wrap{width:100%;max-width:760px;padding:16px;}
  h1{font-size:18px;margin:8px 0 2px;}
  .sub{color:var(--mut);font-size:12px;margin:0 0 14px;line-height:1.6;}
  .card{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:16px;margin-bottom:14px;}
  label{font-size:12px;color:var(--mut);display:block;margin-bottom:6px;}
  input{width:100%;font-size:18px;padding:12px 14px;border-radius:12px;border:1px solid var(--line);background:transparent;color:var(--fg);}
  .btn{width:100%;font-size:16px;font-weight:700;padding:14px;border-radius:12px;border:none;cursor:pointer;color:#fff;background:var(--accent);margin-top:12px;}
  .hero{background:linear-gradient(135deg,#2f6fed22,#1f9d5722);border:1px solid var(--line);border-radius:16px;padding:18px;margin-bottom:14px;}
  .hero .lbl{font-size:13px;color:var(--mut);}
  .hero .yen{font-size:34px;font-weight:800;margin:4px 0;font-variant-numeric:tabular-nums;}
  .hero .plan{font-size:12px;color:var(--mut);}
  .bd{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:12px;}
  .bd .b{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:8px;text-align:center;}
  .bd .b .k{font-size:10px;color:var(--mut);} .bd .b .v{font-size:15px;font-weight:700;font-variant-numeric:tabular-nums;}
  .tiles{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-bottom:14px;}
  .tile{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:12px;text-align:center;}
  .tile .lbl{font-size:11px;color:var(--mut);} .tile .yen{font-size:19px;font-weight:800;margin-top:4px;font-variant-numeric:tabular-nums;}
  .tile.gold .yen{color:var(--gold);} .tile.ok .yen{color:var(--ok);}
  table{width:100%;border-collapse:collapse;font-size:13px;}
  th,td{padding:8px 6px;border-bottom:1px solid var(--line);text-align:left;}
  th{color:var(--mut);font-weight:600;font-size:11px;}
  td.num,th.num{text-align:right;font-variant-numeric:tabular-nums;}
  .err{color:#d6433b;font-size:13px;margin-top:8px;min-height:18px;}
  .note{font-size:11px;color:var(--mut);line-height:1.7;margin-top:10px;}
  .hidden{display:none;}
  .row-top{display:flex;align-items:center;gap:8px;margin-bottom:10px;}
  .row-top .grow{flex:1;} .refresh{background:transparent;color:var(--mut);border:1px solid var(--line);border-radius:10px;padding:8px 12px;font-size:12px;cursor:pointer;}
  .badge{display:inline-block;font-size:11px;padding:2px 8px;border-radius:999px;border:1px solid var(--line);color:var(--mut);}
</style>
</head>
<body>
<div class="wrap">
  <h1>💴 BUYMO 料金ダッシュボード</h1>
  <p class="sub">毎月の利用料を自動で集計します。</p>

  <div class="card" id="gate">
    <label>閲覧キー</label>
    <input id="key" type="password" placeholder="キーを入力" autocomplete="off" />
    <button class="btn" id="go">表示する</button>
    <div class="err" id="gerr"></div>
    <div class="note">当社用キー＝原価・利益も表示／クライアント用キー＝利用料のみ表示。</div>
  </div>

  <div id="main" class="hidden">
    <div class="row-top">
      <div class="grow"><span class="badge" id="viewbadge"></span> <span class="sub" id="genat" style="margin:0"></span></div>
      <button class="refresh" id="reload">更新</button>
    </div>

    <div class="hero">
      <div class="lbl">今月の利用料（<span id="mlabel"></span>）</div>
      <div class="yen" id="monthClient">¥0</div>
      <div class="plan" id="planline"></div>
      <div class="bd">
        <div class="b"><div class="k">基本料</div><div class="v" id="b_base">¥0</div></div>
        <div class="b"><div class="k">着信対応料</div><div class="v" id="b_call">¥0</div></div>
        <div class="b"><div class="k">通話料</div><div class="v" id="b_min">¥0</div></div>
      </div>
    </div>

    <div class="tiles" id="adminTiles">
      <div class="tile"><div class="lbl">今月の利用料（売価）</div><div class="yen ok" id="a_rev">¥0</div></div>
      <div class="tile gold"><div class="lbl">当社原価（仕切り）</div><div class="yen" id="a_cost">¥0</div></div>
      <div class="tile ok"><div class="lbl">利益</div><div class="yen" id="a_margin">¥0</div></div>
    </div>

    <div class="card">
      <div class="sub" style="margin:0 0 8px">今日：<b id="today_client">¥0</b> <span id="today_det"></span></div>
      <table>
        <thead><tr><th>日時</th><th>相手</th><th class="num">秒</th><th class="num" id="th_client">売価</th><th class="num hidden" id="th_cost">原価</th></tr></thead>
        <tbody id="rows"></tbody>
      </table>
      <div class="note" id="foot"></div>
    </div>
  </div>
</div>
<script>
(function(){
  var $=function(i){return document.getElementById(i);};
  try{var k=localStorage.getItem('buymo_cost_key'); if(k) $('key').value=k;}catch(_){}
  function yen(n){return '¥'+Math.round(n||0).toLocaleString('ja-JP');}
  function fmtAt(s){if(!s)return '-';return new Intl.DateTimeFormat('ja-JP',{timeZone:'Asia/Tokyo',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}).format(new Date(s));}
  function mask(p){if(!p)return '不明';p=String(p);return p.length>6?p.slice(0,p.length-4).replace(/./g,'*')+p.slice(-4):p;}
  async function load(){
    var key=$('key').value.trim(); if(!key){$('gerr').textContent='キーを入力してください';return;}
    $('gerr').textContent='';
    try{
      var r=await fetch('/api/costs?key='+encodeURIComponent(key)); var d=await r.json();
      if(!r.ok||!d.ok){$('gerr').textContent=(d&&d.message)||'取得に失敗しました';return;}
      try{localStorage.setItem('buymo_cost_key',key);}catch(_){}
      $('gate').classList.add('hidden'); $('main').classList.remove('hidden');
      var admin=d.view==='admin';
      $('viewbadge').textContent=admin?'当社用（原価・利益込み）':'クライアント表示';
      $('mlabel').textContent=d.month.label;
      $('monthClient').textContent=yen(d.month.client_jpy);
      $('planline').textContent=d.plan.label+'（基本料 '+yen(d.plan.base_jpy)+'/月 ＋ 着信 '+yen(d.plan.per_call_jpy)+'/件 ＋ 通話 '+yen(d.plan.overage_jpy_per_min)+'/分）　今月 '+d.month.calls+'件 / '+d.month.minutes+'分';
      $('b_base').textContent=yen(d.month.breakdown.base_jpy);
      $('b_call').textContent=yen(d.month.breakdown.call_charge_jpy);
      $('b_min').textContent=yen(d.month.breakdown.minute_charge_jpy);
      // 当社用のみ：原価・利益
      if(admin){
        $('adminTiles').classList.remove('hidden');
        $('a_rev').textContent=yen(d.month.client_jpy);
        $('a_cost').textContent=yen(d.month.cost_jpy);
        $('a_margin').textContent=yen(d.month.margin_jpy)+(d.month.margin_rate!=null?'（'+d.month.margin_rate+'%）':'');
        $('th_cost').classList.remove('hidden');
      } else { $('adminTiles').classList.add('hidden'); $('th_cost').classList.add('hidden'); }
      $('today_client').textContent=yen(d.today.client_jpy);
      $('today_det').textContent='（'+d.today.calls+'件 / '+d.today.minutes+'分'+(admin&&d.today.cost_jpy!=null?'・原価'+yen(d.today.cost_jpy):'')+'）';
      var tb=$('rows'); tb.innerHTML='';
      (d.recent||[]).forEach(function(c){
        var tr=document.createElement('tr');
        var html='<td>'+fmtAt(c.at)+'</td><td>'+mask(c.from)+(c.transferred?' <span style="color:var(--accent)">転送</span>':'')+'</td><td class="num">'+c.sec+'</td><td class="num">'+yen(c.client_jpy)+'</td>';
        if(admin) html+='<td class="num">'+yen(c.cost_jpy)+'</td>';
        tr.innerHTML=html; tb.appendChild(tr);
      });
      $('genat').textContent='更新 '+fmtAt(d.generated_at);
      $('foot').textContent=admin
        ? '売価＝クライアント請求（毎月の利用料）。原価＝当社の仕切り（Twilio＋AI＋音声合成/認識の概算、1ドル='+d.usd_jpy+'円）。基本料は月額のため今日の欄には含めません。'
        : 'ご利用料金の概算です。確定額は請求書をご確認ください。';
    }catch(err){$('gerr').textContent='通信エラー: '+(err&&err.message||err);}
  }
  $('go').addEventListener('click',load);
  $('key').addEventListener('keydown',function(e){if(e.key==='Enter')load();});
  $('reload').addEventListener('click',load);
})();
</script>
</body>
</html>`;
}
