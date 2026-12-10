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
<title>BUYMO 発信システム</title>
<style>
  :root{--bg:#0f1115;--card:#1b1f27;--fg:#f4f6fb;--mut:#9aa3b2;--line:#2a2f3a;--accent:#2f6fed;--ok:#1f9d57;--ng:#d6433b;--warn:#c9972b;}
  @media (prefers-color-scheme: light){:root{--bg:#f3f5f9;--card:#fff;--fg:#111418;--mut:#5a6473;--line:#e2e6ee;}}
  *{box-sizing:border-box;-webkit-tap-highlight-color:transparent;}
  body{margin:0;background:var(--bg);color:var(--fg);font-family:system-ui,-apple-system,"Hiragino Kaku Gothic ProN","Noto Sans JP",sans-serif;display:flex;justify-content:center;}
  .wrap{width:100%;max-width:820px;padding:16px;}
  h1{font-size:18px;margin:8px 0 2px;}
  .sub{color:var(--mut);font-size:12px;margin:0 0 12px;line-height:1.6;}
  .card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:14px;margin-bottom:12px;}
  label{font-size:12px;color:var(--mut);display:block;margin-bottom:5px;}
  input,select,textarea{width:100%;font-size:16px;padding:10px 12px;border-radius:10px;border:1px solid var(--line);background:transparent;color:var(--fg);}
  textarea{min-height:76px;resize:vertical;}
  .btn{font-size:15px;font-weight:700;padding:11px 14px;border-radius:10px;border:none;cursor:pointer;color:#fff;background:var(--accent);}
  .btn.ok{background:var(--ok);} .btn.sm{font-size:13px;padding:8px 10px;}
  .btn.ghost{background:transparent;color:var(--mut);border:1px solid var(--line);font-weight:500;}
  .row{display:flex;gap:8px;flex-wrap:wrap;align-items:center;}
  .grow{flex:1;min-width:120px;}
  table{width:100%;border-collapse:collapse;font-size:13px;}
  th,td{padding:8px 6px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top;}
  th{color:var(--mut);font-weight:600;font-size:11px;}
  .pill{display:inline-block;font-size:11px;padding:2px 8px;border-radius:999px;border:1px solid var(--line);color:var(--mut);}
  .err{color:var(--ng);font-size:13px;margin-top:6px;min-height:16px;}
  .ok{color:var(--ok);}
  .hidden{display:none;}
  .chips{display:flex;gap:6px;flex-wrap:wrap;margin:8px 0;}
  .chip{font-size:12px;padding:5px 10px;border-radius:999px;border:1px solid var(--line);background:transparent;color:var(--fg);cursor:pointer;}
  .chip.on{background:var(--accent);color:#fff;border-color:var(--accent);}
  details summary{cursor:pointer;font-size:13px;color:var(--accent);}
  .muted{color:var(--mut);font-size:12px;}
  .name{font-weight:700;} .sel{font-size:12px;padding:6px 8px;}
</style>
</head>
<body>
<div class="wrap">
  <h1>📇 BUYMO 発信システム</h1>
  <p class="sub">名簿から相手を選んで発信します。発信すると<b>あなたの携帯が鳴り</b>、出ると相手につながります（相手には会社番号を表示）。</p>

  <div class="card" id="gate">
    <label>閲覧キー</label>
    <input id="key" type="password" placeholder="キーを入力" autocomplete="off" />
    <label style="margin-top:10px">あなたの携帯番号（発信時に鳴る番号）</label>
    <input id="staff" type="tel" inputmode="tel" placeholder="09012345678" />
    <button class="btn" id="go" style="width:100%;margin-top:12px">開く</button>
    <div class="err" id="gerr"></div>
  </div>

  <div id="main" class="hidden">
    <div class="card">
      <div class="row">
        <input class="grow" id="q" placeholder="名前・会社・電話で検索" />
        <select class="sel" id="fstatus"><option value="">全ステータス</option></select>
        <button class="btn sm" id="search">検索</button>
      </div>
      <div class="chips" id="sumchips"></div>
    </div>

    <details class="card">
      <summary>＋ 連絡先を追加 / 名簿を取り込む（CSV貼り付け）</summary>
      <div style="margin-top:10px">
        <label>1件ずつ追加</label>
        <div class="row">
          <input class="grow" id="a_name" placeholder="名前" />
          <input class="grow" id="a_phone" placeholder="電話番号" />
        </div>
        <div class="row" style="margin-top:6px">
          <input class="grow" id="a_company" placeholder="会社（任意）" />
          <input class="grow" id="a_cat" placeholder="カテゴリ（任意）" />
          <button class="btn ok sm" id="add1">追加</button>
        </div>
        <label style="margin-top:12px">まとめて取り込み（1行1件：名前,電話,会社,カテゴリ,メモ）</label>
        <textarea id="bulk" placeholder="山田太郎,09012345678,山田商店,見込み,前回不在&#10;佐藤花子,0801234****,,既存,"></textarea>
        <button class="btn sm" id="addbulk" style="margin-top:6px">取り込む</button>
        <div class="err" id="aerr"></div>
      </div>
    </details>

    <div class="card">
      <table>
        <thead><tr><th>相手</th><th>状態</th><th style="text-align:right">操作</th></tr></thead>
        <tbody id="rows"></tbody>
      </table>
      <div class="muted" id="count" style="margin-top:8px"></div>
    </div>
  </div>
</div>
<script>
(function(){
  var $=function(i){return document.getElementById(i);};
  var KEY='',STAFF='',LABELS={};
  try{var sk=localStorage.getItem('buymo_list_key'); if(sk)$('key').value=sk; var sp=localStorage.getItem('buymo_staff_phone'); if(sp)$('staff').value=sp;}catch(_){}
  function qs(extra){ return '?key='+encodeURIComponent(KEY)+(extra||''); }
  async function api(path, opts){ var r=await fetch(path, opts); var d=await r.json().catch(function(){return{};}); return {r:r,d:d}; }
  function esc(s){ return (s==null?'':String(s)).replace(/[&<>]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;'}[c];}); }
  function mask(p){ if(!p)return'';p=String(p); return p; }

  async function open(){
    KEY=$('key').value.trim(); STAFF=$('staff').value.trim();
    if(!KEY){ $('gerr').textContent='キーを入力してください'; return; }
    if(!STAFF){ $('gerr').textContent='あなたの携帯番号を入力してください'; return; }
    var res=await api('/api/outbound/contacts'+qs());
    if(!res.r.ok){ $('gerr').textContent=(res.d&&res.d.message)||'開けませんでした'; return; }
    try{localStorage.setItem('buymo_list_key',KEY);localStorage.setItem('buymo_staff_phone',STAFF);}catch(_){}
    $('gate').classList.add('hidden'); $('main').classList.remove('hidden');
    LABELS=res.d.status_labels||{};
    var fs=$('fstatus'); Object.keys(LABELS).forEach(function(k){var o=document.createElement('option');o.value=k;o.textContent=LABELS[k];fs.appendChild(o);});
    render(res.d);
  }
  async function reload(){ var res=await api('/api/outbound/contacts'+qs('&status='+encodeURIComponent($('fstatus').value)+'&q='+encodeURIComponent($('q').value))); if(res.r.ok) render(res.d); }
  function render(d){
    var s=d.summary||{by_status:{},total:0};
    var chips=$('sumchips'); chips.innerHTML='<span class="pill">合計 '+s.total+'件</span>';
    Object.keys(s.by_status||{}).forEach(function(k){ chips.innerHTML+=' <span class="pill">'+(LABELS[k]||k)+' '+s.by_status[k]+'</span>'; });
    var tb=$('rows'); tb.innerHTML='';
    (d.contacts||[]).forEach(function(c){
      var tr=document.createElement('tr');
      var opts=Object.keys(LABELS).map(function(k){return '<option value="'+k+'"'+(((c.status||'active')===k)?' selected':'')+'>'+LABELS[k]+'</option>';}).join('');
      tr.innerHTML=
        '<td><div class="name">'+esc(c.name||'（名前なし）')+'</div>'+
          '<div class="muted">'+esc(c.company||'')+(c.company&&c.phone_number?' / ':'')+esc(c.phone_number||'')+'</div>'+
          (c.category?'<div class="muted">['+esc(c.category)+']</div>':'')+
          '<div class="muted" style="margin-top:4px">'+esc(c.note||'')+'</div></td>'+
        '<td><select class="sel st" data-id="'+c.id+'">'+opts+'</select></td>'+
        '<td style="text-align:right white-space:nowrap">'+
          (c.phone_number?'<button class="btn ok sm callbtn" data-id="'+c.id+'" data-to="'+esc(c.phone_number)+'" data-name="'+esc(c.name||'')+'">発信</button> ':'')+
          '<button class="btn ghost sm memobtn" data-id="'+c.id+'">メモ</button></td>';
      tb.appendChild(tr);
    });
    $('count').textContent=(d.contacts||[]).length+'件表示';
    bind();
  }
  function bind(){
    document.querySelectorAll('.callbtn').forEach(function(b){ b.onclick=async function(){
      if(!confirm(b.getAttribute('data-name')+'（'+b.getAttribute('data-to')+'）に発信します。まずあなたの携帯（'+STAFF+'）が鳴ります。よろしいですか？')) return;
      b.disabled=true; b.textContent='発信中…';
      var res=await api('/api/outbound/call'+qs(),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({staff:STAFF,to:b.getAttribute('data-to'),contact_id:b.getAttribute('data-id')})});
      b.disabled=false; b.textContent='発信';
      alert(res.r.ok? '📞 発信しました。あなたの携帯が鳴ります。出てお待ちください。' : '⚠ '+((res.d&&res.d.message)||'発信失敗'));
    };});
    document.querySelectorAll('.st').forEach(function(sel){ sel.onchange=async function(){
      await api('/api/outbound/contacts/'+sel.getAttribute('data-id')+qs(),{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({status:sel.value})});
      reload();
    };});
    document.querySelectorAll('.memobtn').forEach(function(b){ b.onclick=async function(){
      var m=prompt('メモを入力（上書き）'); if(m===null) return;
      await api('/api/outbound/contacts/'+b.getAttribute('data-id')+qs(),{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({note:m})});
      reload();
    };});
  }
  $('go').onclick=open;
  $('search').onclick=reload;
  $('q').addEventListener('keydown',function(e){if(e.key==='Enter')reload();});
  $('fstatus').onchange=reload;
  $('add1').onclick=async function(){
    var name=$('a_name').value.trim(), phone=$('a_phone').value.trim();
    if(!name&&!phone){ $('aerr').textContent='名前か電話を入力してください'; return; }
    var res=await api('/api/outbound/contacts'+qs(),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:name,phone_number:phone,company:$('a_company').value.trim(),category:$('a_cat').value.trim()})});
    if(res.r.ok){ $('a_name').value='';$('a_phone').value='';$('a_company').value='';$('a_cat').value=''; $('aerr').textContent=''; reload(); } else $('aerr').textContent=(res.d&&res.d.message)||'追加失敗';
  };
  $('addbulk').onclick=async function(){
    var t=$('bulk').value.trim(); if(!t){ $('aerr').textContent='貼り付けてください'; return; }
    var res=await api('/api/outbound/contacts'+qs(),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({bulk:t})});
    if(res.r.ok){ $('bulk').value=''; $('aerr').textContent=''; alert(res.d.created+'件を取り込みました'); reload(); } else $('aerr').textContent=(res.d&&res.d.message)||'取り込み失敗';
  };
})();
</script>
</body>
</html>`;
}
