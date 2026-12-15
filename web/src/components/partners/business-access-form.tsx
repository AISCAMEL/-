"use client";

import { useState } from "react";
import Link from "next/link";
import { Field, SubmitButton, Notice } from "@/components/ui/form";
import { PARTNER_CATEGORIES } from "@/lib/partners";
import { DEMO } from "@/lib/demo";
import { createClient } from "@/lib/supabase/client";

type Mode = "login" | "apply";

const CATEGORY_LABEL = Object.fromEntries(PARTNER_CATEGORIES.map((c) => [c.key, c.label]));

/**
 * 事業者向け：新規掲載の申込（＋デモ時のみ事業者ログインの体験）。
 * 本番（Supabase 接続時）は申込内容を inquiries（お問い合わせ）に保存し、
 * 運営が /admin/inquiries で確認して掲載する。事業者ログインはデモ表示のみ。
 */
export function BusinessAccessForm() {
  const [mode, setMode] = useState<Mode>("apply");
  const [done, setDone] = useState<Mode | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setPending(true);

    if (DEMO) {
      // デモ：ネットワークに出ず、受付済みの状態にする
      setTimeout(() => {
        setPending(false);
        setDone(mode);
      }, 400);
      return;
    }

    const f = new FormData(e.currentTarget);
    const get = (k: string) => String(f.get(k) ?? "").trim();
    const shop = get("shop");
    const category = get("category");
    const contact = get("contact_name");
    const email = get("email");
    const phone = get("phone");
    if (!shop || !category || !contact || !email) {
      setPending(false);
      setError("店名・カテゴリ・ご担当者名・メールアドレスをご入力ください。");
      return;
    }
    const { error: insertError } = await createClient()
      .from("inquiries")
      .insert({
        name: contact,
        email,
        category: "周辺ガイド掲載申込",
        body: [
          "【周辺ガイド 掲載申込】",
          `店名・事業者名：${shop}`,
          `カテゴリ：${CATEGORY_LABEL[category] ?? category}`,
          `ご担当者名：${contact}`,
          `電話番号：${phone || "（未記入）"}`,
        ].join("\n"),
      });
    setPending(false);
    if (insertError) {
      setError("送信に失敗しました。時間をおいて再度お試しください。");
      return;
    }
    setDone("apply");
  }

  if (done) {
    return (
      <Notice kind="success">
        {done === "apply"
          ? `掲載のお申し込みを受け付けました${DEMO ? "（デモ）" : ""}。担当より2〜3営業日でご連絡します。掲載は無料です。`
          : "ログインしました（デモ）。ダッシュボードで掲載内容・特典・営業時間を編集できます。"}
      </Notice>
    );
  }

  return (
    <div>
      {/* タブ（事業者ログインはデモ表示のみ） */}
      {DEMO ? (
      <div className="grid grid-cols-2 gap-1 rounded-xl bg-navy/5 p-1">
        <button
          type="button"
          onClick={() => setMode("apply")}
          className={`rounded-lg px-3 py-2 text-sm font-medium transition ${
            mode === "apply" ? "bg-white text-navy shadow-sm" : "text-navy/55 hover:text-navy"
          }`}
        >
          新規掲載（無料）
        </button>
        <button
          type="button"
          onClick={() => setMode("login")}
          className={`rounded-lg px-3 py-2 text-sm font-medium transition ${
            mode === "login" ? "bg-white text-navy shadow-sm" : "text-navy/55 hover:text-navy"
          }`}
        >
          事業者ログイン
        </button>
      </div>
      ) : null}

      <form onSubmit={onSubmit} className={`${DEMO ? "mt-5" : ""} space-y-4`}>
        {DEMO ? (
          <Notice kind="info">これはデモ画面です。実際の送信・認証は行われません。</Notice>
        ) : null}
        {error ? <Notice kind="error">{error}</Notice> : null}

        {mode === "apply" ? (
          <>
            <Field name="shop" label="店名・事業者名" required placeholder="例：岩沢の宿 うみやど" autoComplete="organization" />
            <label className="block">
              <span className="mb-1.5 block text-sm font-medium text-navy/80">カテゴリ</span>
              <select
                name="category"
                required
                defaultValue=""
                className="w-full rounded-lg border border-navy/15 bg-white px-3.5 py-2.5 text-navy outline-none transition focus:border-ocean focus:ring-2 focus:ring-ocean/20"
              >
                <option value="" disabled>
                  選択してください
                </option>
                {PARTNER_CATEGORIES.map((c) => (
                  <option key={c.key} value={c.key}>
                    {c.emoji} {c.label}
                  </option>
                ))}
              </select>
            </label>
            <Field name="contact_name" label="ご担当者名" required placeholder="例：山田 太郎" autoComplete="name" />
            <Field name="email" label="メールアドレス" type="email" required placeholder="you@example.com" autoComplete="email" />
            <Field name="phone" label="電話番号" type="tel" placeholder="0240-00-0000" autoComplete="tel" />
            <SubmitButton pending={pending}>無料で掲載を申し込む</SubmitButton>
            {DEMO ? null : (
              <p className="text-xs text-navy/50">
                掲載中の内容（営業時間・写真・特典）の変更・掲載停止は{" "}
                <Link href="/contact" className="text-ocean hover:underline">
                  お問い合わせ
                </Link>
                からご連絡ください。
              </p>
            )}
          </>
        ) : (
          <>
            <Field label="メールアドレス" type="email" required placeholder="you@example.com" autoComplete="email" />
            <Field label="パスワード" type="password" required autoComplete="current-password" />
            <SubmitButton pending={pending}>ログイン</SubmitButton>
          </>
        )}
      </form>
    </div>
  );
}
