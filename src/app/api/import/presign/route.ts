// Timestamp: 2026-11-30 21:21
import { checkAdminFeature } from "@/lib/admin-policy";
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { getAuthedUserId } from "@/lib/api-auth";
import { getAuthOptions } from "@/lib/auth";
import { inferAudioExtension, inferAudioMimeType } from "@/lib/import/audio-subtitles";
import { presignPut } from "@/lib/storage/cos";

const MAX_FILE_BYTES = 100 * 1024 * 1024;

const CONTENT_TYPES = {
  epub: "application/epub+zip",
  pdf: "application/pdf",
  audio: "audio/mpeg",
} as const;

function getUserId(session: unknown) {
  const maybeSession = session as { user?: { id?: unknown } } | null;
  return maybeSession?.user && typeof maybeSession.user.id === "string"
    ? maybeSession.user.id
    : null;
}

function extensionForKind(kind: "epub" | "pdf" | "audio", filename = "", contentType = "") {
  if (kind === "epub") return ".epub";
  if (kind === "pdf") return ".pdf";
  return inferAudioExtension(filename, contentType);
}

export async function POST(request: Request) {
  const userId =
    (await getAuthedUserId(request)) ??
    getUserId(await getServerSession(getAuthOptions()));

  if (!userId) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  let body: { filename?: unknown; kind?: unknown; sizeBytes?: unknown; contentType?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const kind = body.kind;
  if (kind !== "epub" && kind !== "pdf" && kind !== "audio") {
    return NextResponse.json({ error: "unsupported_file_type" }, { status: 400 });
  }

  const sizeBytes = typeof body.sizeBytes === "number" ? body.sizeBytes : Number(body.sizeBytes);
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
    return NextResponse.json({ error: "invalid_size" }, { status: 400 });
  }

  if (sizeBytes > MAX_FILE_BYTES) {
    return NextResponse.json({ error: "file_too_large" }, { status: 400 });
  }

  const denied = await checkAdminFeature(userId, "import", false);
  if (denied) return denied;

  const filename = typeof body.filename === "string" ? body.filename : "";
  const rawContentType = typeof body.contentType === "string" ? body.contentType.trim() : "";
  const randomId = randomUUID().replace(/-/g, "");
  const extension = extensionForKind(kind, filename, rawContentType);
  const ossKey = `imports/${userId}/${randomId}${extension}`;
  const contentType =
    kind === "audio"
      ? inferAudioMimeType(filename, rawContentType)
      : rawContentType || CONTENT_TYPES[kind];

  let uploadUrl: string;
  try {
    uploadUrl = await presignPut({
      key: ossKey,
      contentType,
    });
  } catch (error) {
    console.warn("[import/presign] presignPut failed:", error);
    return NextResponse.json({ error: "cos_not_configured" }, { status: 503 });
  }

  return NextResponse.json({ uploadUrl, ossKey, contentType, maxFileBytes: MAX_FILE_BYTES });
}
