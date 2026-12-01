// Timestamp: 2026-12-01 20:56
import Link from "next/link";
import { redirect } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { getServerSession } from "next-auth";
import { getAuthOptions } from "@/lib/auth";
import { getUserImportStorageQuotaSummary } from "@/lib/import/quota";
import { UnifiedImportClient } from "./UnifiedImportClient";

export const dynamic = "force-dynamic";

function getUserId(session: unknown) {
  const maybeSession = session as { user?: { id?: unknown } } | null;
  return maybeSession?.user && typeof maybeSession.user.id === "string"
    ? maybeSession.user.id
    : null;
}

export default async function ImportPage() {
  const session = await getServerSession(getAuthOptions());
  const userId = getUserId(session);
  if (!userId) {
    redirect("/auth/sign-in?callbackUrl=/import");
  }
  const storageQuota = await getUserImportStorageQuotaSummary(userId);

  return (
    <main className="min-h-screen bg-app px-4 pb-24 pt-6 md:px-6 md:pb-16 md:pt-8">
      <div className="mx-auto flex w-full max-w-2xl items-center justify-between">
        <Link
          className="inline-flex min-h-[44px] items-center gap-1 rounded-full pr-3 text-sm font-semibold text-zinc-600 active:text-zinc-950"
          href="/vocab"
        >
          <ChevronLeft className="h-4 w-4" aria-hidden />
          返回语料库
        </Link>
        <Link
          className="inline-flex min-h-[44px] items-center rounded-full px-3 text-sm font-semibold text-brand-600 active:text-brand-700"
          href="/import/library"
        >
          我的导入库
        </Link>
      </div>
      <UnifiedImportClient storageQuota={storageQuota} userId={userId} />
    </main>
  );
}
