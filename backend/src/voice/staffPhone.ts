import type { FastifyInstance, FastifyRequest } from 'fastify';
import twilio from 'twilio';
import { config } from '../config.js';
import { verifyTwilioSignature } from '../twilio/signature.js';
import { logEvent } from '../diag.js';

// Twilio Voice SDK（ブラウザ）バージョン。スタッフ端末が直接CDNから読み込む。
const VOICE_SDK_VERSION = '2.19.1';

const AccessToken = twilio.jwt.AccessToken;
const VoiceGrant = AccessToken.VoiceGrant;

function escapeXml(s: string): string {
  return String(s).replace(/[<>&"']/g, (c) =>
    ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c] as string));
}

// 日本の電話番号を E.164(+81…) へ。既に + 始まりならそのまま。
export function toE164JP(raw: string): string {
  const d = String(raw).replace(/[^\d+]/g, '');
  if (!d) return '';
  if (d.startsWith('+')) return d;
  if (d.startsWith('0')) return '+81' + d.slice(1);
  if (d.startsWith('81')) return '+' + d;
  return '+81' + d;
}

// 折り返し接続：スタッフの携帯へ発信→出たら相手へつなぐ（会社番号で発信）。
// 既存の TWILIO_ACCOUNT_SID / AUTH_TOKEN をそのまま使う（新規作成不要）。
export async function createBridgeCall(staff: string, customer: string): Promise<{ ok: boolean; sid?: string; error?: string }> {
  const { accountSid, authToken } = config.twilio;
  const callerId = config.twilio.callerId;
  if (!accountSid || !authToken) return { ok: false, error: 'Twilioの認証情報が未設定です。' };
  if (!callerId) return { ok: false, error: '発信番号（TWILIO_CALLER_ID）が未設定です。' };
  // スタッフが出たら相手へDial。相手には会社番号(callerId)が表示される。
  const twiml = `<Response><Dial callerId="${escapeXml(callerId)}" answerOnBridge="true" timeout="30"><Number>${escapeXml(customer)}</Number></Dial></Response>`;
  const params = new URLSearchParams({ To: staff, From: callerId, Twiml: twiml });
  try {
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Calls.json`, {
      method: 'POST',
      headers: {
        Authorization: 'Basic ' + Buffer.from(`${accountSid}:${authToken}`).toString('base64'),
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: params,
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) return { ok: false, error: `Twilio ${res.status}: ${String((data as any)?.message ?? '')}` };
    return { ok: true, sid: String((data as any)?.sid ?? '') };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

export async function registerStaffPhoneRoutes(app: FastifyInstance): Promise<void> {
  // 折り返し接続の発信（かんたん方式・Twilio新規設定不要）。
  app.post('/api/voice/callback', async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, string>;
    // PIN が設定されている場合のみ照合（未設定なら合言葉なしで使える）。
    if (config.twilio.staffPin && String(body.pin ?? '') !== config.twilio.staffPin) {
      return reply.code(401).send({ ok: false, message: 'PINが違います。' });
    }
    const staff = toE164JP(body.staff ?? '');
    const customer = toE164JP(body.to ?? '');
    if (!staff || !customer) {
      return reply.code(400).send({ ok: false, message: 'スタッフの携帯番号と相手の番号を入力してください。' });
    }
    logEvent(`staff_callback staff=${staff.slice(0, 6)}… to=${customer.slice(0, 6)}…`);
    const r = await createBridgeCall(staff, customer);
    if (!r.ok) return reply.code(502).send({ ok: false, message: r.error ?? '発信に失敗しました。' });
    return reply.send({ ok: true });
  });

  // 折り返し接続の操作画面（スタッフはこのURLを開くだけ）。
  app.get('/staff/callback', async (_req, reply) => {
    reply.header('content-type', 'text/html; charset=utf-8');
    return reply.send(renderCallbackHtml());
  });

  // 1) アクセストークン発行（PIN認証）。ブラウザのソフトフォンが発信前に取得する。
  app.get('/api/voice/token', async (req, reply) => {
    const q = (req.query ?? {}) as Record<string, string>;
    const pin = String(q.pin ?? '');
    if (!config.twilio.staffPin) {
      return reply.code(503).send({ error: 'disabled', message: 'STAFF_PHONE_PIN 未設定のため発信機能は無効です。' });
    }
    if (pin !== config.twilio.staffPin) {
      return reply.code(401).send({ error: 'invalid_pin', message: 'PINが違います。' });
    }
    if (!config.twilio.accountSid || !config.twilio.apiKey || !config.twilio.apiSecret || !config.twilio.twimlAppSid) {
      return reply.code(500).send({ error: 'not_configured', message: 'Twilioの発信設定（API Key / TwiML App）が未完了です。' });
    }
    const identity = (String(q.identity ?? 'staff').replace(/[^A-Za-z0-9_\-]/g, '').slice(0, 40)) || 'staff';
    const token = new AccessToken(config.twilio.accountSid, config.twilio.apiKey, config.twilio.apiSecret, {
      identity,
      ttl: 3600,
    });
    token.addGrant(new VoiceGrant({ outgoingApplicationSid: config.twilio.twimlAppSid, incomingAllow: false }));
    return reply.send({ token: token.toJwt(), identity, callerId: config.twilio.callerId });
  });

  // 2) TwiML App の Voice Request URL。ブラウザが発信すると Twilio がここを叩く。
  //    相手(To)へ発信し、スタッフのブラウザと通話をつなぐ。
  app.post('/api/voice/outbound', async (req: FastifyRequest, reply) => {
    const body = (req.body ?? {}) as Record<string, string>;
    if (!verifyTwilioSignature(req, body)) {
      return reply.code(403).send('invalid signature');
    }
    const to = toE164JP(body.To ?? body.to ?? '');
    const callerId = config.twilio.callerId;
    reply.header('content-type', 'text/xml');
    logEvent(`staff_outbound to=${to.slice(0, 6)}… caller=${callerId ? 'set' : 'NONE'}`);
    if (!to || !callerId) {
      return reply.send(
        `<?xml version="1.0" encoding="UTF-8"?><Response><Say language="ja-JP" voice="Polly.Mizuki">発信先または発信番号が設定されていません。</Say></Response>`,
      );
    }
    // answerOnBridge: 相手が出るまで呼び出し音を鳴らす（即課金/留守電誤認を防ぐ）。
    return reply.send(
      `<?xml version="1.0" encoding="UTF-8"?><Response><Dial callerId="${escapeXml(callerId)}" answerOnBridge="true" timeout="30"><Number>${escapeXml(to)}</Number></Dial></Response>`,
    );
  });

  // 3) スタッフ用ソフトフォン画面（自己完結HTML）。スタッフはこのURLを開くだけ。
  app.get('/staff/phone', async (_req, reply) => {
    reply.header('content-type', 'text/html; charset=utf-8');
    return reply.send(renderPhoneHtml());
  });
}

function renderPhoneHtml(): string {
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1" />
<title>BUYMO スタッフ発信</title>
<script src="https://sdk.twilio.com/js/voice/releases/${VOICE_SDK_VERSION}/twilio.min.js"></script>
<style>
  :root { --bg:#0f1115; --card:#1b1f27; --fg:#f4f6fb; --mut:#9aa3b2; --line:#2a2f3a;
          --accent:#2f6fed; --ok:#1f9d57; --ng:#d6433b; }
  @media (prefers-color-scheme: light) {
    :root { --bg:#f3f5f9; --card:#ffffff; --fg:#111418; --mut:#5a6473; --line:#e2e6ee;
            --accent:#2f6fed; --ok:#1f9d57; --ng:#d6433b; }
  }
  * { box-sizing:border-box; -webkit-tap-highlight-color:transparent; }
  body { margin:0; background:var(--bg); color:var(--fg);
         font-family:system-ui,-apple-system,"Hiragino Kaku Gothic ProN","Noto Sans JP",sans-serif;
         display:flex; justify-content:center; min-height:100vh; }
  .wrap { width:100%; max-width:420px; padding:16px; }
  h1 { font-size:18px; margin:8px 0 4px; display:flex; align-items:center; gap:8px; }
  .sub { color:var(--mut); font-size:12px; margin:0 0 14px; }
  .card { background:var(--card); border:1px solid var(--line); border-radius:16px; padding:16px; margin-bottom:14px; }
  label { font-size:12px; color:var(--mut); display:block; margin-bottom:6px; }
  input { width:100%; font-size:20px; padding:12px 14px; border-radius:12px; border:1px solid var(--line);
          background:transparent; color:var(--fg); text-align:center; letter-spacing:1px; }
  .status { display:flex; align-items:center; gap:8px; font-size:13px; color:var(--mut); margin-bottom:12px; }
  .dot { width:9px; height:9px; border-radius:50%; background:var(--mut); }
  .dot.ok { background:var(--ok); } .dot.busy { background:var(--accent); } .dot.ng { background:var(--ng); }
  .pad { display:grid; grid-template-columns:repeat(3,1fr); gap:10px; margin:14px 0; }
  .pad button { font-size:22px; padding:16px 0; border-radius:14px; border:1px solid var(--line);
                background:transparent; color:var(--fg); cursor:pointer; }
  .pad button small { display:block; font-size:9px; color:var(--mut); letter-spacing:2px; }
  .pad button:active { background:var(--line); }
  .row { display:flex; gap:10px; }
  .btn { flex:1; font-size:17px; font-weight:600; padding:16px; border-radius:14px; border:none; cursor:pointer; color:#fff; }
  .btn.call { background:var(--ok); } .btn.hang { background:var(--ng); } .btn.sec { background:var(--accent); }
  .btn:disabled { opacity:.4; cursor:not-allowed; }
  .btn.ghost { background:transparent; color:var(--mut); border:1px solid var(--line); font-weight:500; font-size:13px; padding:10px; }
  .hint { font-size:11px; color:var(--mut); margin-top:10px; line-height:1.6; }
  .err { color:var(--ng); font-size:13px; margin-top:8px; min-height:18px; }
  .hidden { display:none; }
  .timer { font-variant-numeric:tabular-nums; }
</style>
</head>
<body>
<div class="wrap">
  <h1>📞 BUYMO スタッフ発信</h1>
  <p class="sub">ブラウザからスタッフ本人の声で発信します（発信番号は会社番号で表示）。</p>

  <!-- ログイン -->
  <div class="card" id="loginCard">
    <label>スタッフPIN（合言葉）</label>
    <input id="pin" type="password" inputmode="numeric" placeholder="••••" autocomplete="off" />
    <div style="height:10px"></div>
    <button class="btn sec" id="loginBtn">接続する</button>
    <div class="err" id="loginErr"></div>
    <div class="hint">初回はマイクの使用を「許可」してください。PINは管理者にご確認ください。</div>
  </div>

  <!-- 電話機 -->
  <div class="card hidden" id="phoneCard">
    <div class="status"><span class="dot" id="dot"></span><span id="statusText">準備中…</span>
      <span class="timer" id="timer" style="margin-left:auto"></span></div>
    <label>発信先の電話番号</label>
    <input id="to" type="tel" inputmode="tel" placeholder="09012345678" />
    <div class="pad" id="pad">
      <button data-k="1">1<small>　</small></button><button data-k="2">2<small>ABC</small></button><button data-k="3">3<small>DEF</small></button>
      <button data-k="4">4<small>GHI</small></button><button data-k="5">5<small>JKL</small></button><button data-k="6">6<small>MNO</small></button>
      <button data-k="7">7<small>PQRS</small></button><button data-k="8">8<small>TUV</small></button><button data-k="9">9<small>WXYZ</small></button>
      <button data-k="*">*<small>　</small></button><button data-k="0">0<small>+</small></button><button data-k="back">⌫<small>消去</small></button>
    </div>
    <div class="row" id="idleRow">
      <button class="btn call" id="callBtn">発信</button>
    </div>
    <div class="row hidden" id="callRow">
      <button class="btn sec" id="muteBtn">ミュート</button>
      <button class="btn hang" id="hangBtn">切る</button>
    </div>
    <div class="err" id="callErr"></div>
    <div style="height:8px"></div>
    <button class="btn ghost" id="logoutBtn">ログアウト</button>
  </div>
</div>

<script>
(function(){
  var device=null, conn=null, callerId='', muted=false, t0=0, timerIv=null;
  var $=function(id){return document.getElementById(id);};
  function setStatus(txt, cls){ $('statusText').textContent=txt; $('dot').className='dot'+(cls?(' '+cls):''); }
  function fmt(s){ var m=Math.floor(s/60), r=s%60; return (m<10?'0':'')+m+':'+(r<10?'0':'')+r; }
  function startTimer(){ t0=Date.now(); timerIv=setInterval(function(){ $('timer').textContent=fmt(Math.floor((Date.now()-t0)/1000)); },500); }
  function stopTimer(){ clearInterval(timerIv); $('timer').textContent=''; }
  function showCalling(on){ $('idleRow').classList.toggle('hidden',on); $('callRow').classList.toggle('hidden',!on); }

  // ダイヤルパッド
  $('pad').addEventListener('click', function(e){
    var b=e.target.closest('button'); if(!b) return;
    var k=b.getAttribute('data-k'); var el=$('to');
    if(k==='back'){ el.value=el.value.slice(0,-1); }
    else if(conn){ try{ conn.sendDigits(k); }catch(_){ } }   // 通話中はDTMF送出
    else { el.value+=k; }
  });

  async function login(){
    $('loginErr').textContent='';
    var pin=$('pin').value.trim();
    if(!pin){ $('loginErr').textContent='PINを入力してください。'; return; }
    $('loginBtn').disabled=true; $('loginBtn').textContent='接続中…';
    try{
      var r=await fetch('/api/voice/token?pin='+encodeURIComponent(pin)+'&identity=staff');
      var data=await r.json();
      if(!r.ok){ throw new Error(data && data.message ? data.message : 'トークン取得に失敗'); }
      callerId=data.callerId||'';
      device=new Twilio.Device(data.token, { codecPreferences:['opus','pcmu'], logLevel:'error' });
      device.on('registered', function(){ setStatus('待機中（発信できます）','ok'); });
      device.on('error', function(err){ $('callErr').textContent='エラー: '+(err && err.message || err); setStatus('エラー','ng'); });
      device.on('tokenWillExpire', async function(){
        try{ var rr=await fetch('/api/voice/token?pin='+encodeURIComponent(pin)+'&identity=staff'); var d=await rr.json(); if(rr.ok) device.updateToken(d.token); }catch(_){}
      });
      await device.register();
      $('loginCard').classList.add('hidden');
      $('phoneCard').classList.remove('hidden');
      setStatus('待機中（発信できます）','ok');
    }catch(err){
      $('loginErr').textContent=(err && err.message) || '接続に失敗しました。';
      $('loginBtn').disabled=false; $('loginBtn').textContent='接続する';
    }
  }

  async function call(){
    $('callErr').textContent='';
    var to=$('to').value.trim();
    if(!to){ $('callErr').textContent='発信先を入力してください。'; return; }
    if(!device){ $('callErr').textContent='未接続です。'; return; }
    try{
      setStatus('発信中…','busy');
      conn=await device.connect({ params:{ To: to } });
      showCalling(true); muted=false; $('muteBtn').textContent='ミュート';
      conn.on('accept', function(){ setStatus('通話中','busy'); startTimer(); });
      conn.on('disconnect', function(){ endCall(); });
      conn.on('cancel', function(){ endCall(); });
      conn.on('reject', function(){ endCall(); });
      conn.on('error', function(err){ $('callErr').textContent='通話エラー: '+(err && err.message || err); endCall(); });
    }catch(err){
      $('callErr').textContent=(err && err.message) || '発信に失敗しました。';
      setStatus('待機中（発信できます）','ok');
    }
  }
  function endCall(){
    if(conn){ try{ conn.disconnect(); }catch(_){ } }
    conn=null; showCalling(false); stopTimer(); setStatus('待機中（発信できます）','ok');
  }
  function toggleMute(){ if(!conn) return; muted=!muted; conn.mute(muted); $('muteBtn').textContent=muted?'ミュート解除':'ミュート'; }

  $('loginBtn').addEventListener('click', login);
  $('pin').addEventListener('keydown', function(e){ if(e.key==='Enter') login(); });
  $('callBtn').addEventListener('click', call);
  $('hangBtn').addEventListener('click', endCall);
  $('muteBtn').addEventListener('click', toggleMute);
  $('logoutBtn').addEventListener('click', function(){ endCall(); if(device){ try{device.destroy();}catch(_){} } location.reload(); });

  if(typeof Twilio==='undefined'){ $('loginErr').textContent='通話モジュールの読み込みに失敗しました。通信環境をご確認ください。'; }
})();
</script>
</body>
</html>`;
}

function renderCallbackHtml(): string {
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1" />
<title>BUYMO スタッフ発信（折り返し）</title>
<style>
  :root { --bg:#0f1115; --card:#1b1f27; --fg:#f4f6fb; --mut:#9aa3b2; --line:#2a2f3a;
          --accent:#2f6fed; --ok:#1f9d57; --ng:#d6433b; }
  @media (prefers-color-scheme: light) {
    :root { --bg:#f3f5f9; --card:#ffffff; --fg:#111418; --mut:#5a6473; --line:#e2e6ee; }
  }
  * { box-sizing:border-box; -webkit-tap-highlight-color:transparent; }
  body { margin:0; background:var(--bg); color:var(--fg);
         font-family:system-ui,-apple-system,"Hiragino Kaku Gothic ProN","Noto Sans JP",sans-serif;
         display:flex; justify-content:center; min-height:100vh; }
  .wrap { width:100%; max-width:420px; padding:16px; }
  h1 { font-size:18px; margin:8px 0 4px; }
  .sub { color:var(--mut); font-size:12px; margin:0 0 14px; line-height:1.6; }
  .card { background:var(--card); border:1px solid var(--line); border-radius:16px; padding:16px; margin-bottom:14px; }
  label { font-size:13px; color:var(--mut); display:block; margin:12px 0 6px; }
  label b { color:var(--fg); }
  input { width:100%; font-size:20px; padding:13px 14px; border-radius:12px; border:1px solid var(--line);
          background:transparent; color:var(--fg); text-align:center; letter-spacing:1px; }
  .btn { width:100%; font-size:18px; font-weight:700; padding:17px; border-radius:14px; border:none; cursor:pointer;
         color:#fff; background:var(--ok); margin-top:16px; }
  .btn:disabled { opacity:.5; }
  .msg { font-size:14px; margin-top:12px; min-height:20px; line-height:1.6; }
  .msg.ok { color:var(--ok); } .msg.ng { color:var(--ng); }
  .steps { font-size:12px; color:var(--mut); line-height:1.8; margin-top:10px; }
  .pinwrap.hidden { display:none; }
</style>
</head>
<body>
<div class="wrap">
  <h1>📞 BUYMO スタッフ発信</h1>
  <p class="sub">発信ボタンを押すと、まず<b>あなたの携帯</b>が鳴ります。出ると相手につながります（相手には会社番号が表示）。</p>
  <div class="card">
    <div class="pinwrap" id="pinwrap">
      <label>合言葉（PIN）<span style="font-weight:400">※管理者が設定した場合のみ</span></label>
      <input id="pin" type="password" inputmode="numeric" placeholder="（未設定なら空欄でOK）" autocomplete="off" />
    </div>
    <label><b>①あなたの携帯番号</b></label>
    <input id="staff" type="tel" inputmode="tel" placeholder="09012345678" />
    <label><b>②相手（お客様）の番号</b></label>
    <input id="to" type="tel" inputmode="tel" placeholder="08098765432" />
    <button class="btn" id="go">発信する</button>
    <div class="msg" id="msg"></div>
    <div class="steps">
      ① 発信 → ② あなたの携帯が鳴る → ③ 出る → ④ 相手につながる<br>
      ※通話はあなたの携帯で行います。
    </div>
  </div>
</div>
<script>
(function(){
  var $=function(id){return document.getElementById(id);};
  // 携帯番号はこの端末に記憶（次回から入力不要）。
  try{ var s=localStorage.getItem('buymo_staff_phone'); if(s) $('staff').value=s; }catch(_){}
  $('go').addEventListener('click', async function(){
    var pin=$('pin').value.trim(), staff=$('staff').value.trim(), to=$('to').value.trim();
    var m=$('msg'); m.className='msg';
    if(!staff || !to){ m.className='msg ng'; m.textContent='①②の番号を入力してください。'; return; }
    try{ localStorage.setItem('buymo_staff_phone', staff); }catch(_){}
    $('go').disabled=true; m.textContent='発信中…まもなくあなたの携帯が鳴ります。';
    try{
      var r=await fetch('/api/voice/callback',{ method:'POST', headers:{'content-type':'application/json'},
        body: JSON.stringify({ pin:pin, staff:staff, to:to }) });
      var d=await r.json();
      if(r.ok && d.ok){ m.className='msg ok'; m.textContent='✅ 発信しました。あなたの携帯に着信します。出てお待ちください。'; }
      else { m.className='msg ng'; m.textContent='⚠ '+(d.message||'発信に失敗しました。'); }
    }catch(err){ m.className='msg ng'; m.textContent='⚠ 通信エラー: '+(err && err.message || err); }
    finally{ $('go').disabled=false; }
  });
})();
</script>
</body>
</html>`;
}
