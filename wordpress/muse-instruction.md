【作業依頼：carmelonline.jp フッター修正】

■ 対象
carmelonline.jp（WordPress／WPBakery）の全ページ共通フッター

■ やること（概要）
フッターの「お問い合わせ」列を丸ごと削除し、代わりに「買取フォーム」列に差し替える。

■ 変更の詳細
1) 削除する列：見出し「お問い合わせ」とその中身すべて
   - 「LINEで相談する」ボタン
   - 「お電話でのお問い合わせ 050-1793-5554」
   - 「受付時間 10:00〜18:00」

2) 新しく表示する列（上記の位置に差し替え）
   - 見出し：買取フォーム
   - ボタン：「無料査定依頼フォーム」
   - リンク先：無料査定依頼（買取）フォームのページ
       ※公開ページの正式URLがあればそれを使用。
       　不明な場合は暫定で /?page_id=2786 でも可（= 無料査定依頼ページ）。
   - ボタンの見た目：サイトのオレンジCTAに合わせる（背景 #f5821f 系・白文字・角丸）

3) 変更しないもの（そのまま維持）
   - 「サービス一覧」「お役立ち情報」「会社情報」の3列
   - 「加盟店募集」オレンジボタン

■ 実装方法
footer.php（子テーマ）を直接編集できる場合は、該当列のマークアップを
上記の内容に書き換えてください（テーマ更新で消えないよう子テーマ推奨）。

直接編集が難しい場合は、WPCode の JavaScript スニペット（Site Wide Footer / wp_footer）
＋ 追加CSS で差し替えできます。見出しテキスト「お問い合わせ」を手がかりに
対象列を特定するので、テーマのクラス名に依存せず全ページで動作します。

----- WPCode: JavaScript Snippet（Location: Site Wide Footer） -----
(function () {
  var FORM_URL  = '/?page_id=2786';   // ★ 公開済みの無料査定依頼ページURLに変更推奨
  var BTN_LABEL = '無料査定依頼フォーム';
  var HEADING   = '買取フォーム';

  function swap() {
    var footer = document.querySelector('footer')
      || document.querySelector('#colophon')
      || document.querySelector('.site-footer')
      || document.querySelector('.footer');
    if (!footer || footer.dataset.kaitoriDone) return;

    var nodes = footer.querySelectorAll('h1,h2,h3,h4,h5,h6,p,div,span,strong,b');
    var heading = null;
    for (var i = 0; i < nodes.length; i++) {
      if (nodes[i].children.length === 0 &&
          (nodes[i].textContent || '').trim() === 'お問い合わせ') {
        heading = nodes[i]; break;
      }
    }
    if (!heading) return;

    var col = heading.parentElement;
    if (!col) return;

    col.innerHTML = '';
    var h = document.createElement(heading.tagName);
    if (heading.className) h.className = heading.className;
    h.textContent = HEADING;
    col.appendChild(h);

    var btn = document.createElement('a');
    btn.href = FORM_URL;
    btn.className = 'carmel-kaitori-btn';
    btn.textContent = BTN_LABEL;
    col.appendChild(btn);

    footer.dataset.kaitoriDone = '1';
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', swap);
  } else { swap(); }
})();
----- ここまで -----

----- 追加CSS（外観→カスタマイズ→追加CSS、または WPCode の CSS Snippet） -----
.carmel-kaitori-btn{
  display:inline-block;margin-top:8px;padding:12px 22px;
  background:#f5821f;color:#fff !important;font-weight:700;
  text-decoration:none;border-radius:9999px;line-height:1.4;
  transition:opacity .2s ease;
}
.carmel-kaitori-btn:hover{opacity:.85;color:#fff !important;}
----- ここまで -----

■ 完了後の確認
- TOP・新着記事・固定ページなど複数ページでフッターの該当列が
  「買取フォーム ＋〔無料査定依頼フォーム〕ボタン」に変わっている
- ボタンから無料査定依頼フォームへ正しく遷移する
- スマホ表示でレイアウトが崩れていない
- 「サービス一覧／お役立ち情報／会社情報」の3列と「加盟店募集」ボタンは従来通り

■ 補足
- 万一フッター見出しの表記が「お問い合わせ」と完全一致しない場合（例：「お問合せ」）は、
  スニペット内の === 'お問い合わせ' を実際の表記に合わせてください。
