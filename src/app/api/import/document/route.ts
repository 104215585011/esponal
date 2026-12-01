// Timestamp: 2026-12-01 15:42
import { checkAdminFeature } from "@/lib/admin-policy";
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { getAuthedUserId } from "@/lib/api-auth";
import { getAuthOptions } from "@/lib/auth";
import { inferAudioMimeType, sanitizeTranscriptCues } from "@/lib/import/audio-subtitles";
import { checkUserImportStorageQuota } from "@/lib/import/quota";
import { createImportedDocument } from "@/lib/import/service";
import { resolveRequestLanguage } from "@/lib/languages";

function getUserId(session: unknown) {
  const maybeSession = session as { user?: { id?: unknown } } | null;
  return maybeSession?.user && typeof maybeSession.user.id === "string"
    ? maybeSession.user.id
    : null;
}

export async function POST(request: Request) {
  const userId =
    (await getAuthedUserId(request)) ??
    getUserId(await getServerSession(getAuthOptions()));

  if (!userId) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  let body: {
    title?: unknown;
    kind?: unknown;
    ossKey?: unknown;
    sizeBytes?: unknown;
    unitCount?: unknown;
    folder?: unknown;
    mimeType?: unknown;
    durationSec?: unknown;
    language?: unknown;
    lastPosition?: unknown;
    transcript?: unknown;
  };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  if (body.kind !== "epub" && body.kind !== "pdf" && body.kind !== "audio") {
    return NextResponse.json({ error: "unsupported_file_type" }, { status: 400 });
  }

  const ossKey = typeof body.ossKey === "string" ? body.ossKey.trim() : "";
  if (!ossKey.startsWith(`imports/${userId}/`)) {
    return NextResponse.json({ error: "invalid_oss_key" }, { status: 400 });
  }

  const sizeBytes = typeof body.sizeBytes === "number" ? body.sizeBytes : Number(body.sizeBytes);
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
    return NextResponse.json({ error: "invalid_size" }, { status: 400 });
  }

  const title = typeof body.title === "string" && body.title.trim()
    ? body.title.trim()
    : "Imported document";
  const unitCount = typeof body.unitCount === "number" && Number.isFinite(body.unitCount)
    ? Math.max(0, Math.floor(body.unitCount))
    : 0;
  const folder = typeof body.folder === "string" && body.folder.trim() ? body.folder.trim() : null;
  const durationSec =
    typeof body.durationSec === "number" && Number.isFinite(body.durationSec) && body.durationSec > 0
      ? Math.round(body.durationSec)
      : null;
  const mimeType =
    body.kind === "audio"
      ? inferAudioMimeType(ossKey, typeof body.mimeType === "string" ? body.mimeType : "")
      : typeof body.mimeType === "string" && body.mimeType.trim()
        ? body.mimeType.trim()
        : null;
  const language = await resolveRequestLanguage(request, body.language, userId);

  const denied = await checkAdminFeature(userId, "import");
  if (denied) return denied;

  const quota = await checkUserImportStorageQuota(userId, sizeBytes);
  if (!quota.allowed) {
    return NextResponse.json(
      {
        error: quota.reason ?? "storage_quota_exceeded",
        message: quota.message,
        usedBytes: quota.usedBytes,
        maxBytes: quota.maxBytes,
        usedFiles: quota.usedFiles,
        maxFiles: quota.maxFiles,
      },
      { status: 403 }
    );
  }

  const transcript = Array.isArray(body.transcript) ? sanitizeTranscriptCues(body.transcript) : null;
  const lastPosition = typeof body.lastPosition === "string" ? body.lastPosition.trim() : null;

  const document = await createImportedDocument({
    userId,
    language,
    title,
    kind: body.kind,
    ossKey,
    sizeBytes,
    unitCount,
    folder,
    mimeType,
    durationSec,
    lastPosition,
    transcript,
  });

  return NextResponse.json({ document });
}
