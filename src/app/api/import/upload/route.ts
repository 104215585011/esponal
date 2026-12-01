// Timestamp: 2026-12-01 15:42
import { checkAdminFeature } from "@/lib/admin-policy";
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { getAuthedUserId } from "@/lib/api-auth";
import { getAuthOptions } from "@/lib/auth";
import {
  inferAudioExtension,
  inferAudioMimeType,
  isSupportedAudioFile
} from "@/lib/import/audio-subtitles";
import { parseEpubForReader } from "@/lib/import/epub";
import { parsePdfForReader } from "@/lib/import/pdf";
import { checkUserImportStorageQuota } from "@/lib/import/quota";
import { createImportedDocument } from "@/lib/import/service";
import { resolveRequestLanguage } from "@/lib/languages";
import { checkRateLimit, getRetryAfterSec, uploadLimiter } from "@/lib/ratelimit";

export const runtime = "nodejs";
export const maxDuration = 60;

const MAX_PROXY_UPLOAD_BYTES = 4 * 1024 * 1024;

const CONTENT_TYPES = {
  epub: "application/epub+zip",
  pdf: "application/pdf",
} as const;

function getUserId(session: unknown) {
  const maybeSession = session as { user?: { id?: unknown } } | null;
  return maybeSession?.user && typeof maybeSession.user.id === "string"
    ? maybeSession.user.id
    : null;
}

function inferKind(filename: string, mimeType: string, content?: Buffer) {
  const name = filename.toLowerCase();
  const type = mimeType.toLowerCase();
  if (name.endsWith(".epub") || type.includes("epub")) return "epub";
  if (name.endsWith(".pdf") || type === CONTENT_TYPES.pdf) return "pdf";
  if (isSupportedAudioFile(filename, mimeType)) return "audio";
  if (content && content.length >= 4) {
    if (content.subarray(0, 4).toString("ascii") === "%PDF") return "pdf";
    if (content[0] === 0x50 && content[1] === 0x4b && content[2] === 0x03 && content[3] === 0x04) {
      return "epub";
    }
    if (
      content.subarray(0, 3).toString("ascii") === "ID3" ||
      (content[0] === 0xff && (content[1] & 0xe0) === 0xe0) ||
      content.subarray(0, 4).toString("ascii") === "RIFF" ||
      content.subarray(0, 4).toString("ascii") === "OggS"
    ) {
      return "audio";
    }
  }
  return null;
}

function extensionForKind(kind: "epub" | "pdf" | "audio", filename = "", mimeType = "") {
  if (kind === "epub") return ".epub";
  if (kind === "pdf") return ".pdf";
  return inferAudioExtension(filename, mimeType);
}

function titleFromName(filename: string, title: unknown) {
  return typeof title === "string" && title.trim()
    ? title.trim()
    : filename.replace(/\.[^.]+$/, "") || "Imported document";
}

export async function POST(request: Request) {
  const userId =
    (await getAuthedUserId(request)) ??
    getUserId(await getServerSession(getAuthOptions()));

  if (!userId) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  let filename = "";
  let mimeType = "";
  let rawTitle: unknown = null;
  let rawLanguage: unknown = null;
  let rawFolder: unknown = null;
  let rawDurationSec: unknown = null;
  let inlineContent: Buffer;

  const contentTypeHeader = (request.headers.get("content-type") ?? "").toLowerCase();

  if (contentTypeHeader.includes("application/json")) {
    let body: {
      filename?: unknown;
      title?: unknown;
      mimeType?: unknown;
      language?: unknown;
      folder?: unknown;
      durationSec?: unknown;
      fileBase64?: unknown;
    };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return NextResponse.json({ error: "invalid_json" }, { status: 400 });
    }
    const base64 = typeof body.fileBase64 === "string" ? body.fileBase64.trim() : "";
    if (!base64) {
      return NextResponse.json({ error: "missing_file" }, { status: 400 });
    }
    inlineContent = Buffer.from(base64.replace(/^data:[^;]+;base64,/, ""), "base64");
    filename = typeof body.filename === "string" ? body.filename : "document.pdf";
    mimeType = typeof body.mimeType === "string" ? body.mimeType : "";
    rawTitle = body.title;
    rawLanguage = body.language;
    rawFolder = body.folder;
    rawDurationSec = body.durationSec;
  } else {
    let formData: FormData;
    try {
      formData = await request.formData();
    } catch {
      return NextResponse.json({ error: "invalid_form_data" }, { status: 400 });
    }

    const file = formData.get("file");
    if (!file || typeof file === "string" || typeof (file as Blob).arrayBuffer !== "function") {
      return NextResponse.json({ error: "missing_file" }, { status: 400 });
    }

    const blob = file as Blob & { name?: unknown };
    filename = typeof blob.name === "string" ? blob.name : "";
    mimeType = blob.type || "";
    rawTitle = formData.get("title");
    rawLanguage = formData.get("language");
    rawFolder = formData.get("folder");
    rawDurationSec = formData.get("durationSec");
    inlineContent = Buffer.from(await blob.arrayBuffer());
  }

  const kind = inferKind(filename, mimeType, inlineContent);
  if (!kind) {
    return NextResponse.json({ error: "unsupported_file_type" }, { status: 400 });
  }

  const sizeBytes = inlineContent.length;
  if (sizeBytes <= 0) {
    return NextResponse.json({ error: "invalid_size" }, { status: 400 });
  }

  if (sizeBytes > MAX_PROXY_UPLOAD_BYTES) {
    return NextResponse.json({ error: "proxy_file_too_large" }, { status: 413 });
  }

  const randomId = randomUUID().replace(/-/g, "");
  const ossKey = `inline/${userId}/${randomId}${extensionForKind(kind, filename, mimeType)}`;

  let unitCount = 0;
  if (kind === "epub") {
    try {
      const parsed = await parseEpubForReader(inlineContent);
      unitCount = parsed.chapters.length;
    } catch {
      unitCount = 0;
    }
  } else if (kind === "pdf") {
    try {
      const parsed = await parsePdfForReader(inlineContent);
      unitCount = parsed.unitCount;
    } catch {
      unitCount = 0;
    }
  }

  const language = await resolveRequestLanguage(request, rawLanguage, userId);
  const folder = typeof rawFolder === "string" && rawFolder.trim() ? rawFolder.trim() : null;
  const parsedDur = Number(rawDurationSec);
  const durationSec = Number.isFinite(parsedDur) && parsedDur > 0 ? Math.round(parsedDur) : null;
  const resolvedMime =
    kind === "audio" ? inferAudioMimeType(filename, mimeType) : CONTENT_TYPES[kind];

  const denied = await checkAdminFeature(userId, "import");
  if (denied) return denied;

  const rateLimit = await checkRateLimit(uploadLimiter, request, userId);
  if (!rateLimit.allowed) {
    const retryAfterSec = getRetryAfterSec(rateLimit.reset);
    return NextResponse.json(
      { error: "rate_limited", message: "上传过于频繁，请稍后再试", retryAfterSec },
      { status: 429, headers: { "Retry-After": String(retryAfterSec) } }
    );
  }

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

  const document = await createImportedDocument({
    userId,
    language,
    title: titleFromName(filename, rawTitle),
    kind,
    ossKey,
    sizeBytes,
    inlineContent,
    unitCount,
    folder,
    mimeType: resolvedMime,
    durationSec,
  });

  return NextResponse.json({ document });
}
