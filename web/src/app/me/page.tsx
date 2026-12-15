import { Icon } from "@/components/icons";
import Link from "next/link";
import { redirect } from "next/navigation";
import type { Metadata } from "next";
import { createClient } from "@/lib/supabase/server";
import { Brand } from "@/components/brand";
import { SignOutButton } from "@/components/auth/sign-out-button";

export const metadata: Metadata = { title: "マイページ" };

const ROLE_LABEL: Record<string, string> = {
  visitor: "Visitor",
  beginner: "Beginner",
  local: "Local",
  staff: "Staff",
  admin: "Admin",
};

export default async function MePage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) redirect("/login?next=/me");

  const { data: member } = await supabase
    .from("members")
    .select("display_name, handle, role, plan, email, bio, rules_ack_at")
    .eq("id", user.id)
    .single();

  return (
    <div className="min-h-screen bg-foam">
      <header className="flex items-center justify-between border-b border-navy/10 bg-white px-6 py-4">
        <Brand />
        <SignOutButton />
      </header>

      <main className="mx-auto max-w-2xl px-6 py-12">
        <h1 className="text-2xl font-semibold text-navy">マイページ</h1>
        <p className="mt-1 text-sm text-navy/60">
          こんにちは、{member?.display_name ?? "ゲスト"}さん🌊
        </p>

        <nav className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <MeLink href="/me/edit" label="プロフィール編集" />
          <MeLink href="/me/posts" label="自分の投稿" />
          <MeLink href="/me/skills" label="自分のスキル" />
          <MeLink href="/me/instructor" label="講師プロフィール" />
        </nav>

        <div className="mt-8 rounded-2xl border border-navy/10 bg-white p-6 shadow-sm">
          <div className="flex flex-wrap gap-2">
            <span className="rounded-full bg-ocean/10 px-3 py-1 text-xs font-medium text-ocean">
              種別：{ROLE_LABEL[member?.role ?? "beginner"]}
            </span>
            <span className="rounded-full bg-teal/10 px-3 py-1 text-xs font-medium text-teal">
              プラン：{member?.plan === "premium" ? "Premium" : "Free"}
            </span>
            {member?.rules_ack_at ? (
              <span className="rounded-full bg-teal/15 px-3 py-1 text-xs font-medium text-teal">
                <Icon name="lifebuoy" size={14} className="mr-1" />
                海のルール 学習済み
              </span>
            ) : (
              <Link
                href="/rules"
                className="rounded-full border border-navy/15 px-3 py-1 text-xs text-navy/50 hover:border-ocean hover:text-ocean"
              >
                海のルールを学ぶ →
              </Link>
            )}
          </div>

          <dl className="mt-6 space-y-4 text-sm">
            <div>
              <dt className="text-navy/50">表示名</dt>
              <dd className="text-navy">{member?.display_name ?? "—"}</dd>
            </div>
            <div>
              <dt className="text-navy/50">メールアドレス</dt>
              <dd className="text-navy">{member?.email ?? user.email}</dd>
            </div>
            <div>
              <dt className="text-navy/50">自己紹介</dt>
              <dd className="text-navy">{member?.bio ?? "まだ設定されていません。"}</dd>
            </div>
          </dl>
        </div>

        {member?.role === "staff" || member?.role === "admin" ? (
          <Link
            href="/admin"
            className="mt-6 inline-block rounded-lg border border-navy/15 px-4 py-2 text-sm text-navy/70 transition hover:border-ocean hover:text-ocean"
          >
            運営管理画面へ →
          </Link>
        ) : null}
      </main>
    </div>
  );
}

function MeLink({ href, label }: { href: string; label: string }) {
  return (
    <Link
      href={href}
      className="rounded-xl border border-navy/10 bg-white p-3 text-center text-sm font-medium text-navy/70 transition hover:border-ocean hover:text-ocean"
    >
      {label}
    </Link>
  );
}
