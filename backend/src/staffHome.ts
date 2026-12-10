import type { FastifyInstance } from 'fastify';
import { config } from './config.js';

// スタッフ用ホーム（大元の入口）。各ツールへのリンクと稼働状況を1画面に集約。
export async function registerStaffHome(app: FastifyInstance): Promise<void> {
  app.get('/staff', async (_req, reply) => {
    reply.header('content-type', 'text/html; charset=utf-8');
    return reply.send(html());
  });
  // トップ(/)を開いたら管理画面ホームへ（404を防ぐ）。
  app.get('/', async (_req, reply) => reply.redirect('/staff'));
}

function html(): string {
  const llm = config.anthropic?.apiKey ? 'Claude' : (config.openai?.apiKey ? 'OpenAI' : '未設定');
  return `<!doctype html>
<html lang="ja"><head>
<meta charset="utf-8"/><meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>BUYMO システム ホーム</title>
<style>
  :root{--bg:#0e1116;--bg2:#141821;--card:#1b2029;--fg:#eef1f7;--mut:#99a2b2;--line:#283040;--accent:#3b82f6;--ok:#22a861;--shadow:0 1px 3px rgba(0,0,0,.35),0 10px 30px rgba(0,0,0,.25);}
  @media (prefers-color-scheme: light){:root{--bg:#eef1f6;--bg2:#e7ebf2;--card:#fff;--fg:#121722;--mut:#657085;--line:#e3e8f0;--shadow:0 1px 2px rgba(20,30,50,.06),0 10px 30px rgba(20,30,50,.08);}}
  *{box-sizing:border-box;} body{margin:0;background:linear-gradient(180deg,var(--bg2),var(--bg) 240px);color:var(--fg);font-family:system-ui,-apple-system,"Hiragino Kaku Gothic ProN","Noto Sans JP",sans-serif;min-height:100vh;display:flex;justify-content:center;}
  .wrap{width:100%;max-width:720px;padding:22px 16px 60px;}
  .hero{display:flex;align-items:center;gap:13px;margin-bottom:6px;}
  .logo{width:48px;height:48px;border-radius:14px;background:linear-gradient(135deg,var(--accent),var(--ok));display:grid;place-items:center;font-size:25px;box-shadow:var(--shadow);}
  h1{font-size:21px;margin:0;font-weight:800;} .tag{color:var(--mut);font-size:12.5px;margin-top:2px;}
  .status{display:flex;gap:8px;flex-wrap:wrap;margin:16px 0 20px;}
  .st{font-size:12px;background:var(--card);border:1px solid var(--line);border-radius:999px;padding:7px 12px;display:flex;gap:7px;align-items:center;box-shadow:var(--shadow);}
  .dot{width:8px;height:8px;border-radius:50%;background:var(--ok);box-shadow:0 0 0 3px rgba(34,168,97,.18);}
  .grid{display:grid;grid-template-columns:1fr 1fr;gap:13px;}
  @media (max-width:560px){.grid{grid-template-columns:1fr;}}
  a.tile{display:block;text-decoration:none;color:inherit;background:var(--card);border:1px solid var(--line);border-radius:18px;padding:18px;box-shadow:var(--shadow);transition:transform .08s,border-color .15s;}
  a.tile:active{transform:scale(.98);} a.tile:hover{border-color:var(--accent);}
  .ti{font-size:27px;} .tt{font-size:16px;font-weight:800;margin:9px 0 3px;} .td{font-size:12.5px;color:var(--mut);line-height:1.6;}
  .big{grid-column:1 / -1;background:linear-gradient(135deg,rgba(59,130,246,.14),rgba(34,168,97,.12));}
  .num{font-size:20px;font-weight:800;letter-spacing:.5px;margin-top:6px;}
  .foot{color:var(--mut);font-size:11.5px;margin-top:22px;line-height:1.7;}
</style></head>
<body><div class="wrap">
  <div class="hero">
    <div class="logo">📞</div>
    <div><h1>BUYMO システム</h1><div class="tag">合同会社アイズ ／ AIオペレーター24</div></div>
  </div>
  <div class="status">
    <span class="st"><span class="dot"></span>AI受付 稼働中</span>
    <span class="st"><span class="dot"></span>頭脳：${llm}</span>
    <span class="st"><span class="dot"></span>発信：準備OK</span>
  </div>

  <div class="grid">
    <div class="tile big">
      <div class="ti">🤖</div>
      <div class="tt">AI電話受付（着信）</div>
      <div class="td">お客様からの電話にAIが24時間応答。査定受付・空き提案・仮予約まで自動。営業電話はお断り。</div>
      <div class="num">050-1721-5674</div>
    </div>

    <a class="tile" href="/staff/list">
      <div class="ti">📇</div>
      <div class="tt">発信システム</div>
      <div class="td">名簿から選んでワンタップ発信。PC通話／折り返しに対応。ステータス・メモ管理。</div>
    </a>

    <a class="tile" href="/staff/costs">
      <div class="ti">💴</div>
      <div class="tt">料金ダッシュボード</div>
      <div class="td">毎月の利用料（売価）・当社原価（仕切り）・利益を自動集計。クライアント表示も。</div>
    </a>

    <a class="tile" href="/staff/callback">
      <div class="ti">📱</div>
      <div class="tt">かんたん発信（折り返し）</div>
      <div class="td">携帯が鳴って相手につながる方式。設定不要ですぐ使える。</div>
    </a>

    <a class="tile" href="/staff/phone">
      <div class="ti">🎧</div>
      <div class="tt">PC通話（ソフトフォン）</div>
      <div class="td">パソコンのマイクで直接発信。※Twilioの初期設定が必要。</div>
    </a>
  </div>

  <div class="foot">
    これが「大元のシステム」の入口です。AI受付・発信・名簿・料金のすべてが同じ本体（同じ電話番号・同じ顧客データ）で動いています。<br>
    各画面はスタッフ用の合言葉（PIN）でログインします。
  </div>
</div></body></html>`;
}
