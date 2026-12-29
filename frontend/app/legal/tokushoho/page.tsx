import Link from 'next/link';
import { LegalShell, Row } from '@/components/legal';

export const metadata = { title: '特定商取引法に基づく表記 | AIオペレーター24' };

// ※ 有料サービスをオンライン販売する場合、特定商取引法に基づく表記は必須です。
export default function TokushohoPage() {
  return (
    <LegalShell title="特定商取引法に基づく表記">
      <table className="w-full border-collapse text-sm">
        <tbody>
          <Row label="販売事業者">合同会社アイズ</Row>
          <Row label="運営統括責任者">代表社員 吉田一平</Row>
          <Row label="所在地">〒979-0204 福島県いわき市四倉町細谷字大町1番</Row>
          <Row label="電話番号">050-1722-3365（受付：平日10:00〜18:00）</Row>
          <Row label="メールアドレス">info@aisjaltd.com</Row>
          <Row label="適格請求書発行事業者登録番号">T9380003004349</Row>
          <Row label="販売価格">
            各料金プランに表示の金額（受付プラン 月額3,980円／営業プラン 月額6,980円／統合プラン 月額12,800円、いずれも税込）。
            上記の基本料に加え、着信対応料（1件あたり20〜30円）・通話料（1分あたり20〜30円）が従量で加算されます。
            電話番号の種類（市外局番・フリーダイヤル等）や追加番号は別途オプション料金が加算されます。
          </Row>
          <Row label="商品代金以外の必要料金">消費税、通信回線の費用、超過通話料、オプション利用料。</Row>
          <Row label="支払方法">クレジットカード／銀行振込</Row>
          <Row label="支払時期">毎月末締めで当月のご利用分を翌月にご請求し、請求書の発行日から14日以内にお支払いいただきます。銀行振込の振込手数料はお客様のご負担となります。</Row>
          <Row label="サービス提供時期">お申込み・初期設定の完了後、順次提供を開始します。</Row>
          <Row label="返品・キャンセル">
            サービスの性質上、提供開始後の返金は原則承っておりません。解約は管理画面またはお問い合わせよりお申し付けください。
            解約はお申し出のあった当月末をもって終了します。
          </Row>
          <Row label="動作環境">最新版の Google Chrome / Safari / Microsoft Edge を推奨します。</Row>
        </tbody>
      </table>
      <p className="mt-6 text-sm text-gray-500">
        <Link href="/" className="text-brand hover:underline">トップへ戻る</Link>
      </p>
    </LegalShell>
  );
}
