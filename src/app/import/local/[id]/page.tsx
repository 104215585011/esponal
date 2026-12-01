// Timestamp: 2026-12-01 20:56
import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { getAuthOptions } from "@/lib/auth";
import { LocalImportViewerClient } from "./LocalImportViewerClient";

export const dynamic = "force-dynamic";

function getUserId(session: unknown) {
  const maybeSession = session as { user?: { id?: unknown } } | null;
  return maybeSession?.user && typeof maybeSession.user.id === "string"
    ? maybeSession.user.id
    : null;
}

export default async function LocalImportReaderPage({
  params,
}: {
  params: { id: string };
}) {
  const session = await getServerSession(getAuthOptions());
  const userId = getUserId(session);

  if (!userId) {
    redirect(`/auth/sign-in?callbackUrl=/import/local/${params.id}`);
  }

  return <LocalImportViewerClient localId={params.id} userId={userId} />;
}
