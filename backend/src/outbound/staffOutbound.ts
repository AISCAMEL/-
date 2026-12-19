import type { FastifyInstance } from 'fastify';
import { config } from '../config.js';
import {
  listContacts, createContacts, updateContact, deleteContact,
  contactStatusSummary, contactCategories, logActivity, listActivities,
  CONTACT_STATUS_LABEL,
} from './contacts.js';
import { createBridgeCall, toE164JP } from '../voice/staffPhone.js';

// 発信システムの閲覧キー（名簿は顧客情報のため保護）。
function staffKey(): string { return config.twilio.staffPin || process.env.COST_VIEW_KEY || 'diag2026'; }
function auth(q: Record<string, string>): boolean { return String(q.key ?? '') === staffKey(); }

// 貼り付けCSV/改行テキストを連絡先に変換。1行 = 名前,電話,会社,カテゴリ,メモ（電話だけでも可）。
function parseBulk(text: string): Array<Record<string, string>> {
  const out: Array<Record<string, string>> = [];
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const cols = line.split(/[,\t]/).map((s) => s.trim());
    // 電話番号っぽい列を自動検出（数字が多い列）。
    const phoneIdx = cols.findIndex((c) => (c.replace(/[^0-9]/g, '').length >= 10));
    const phone = phoneIdx >= 0 ? cols[phoneIdx] : '';
    const rest = cols.filter((_, i) => i !== phoneIdx);
    out.push({ name: rest[0] ?? '', phone_number: phone, company: rest[1] ?? '', category: rest[2] ?? '', note: rest[3] ?? '' });
  }
  return out;
}

export async function registerStaffOutboundRoutes(app: FastifyInstance): Promise<void> {
  // 合言葉が環境変数で未設定だと、公開リポジトリに載っている旧キーで開けてしまう。
  // 既存のスタッフ運用を止めないよう挙動は変えず、起動時に警告する。
  // 対処：Render の環境変数 STAFF_PHONE_PIN（または COST_VIEW_KEY）を設定すると旧キーは無効になる。
  if (!config.twilio.staffPin && !process.env.COST_VIEW_KEY) {
    app.log.warn('[security] STAFF_PHONE_PIN / COST_VIEW_KEY が未設定です。スタッフ画面が旧キーで開ける状態です。環境変数を設定してください。');
  }
  const tid = () => config.demoTenantId;

  // 名簿一覧（ステータス集計・カテゴリも）。
  app.get('/api/outbound/contacts', async (req, reply) => {
    const q = (req.query ?? {}) as Record<string, string>;
    if (!auth(q)) return reply.code(401).send({ ok: false, message: 'キーが違います。' });
    const [contacts, summary, categories] = await Promise.all([
      listContacts(tid(), { status: q.status || undefined, category: q.category || undefined, q: q.q || undefined }),
      contactStatusSummary(tid()),
      contactCategories(tid()),
    ]);
    return reply.send({ ok: true, contacts, summary, categories, status_labels: CONTACT_STATUS_LABEL, caller_tail: (config.twilio.callerId || '').slice(-4) });
  });

  // 連絡先の追加（1件 or 一括貼り付け）。
  app.post('/api/outbound/contacts', async (req, reply) => {
    const q = (req.query ?? {}) as Record<string, string>;
    if (!auth(q)) return reply.code(401).send({ ok: false, message: 'キーが違います。' });
    const body = (req.body ?? {}) as Record<string, unknown>;
    let items: Array<Record<string, string>> = [];
    if (typeof body.bulk === 'string' && body.bulk.trim()) items = parseBulk(body.bulk);
    else if (Array.isArray(body.items)) items = body.items as Array<Record<string, string>>;
    else if (body.name || body.phone_number || body.company) items = [body as Record<string, string>];
    if (!items.length) return reply.code(400).send({ ok: false, message: '追加する連絡先がありません。' });
    const created = await createContacts(tid(), items);
    return reply.send({ ok: true, created: created.length });
  });

  // 連絡先の更新（ステータス・メモ等）。
  app.patch('/api/outbound/contacts/:id', async (req, reply) => {
    const q = (req.query ?? {}) as Record<string, string>;
    if (!auth(q)) return reply.code(401).send({ ok: false, message: 'キーが違います。' });
    const id = (req.params as { id: string }).id;
    const row = await updateContact(tid(), id, (req.body ?? {}) as Record<string, unknown>);
    return row ? reply.send({ ok: true }) : reply.code(404).send({ ok: false, message: '見つかりません。' });
  });

  // 連絡先の削除。
  app.delete('/api/outbound/contacts/:id', async (req, reply) => {
    const q = (req.query ?? {}) as Record<string, string>;
    if (!auth(q)) return reply.code(401).send({ ok: false, message: 'キーが違います。' });
    const ok = await deleteContact(tid(), (req.params as { id: string }).id);
    return reply.send({ ok });
  });

  // 活動履歴（発信・メモ等）。
  app.get('/api/outbound/contacts/:id/activities', async (req, reply) => {
    const q = (req.query ?? {}) as Record<string, string>;
    if (!auth(q)) return reply.code(401).send({ ok: false, message: 'キーが違います。' });
    const acts = await listActivities(tid(), (req.params as { id: string }).id);
    return reply.send({ ok: true, activities: acts });
  });

  // 発信（折り返し接続）：スタッフ携帯を鳴らし、出たら連絡先につなぐ。履歴に記録。
  app.post('/api/outbound/call', async (req, reply) => {
    const q = (req.query ?? {}) as Record<string, string>;
    if (!auth(q)) return reply.code(401).send({ ok: false, message: 'キーが違います。' });
    const body = (req.body ?? {}) as Record<string, string>;
    // PC通話(B)は発信自体はブラウザが行う。ここでは履歴記録だけ。
    if (body.log_only) {
      if (body.contact_id) await logActivity(tid(), body.contact_id, 'call', 'PC通話で発信').catch(() => {});
      return reply.send({ ok: true });
    }
    const staff = toE164JP(body.staff ?? '');
    const to = toE164JP(body.to ?? '');
    if (!staff || !to) return reply.code(400).send({ ok: false, message: 'スタッフの携帯番号と相手の番号が必要です。' });
    const r = await createBridgeCall(staff, to);
    if (body.contact_id) {
      await logActivity(tid(), body.contact_id, 'call', r.ok ? '発信（折り返し接続）' : `発信失敗: ${r.error ?? ''}`).catch(() => {});
    }
    if (!r.ok) return reply.code(502).send({ ok: false, message: r.error ?? '発信に失敗しました。' });
    return reply.send({ ok: true });
  });

  // 発信システム画面。
  app.get('/staff/list', async (_req, reply) => {
    reply.header('content-type', 'text/html; charset=utf-8');
    return reply.send(renderListHtml());
  });
}


function renderListHtml(): string {
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>BUYMO 発信センター</title>
<script src="https://sdk.twilio.com/js/voice/releases/2.19.1/twilio.min.js"></script>
<style>
  :root{
    --bg:#0e1116;--bg2:#141821;--card:#1b2029;--fg:#eef1f7;--mut:#99a2b2;--line:#283040;
    --accent:#3b82f6;--accent2:#2563eb;--ok:#22a861;--ng:#e04b43;--warn:#d9a128;
    --shadow:0 1px 3px rgba(0,0,0,.35),0 8px 24px rgba(0,0,0,.25);
  }
  @media (prefers-color-scheme: light){
    :root{--bg:#eef1f6;--bg2:#e7ebf2;--card:#ffffff;--fg:#121722;--mut:#657085;--line:#e3e8f0;
      --shadow:0 1px 2px rgba(20,30,50,.06),0 8px 24px rgba(20,30,50,.08);}
  }
  *{box-sizing:border-box;-webkit-tap-highlight-color:transparent;}
  body{margin:0;background:linear-gradient(180deg,var(--bg2),var(--bg) 220px);color:var(--fg);
    font-family:system-ui,-apple-system,"Hiragino Kaku Gothic ProN","Noto Sans JP",sans-serif;
    min-height:100vh;display:flex;justify-content:center;}
  .wrap{width:100%;max-width:860px;padding:0 16px 60px;}
  /* header */
  .top{position:sticky;top:0;z-index:20;background:linear-gradient(180deg,var(--bg2),rgba(0,0,0,0));
    padding:16px 0 10px;margin:0 -16px 6px;padding-left:16px;padding-right:16px;backdrop-filter:blur(8px);}
  .brand{display:flex;align-items:center;gap:10px;}
  .brand .logo{width:34px;height:34px;border-radius:10px;background:linear-gradient(135deg,var(--accent),var(--ok));display:grid;place-items:center;font-size:18px;box-shadow:var(--shadow);}
  .brand h1{font-size:17px;margin:0;font-weight:800;letter-spacing:.2px;}
  .brand .tag{font-size:11px;color:var(--mut);margin-top:1px;}
  .me{margin-left:auto;display:flex;align-items:center;gap:8px;}
  .me .chip{font-size:12px;color:var(--mut);background:var(--card);border:1px solid var(--line);border-radius:999px;padding:6px 11px;display:flex;gap:6px;align-items:center;}
  .iconbtn{background:var(--card);border:1px solid var(--line);color:var(--mut);border-radius:10px;padding:7px 10px;font-size:13px;cursor:pointer;}
  /* cards */
  .card{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:14px;margin-bottom:12px;box-shadow:var(--shadow);}
  label{font-size:12px;color:var(--mut);display:block;margin-bottom:6px;font-weight:600;}
  input,select,textarea{width:100%;font-size:16px;padding:11px 13px;border-radius:11px;border:1px solid var(--line);background:var(--bg);color:var(--fg);outline:none;}
  input:focus,textarea:focus,select:focus{border-color:var(--accent);box-shadow:0 0 0 3px rgba(59,130,246,.18);}
  textarea{min-height:82px;resize:vertical;font-family:inherit;}
  .btn{font-size:15px;font-weight:700;padding:12px 16px;border-radius:12px;border:none;cursor:pointer;color:#fff;background:var(--accent);transition:transform .05s,filter .15s;}
  .btn:active{transform:scale(.97);} .btn:disabled{opacity:.5;}
  .btn.ok{background:var(--ok);} .btn.sm{font-size:13px;padding:9px 12px;border-radius:10px;}
  .btn.ghost{background:transparent;color:var(--mut);border:1px solid var(--line);font-weight:600;}
  .btn.call{background:linear-gradient(135deg,var(--ok),#1b8f52);box-shadow:0 2px 10px rgba(34,168,97,.35);display:inline-flex;align-items:center;gap:6px;}
  .row{display:flex;gap:9px;flex-wrap:wrap;align-items:center;}
  .grow{flex:1;min-width:130px;}
  /* stats */
  .stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(92px,1fr));gap:9px;margin-bottom:12px;}
  .stat{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:11px;text-align:center;box-shadow:var(--shadow);}
  .stat .n{font-size:21px;font-weight:800;font-variant-numeric:tabular-nums;}
  .stat .l{font-size:11px;color:var(--mut);margin-top:1px;}
  .stat.s-total .n{color:var(--fg);} .stat.s-active .n{color:var(--accent);} .stat.s-in_progress .n{color:var(--warn);}
  .stat.s-won .n{color:var(--ok);} .stat.s-lost .n{color:var(--mut);} .stat.s-do_not_contact .n{color:var(--ng);}
  /* filter chips */
  .chips{display:flex;gap:7px;flex-wrap:wrap;margin-top:10px;}
  .chip-f{font-size:12.5px;padding:7px 13px;border-radius:999px;border:1px solid var(--line);background:transparent;color:var(--fg);cursor:pointer;font-weight:600;}
  .chip-f.on{background:var(--accent);color:#fff;border-color:var(--accent);}
  /* contact cards */
  .list{display:flex;flex-direction:column;gap:10px;}
  .person{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:13px 14px;box-shadow:var(--shadow);display:flex;gap:12px;align-items:flex-start;}
  .avatar{width:42px;height:42px;border-radius:12px;flex:0 0 auto;display:grid;place-items:center;font-weight:800;font-size:17px;color:#fff;}
  .person .body{flex:1;min-width:0;}
  .person .nm{font-weight:800;font-size:15.5px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;}
  .person .meta{font-size:12.5px;color:var(--mut);margin-top:2px;word-break:break-all;}
  .person .note{font-size:12.5px;color:var(--mut);margin-top:6px;background:var(--bg);border:1px dashed var(--line);border-radius:9px;padding:6px 9px;}
  .person .acts{display:flex;flex-direction:column;gap:7px;align-items:flex-end;flex:0 0 auto;}
  .badge{font-size:11px;font-weight:700;padding:3px 10px;border-radius:999px;color:#fff;white-space:nowrap;}
  .b-active{background:var(--accent);} .b-in_progress{background:var(--warn);} .b-won{background:var(--ok);}
  .b-lost{background:#7a8496;} .b-do_not_contact{background:var(--ng);}
  .ph{font-variant-numeric:tabular-nums;}
  .muted{color:var(--mut);font-size:12px;}
  .err{color:var(--ng);font-size:13px;margin-top:6px;min-height:16px;}
  .hidden{display:none;}
  details>summary{cursor:pointer;font-size:14px;color:var(--accent);font-weight:700;list-style:none;}
  details>summary::-webkit-details-marker{display:none;}
  details>summary::before{content:'＋ ';}
  details[open]>summary::before{content:'− ';}
  .empty{text-align:center;color:var(--mut);padding:36px 10px;font-size:14px;}
  /* gate */
  .gate{max-width:380px;margin:12vh auto 0;}
  .gate .logo{width:52px;height:52px;border-radius:15px;margin:0 auto 12px;background:linear-gradient(135deg,var(--accent),var(--ok));display:grid;place-items:center;font-size:27px;box-shadow:var(--shadow);}
  .gate h2{text-align:center;margin:0 0 4px;font-size:19px;} .gate p{text-align:center;color:var(--mut);font-size:12.5px;margin:0 0 16px;}
  /* mode banner */
  .mode{font-size:12px;border-radius:10px;padding:8px 11px;margin-bottom:12px;border:1px solid var(--line);display:flex;gap:8px;align-items:center;}
  .mode.pc{background:rgba(34,168,97,.12);border-color:rgba(34,168,97,.4);color:var(--ok);}
  .mode.cb{background:rgba(217,161,40,.12);border-color:rgba(217,161,40,.4);color:var(--warn);}
  /* 通話中オーバーレイ */
  #callov{position:fixed;inset:0;z-index:60;background:rgba(6,9,14,.72);backdrop-filter:blur(6px);display:grid;place-items:center;padding:20px;}
  .cov-card{background:var(--card);border:1px solid var(--line);border-radius:22px;padding:26px 24px;text-align:center;box-shadow:var(--shadow);width:100%;max-width:330px;}
  .cov-ava{width:76px;height:76px;border-radius:24px;margin:0 auto 14px;display:grid;place-items:center;font-size:32px;font-weight:800;color:#fff;background:linear-gradient(135deg,var(--accent),var(--ok));}
  .cov-name{font-size:20px;font-weight:800;}
  .cov-phone{font-size:13px;color:var(--mut);margin-top:3px;font-variant-numeric:tabular-nums;}
  .cov-status{font-size:13px;color:var(--mut);margin-top:12px;}
  .cov-timer{font-size:30px;font-weight:800;font-variant-numeric:tabular-nums;margin:6px 0 18px;min-height:30px;}
  .cov-btns{display:flex;gap:12px;justify-content:center;}
  .cov-b{flex:1;font-size:15px;font-weight:700;padding:14px;border-radius:14px;border:none;cursor:pointer;color:#fff;}
  .cov-b.mute{background:#45506a;} .cov-b.mute.on{background:var(--warn);} .cov-b.hang{background:var(--ng);}
  /* toast */
  #toast{position:fixed;left:50%;bottom:24px;transform:translateX(-50%) translateY(20px);opacity:0;transition:.25s;
    background:#111826;color:#fff;border:1px solid var(--line);border-radius:12px;padding:12px 18px;font-size:14px;font-weight:600;box-shadow:var(--shadow);z-index:50;max-width:90vw;text-align:center;}
  #toast.show{opacity:1;transform:translateX(-50%) translateY(0);}
  #toast.ng{background:#3a1512;border-color:#5b211c;}
  .count{font-size:12px;color:var(--mut);margin:10px 2px 0;}
</style>
</head>
<body>
<div class="wrap">
  <!-- ログイン -->
  <div class="gate card hidden" id="gate" style="display:block">
    <div class="logo">📇</div>
    <h2>BUYMO 発信センター</h2>
    <p>名簿から選んで、ワンタップで発信。</p>
    <label>閲覧キー</label>
    <input id="key" type="password" placeholder="合言葉" autocomplete="off" />
    <label style="margin-top:12px">あなたの携帯番号 <span class="muted" style="font-weight:400">（発信時に鳴ります）</span></label>
    <input id="staff" type="tel" inputmode="tel" placeholder="09012345678" />
    <button class="btn" id="go" style="width:100%;margin-top:16px">はじめる</button>
    <div class="err" id="gerr"></div>
  </div>

  <!-- 本体 -->
  <div id="main" class="hidden">
    <div class="top">
      <div class="brand">
        <div class="logo">📞</div>
        <div><h1>発信センター</h1><div class="tag" id="callertag">BUYMO</div></div>
        <div class="me">
          <span class="chip" id="mechip">📱 <span id="mephone"></span></span>
          <button class="iconbtn" id="reload" title="更新">↻</button>
          <button class="iconbtn" id="logout" title="ログアウト">⎋</button>
        </div>
      </div>
    </div>

    <div class="mode cb" id="modebar"></div>
    <div class="stats" id="stats"></div>

    <div class="card">
      <div class="row">
        <input class="grow" id="q" placeholder="🔍 名前・会社・電話で検索" />
        <button class="btn sm" id="search">検索</button>
      </div>
      <div class="chips" id="fchips"></div>
    </div>

    <details class="card">
      <summary>連絡先を追加 / 名簿を取り込む</summary>
      <div style="margin-top:12px">
        <label>1件ずつ追加</label>
        <div class="row">
          <input class="grow" id="a_name" placeholder="名前" />
          <input class="grow" id="a_phone" placeholder="電話番号" />
        </div>
        <div class="row" style="margin-top:7px">
          <input class="grow" id="a_company" placeholder="会社（任意）" />
          <input class="grow" id="a_cat" placeholder="カテゴリ（任意）" />
          <button class="btn ok sm" id="add1">追加</button>
        </div>
        <label style="margin-top:14px">まとめて取り込み <span class="muted" style="font-weight:400">（1行1件：名前,電話,会社,カテゴリ,メモ）</span></label>
        <textarea id="bulk" placeholder="山田太郎,09012345678,山田商店,見込み,前回不在
佐藤花子,08012345678,,既存,"></textarea>
        <button class="btn sm" id="addbulk" style="margin-top:7px">取り込む</button>
        <div class="err" id="aerr"></div>
      </div>
    </details>

    <div class="list" id="rows"></div>
    <div class="count" id="count"></div>
  </div>
</div>

<!-- 通話中オーバーレイ（PC通話=Bモード時） -->
<div id="callov" class="hidden">
  <div class="cov-card">
    <div class="cov-ava" id="cov_ava">●</div>
    <div class="cov-name" id="cov_name">発信中…</div>
    <div class="cov-phone" id="cov_phone"></div>
    <div class="cov-status" id="cov_status">呼び出しています…</div>
    <div class="cov-timer" id="cov_timer"></div>
    <div class="cov-btns">
      <button class="cov-b mute" id="cov_mute">🎙 ミュート</button>
      <button class="cov-b hang" id="cov_hang">⏻ 切る</button>
    </div>
  </div>
</div>
<div id="toast"></div>
<script>
(function(){
  var $=function(i){return document.getElementById(i);};
  var KEY='',STAFF='',LABELS={},CALLERTAIL='';
  var ORDER=['active','in_progress','won','lost','do_not_contact'];
  try{var sk=localStorage.getItem('buymo_list_key'); if(sk)$('key').value=sk; var sp=localStorage.getItem('buymo_staff_phone'); if(sp)$('staff').value=sp;}catch(_){}
  function qs(extra){ return '?key='+encodeURIComponent(KEY)+(extra||''); }
  async function api(path,opts){ var r=await fetch(path,opts); var d=await r.json().catch(function(){return{};}); return {r:r,d:d}; }
  function esc(s){ return (s==null?'':String(s)).replace(/[&<>"]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c];}); }
  var toastT;
  function toast(msg,bad){ var t=$('toast'); t.textContent=msg; t.className='show'+(bad?' ng':''); clearTimeout(toastT); toastT=setTimeout(function(){t.className='';},3200); }
  function initial(n){ n=(n||'').trim(); return n? n[0] : '＃'; }
  function avatarColor(s){ var h=0; for(var i=0;i<s.length;i++) h=(h*31+s.charCodeAt(i))%360; return 'hsl('+h+',55%,45%)'; }
  var curStatus='';
  // 発信モード：'pc'=PCのマイクで直接通話(B) / 'callback'=携帯が鳴る(A)
  var MODE='callback', device=null, conn=null, muted=false, timerIv=null, t0=0;

  // Twilio Voice SDK を初期化（PC通話=Bモード）。設定が無ければ callback にフォールバック。
  async function setupPhone(){
    try{
      if(typeof Twilio==='undefined'||!Twilio.Device) throw new Error('sdk');
      var r=await fetch('/api/voice/token?pin='+encodeURIComponent(KEY)+'&identity=staff');
      if(!r.ok) throw new Error('token');
      var d=await r.json();
      device=new Twilio.Device(d.token,{codecPreferences:['opus','pcmu'],logLevel:'error'});
      device.on('tokenWillExpire',async function(){ try{var rr=await fetch('/api/voice/token?pin='+encodeURIComponent(KEY)+'&identity=staff');var dd=await rr.json();if(rr.ok)device.updateToken(dd.token);}catch(_){}});
      device.on('error',function(e){ toast('通話エラー: '+((e&&e.message)||e),true); endCall(); });
      await device.register();
      MODE='pc';
    }catch(err){ MODE='callback'; device=null; }
    applyModeUI();
  }
  function applyModeUI(){
    var mb=$('modebar');
    if(MODE==='pc'){ mb.className='mode pc'; mb.innerHTML='🎧 <b>PC通話モード</b>：発信ボタンでPCのマイクでそのまま話せます（携帯は鳴りません）。'; $('mechip').classList.add('hidden'); }
    else { mb.className='mode cb'; mb.innerHTML='📱 <b>折り返しモード</b>：発信すると、まずあなたの携帯（'+esc(STAFF||'未設定')+'）が鳴ります。'+(STAFF?'':'　<b>携帯番号の入力が必要です。</b>'); $('mechip').classList.remove('hidden'); }
  }
  // PC通話のオーバーレイ制御
  function fmtT(s){var m=Math.floor(s/60),r=s%60;return (m<10?'0':'')+m+':'+(r<10?'0':'')+r;}
  function startTimer(){t0=Date.now();timerIv=setInterval(function(){$('cov_timer').textContent=fmtT(Math.floor((Date.now()-t0)/1000));},500);}
  function stopTimer(){clearInterval(timerIv);$('cov_timer').textContent='';}
  function showOverlay(name,phone){ $('cov_ava').textContent=initial(name); $('cov_ava').style.background=avatarColor(name||'x'); $('cov_name').textContent=name||'発信中'; $('cov_phone').textContent=phone; $('cov_status').textContent='呼び出しています…'; muted=false; $('cov_mute').className='cov-b mute'; $('cov_mute').textContent='🎙 ミュート'; $('callov').classList.remove('hidden'); }
  function hideOverlay(){ $('callov').classList.add('hidden'); stopTimer(); }
  async function pcCall(name,phone,contactId){
    if(!device){ toast('通話の準備ができていません',true); return; }
    showOverlay(name,phone);
    try{
      conn=await device.connect({params:{To:phone}});
      fetch('/api/outbound/call'+qs(),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({log_only:true,contact_id:contactId,to:phone})}).catch(function(){});
      conn.on('accept',function(){ $('cov_status').textContent='通話中'; startTimer(); });
      conn.on('disconnect',function(){ endCall(); });
      conn.on('cancel',function(){ endCall(); });
      conn.on('reject',function(){ endCall(); });
      conn.on('error',function(e){ toast('通話エラー: '+((e&&e.message)||e),true); endCall(); });
    }catch(err){ toast('発信に失敗: '+((err&&err.message)||err),true); hideOverlay(); }
  }
  function endCall(){ if(conn){try{conn.disconnect();}catch(_){}} conn=null; hideOverlay(); }
  function toggleMute(){ if(!conn)return; muted=!muted; conn.mute(muted); var b=$('cov_mute'); b.className='cov-b mute'+(muted?' on':''); b.textContent=muted?'🔇 解除':'🎙 ミュート'; }

  async function open(){
    KEY=$('key').value.trim(); STAFF=$('staff').value.trim();
    if(!KEY){ $('gerr').textContent='キーを入力してください'; return; }
    $('go').disabled=true; $('go').textContent='確認中…';
    var res=await api('/api/outbound/contacts'+qs());
    if(!res.r.ok){ $('go').disabled=false; $('go').textContent='はじめる'; $('gerr').textContent=(res.d&&res.d.message)||'開けませんでした'; return; }
    try{localStorage.setItem('buymo_list_key',KEY);localStorage.setItem('buymo_staff_phone',STAFF);}catch(_){}
    $('gate').style.display='none'; $('main').classList.remove('hidden');
    LABELS=res.d.status_labels||{}; CALLERTAIL=res.d.caller_tail||'';
    $('mephone').textContent=STAFF||'—';
    $('callertag').textContent='会社番号 …'+CALLERTAIL+' で発信';
    await setupPhone(); // PC通話(B)を試す→無ければ折り返し(A)
    $('go').disabled=false; $('go').textContent='はじめる';
    buildFilters();
    render(res.d);
  }
  function buildFilters(){
    var c=$('fchips'); c.innerHTML='<button class="chip-f on" data-s="">すべて</button>';
    ORDER.forEach(function(k){ if(LABELS[k]) c.innerHTML+='<button class="chip-f" data-s="'+k+'">'+LABELS[k]+'</button>'; });
    Array.prototype.forEach.call(c.querySelectorAll('.chip-f'),function(b){ b.onclick=function(){ curStatus=b.getAttribute('data-s');
      Array.prototype.forEach.call(c.querySelectorAll('.chip-f'),function(x){x.classList.remove('on');}); b.classList.add('on'); reload(); };});
  }
  async function reload(){ var res=await api('/api/outbound/contacts'+qs('&status='+encodeURIComponent(curStatus)+'&q='+encodeURIComponent($('q').value))); if(res.r.ok) render(res.d); }
  function render(d){
    var s=d.summary||{by_status:{},total:0};
    var st=$('stats'); st.innerHTML='<div class="stat s-total"><div class="n">'+s.total+'</div><div class="l">合計</div></div>';
    ORDER.forEach(function(k){ if(LABELS[k]) st.innerHTML+='<div class="stat s-'+k+'"><div class="n">'+((s.by_status||{})[k]||0)+'</div><div class="l">'+LABELS[k]+'</div></div>'; });
    var list=$('rows'); list.innerHTML='';
    var arr=d.contacts||[];
    if(!arr.length){ list.innerHTML='<div class="empty">該当する連絡先がありません。<br>上の「連絡先を追加」から登録できます。</div>'; $('count').textContent=''; return; }
    arr.forEach(function(c){
      var stat=c.status||'active';
      var opts=ORDER.map(function(k){return LABELS[k]?'<option value="'+k+'"'+(stat===k?' selected':'')+'>'+LABELS[k]+'</option>':'';}).join('');
      var el=document.createElement('div'); el.className='person';
      var nm=c.name||'（名前なし）';
      el.innerHTML=
        '<div class="avatar" style="background:'+avatarColor(nm)+'">'+esc(initial(nm))+'</div>'+
        '<div class="body">'+
          '<div class="nm">'+esc(nm)+' <span class="badge b-'+stat+'">'+(LABELS[stat]||stat)+'</span>'+(c.category?' <span class="muted">['+esc(c.category)+']</span>':'')+'</div>'+
          '<div class="meta">'+(c.company?esc(c.company)+' ・ ':'')+'<span class="ph">'+esc(c.phone_number||'番号なし')+'</span></div>'+
          (c.note?'<div class="note">📝 '+esc(c.note)+'</div>':'')+
          '<div class="row" style="margin-top:9px">'+
            '<select class="sm st" data-id="'+c.id+'" style="width:auto;flex:0 0 auto">'+opts+'</select>'+
            '<button class="btn ghost sm memobtn" data-id="'+c.id+'">メモ</button>'+
            '<button class="btn ghost sm delbtn" data-id="'+c.id+'" data-name="'+esc(nm)+'">削除</button>'+
          '</div>'+
        '</div>'+
        '<div class="acts">'+
          (c.phone_number?'<button class="btn call callbtn" data-id="'+c.id+'" data-to="'+esc(c.phone_number)+'" data-name="'+esc(nm)+'">📞 発信</button>':'<span class="muted">番号なし</span>')+
        '</div>';
      list.appendChild(el);
    });
    $('count').textContent=arr.length+'件を表示';
    bind();
  }
  function bind(){
    document.querySelectorAll('.callbtn').forEach(function(b){ b.onclick=async function(){
      var name=b.getAttribute('data-name'), to=b.getAttribute('data-to'), id=b.getAttribute('data-id');
      if(MODE==='pc'){ pcCall(name,to,id); return; }          // B：PCでそのまま話す
      // A：折り返し（携帯が鳴る）
      if(!STAFF){ toast('先にあなたの携帯番号を設定してください',true); return; }
      if(!confirm(name+'（'+to+'）に発信します。\\nまず あなたの携帯（'+STAFF+'）が鳴ります。出ると相手につながります。')) return;
      b.disabled=true; b.textContent='発信中…';
      var res=await api('/api/outbound/call'+qs(),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({staff:STAFF,to:to,contact_id:id})});
      b.disabled=false; b.textContent='📞 発信';
      if(res.r.ok) toast('📞 発信しました。あなたの携帯が鳴ります。'); else toast('⚠ '+((res.d&&res.d.message)||'発信失敗'),true);
    };});
    document.querySelectorAll('.st').forEach(function(sel){ sel.onchange=async function(){
      var res=await api('/api/outbound/contacts/'+sel.getAttribute('data-id')+qs(),{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({status:sel.value})});
      if(res.r.ok){ toast('状態を更新しました'); reload(); }
    };});
    document.querySelectorAll('.memobtn').forEach(function(b){ b.onclick=async function(){
      var m=prompt('メモ（上書き）'); if(m===null) return;
      var res=await api('/api/outbound/contacts/'+b.getAttribute('data-id')+qs(),{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({note:m})});
      if(res.r.ok){ toast('メモを保存しました'); reload(); }
    };});
    document.querySelectorAll('.delbtn').forEach(function(b){ b.onclick=async function(){
      if(!confirm(b.getAttribute('data-name')+' を名簿から削除しますか？')) return;
      var res=await api('/api/outbound/contacts/'+b.getAttribute('data-id')+qs(),{method:'DELETE'});
      if(res.r.ok&&res.d.ok){ toast('削除しました'); reload(); } else toast('削除できませんでした',true);
    };});
  }
  $('cov_hang').onclick=endCall;
  $('cov_mute').onclick=toggleMute;
  $('go').onclick=open;
  $('key').addEventListener('keydown',function(e){if(e.key==='Enter')$('staff').focus();});
  $('staff').addEventListener('keydown',function(e){if(e.key==='Enter')open();});
  $('search').onclick=reload;
  $('q').addEventListener('keydown',function(e){if(e.key==='Enter')reload();});
  $('reload').onclick=reload;
  $('logout').onclick=function(){ try{localStorage.removeItem('buymo_list_key');}catch(_){} location.reload(); };
  $('add1').onclick=async function(){
    var name=$('a_name').value.trim(), phone=$('a_phone').value.trim();
    if(!name&&!phone){ $('aerr').textContent='名前か電話を入力してください'; return; }
    var res=await api('/api/outbound/contacts'+qs(),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:name,phone_number:phone,company:$('a_company').value.trim(),category:$('a_cat').value.trim()})});
    if(res.r.ok){ $('a_name').value='';$('a_phone').value='';$('a_company').value='';$('a_cat').value=''; $('aerr').textContent=''; toast('追加しました'); reload(); } else $('aerr').textContent=(res.d&&res.d.message)||'追加失敗';
  };
  $('addbulk').onclick=async function(){
    var t=$('bulk').value.trim(); if(!t){ $('aerr').textContent='貼り付けてください'; return; }
    var res=await api('/api/outbound/contacts'+qs(),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({bulk:t})});
    if(res.r.ok){ $('bulk').value=''; $('aerr').textContent=''; toast(res.d.created+'件を取り込みました'); reload(); } else $('aerr').textContent=(res.d&&res.d.message)||'取り込み失敗';
  };
})();
</script>
</body>
</html>`;
}
