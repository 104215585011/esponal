// Timestamp: 2026-12-03 20:22
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { checkAdminFeature } from "@/lib/admin-policy";
import { getAuthedUserId } from "@/lib/api-auth";
import { getAuthOptions } from "@/lib/auth";
import { inferAudioExtension, inferAudioMimeType } from "@/lib/import/audio-subtitles";
import { checkUserImportStorageQuota } from "@/lib/import/quota";
import { checkRateLimit, getRetryAfterSec, uploadLimiter } from "@/lib/ratelimit";
import {
  abortOssMultipartUpload,
  completeOssMultipartUpload,
  getActiveStorageProvider,
  initiateOssMultipartUpload,
  presignOssUploadPart,
} from "@/lib/storage/cos";

export const runtime = "nodejs";

const MAX_FILE_BYTES = 100 * 1024 * 1024;
const PART_CONTENT_TYPE = "application/octet-stream";

const DOC_CONTENT_TYPES = {
  epub: "application/epub+zip",
  pdf: "application/pdf",
  audio: "audio/mpeg",
} as const;

async function resolveUserId(request: Request) {
  const fromBearer = await getAuthedUserId(request);
  if (fromBearer) return fromBearer;
  const session = await getServerSession(getAuthOptions());
  const id = (session?.user as { id?: unknown } | undefined)?.id;
  return typeof id === "string" ? id : null;
}

function choosePartSize(sizeBytes: number): number {
  // Aliyun OSS minimum part size is 100 KB; keep chunks small (256 KB for typical files)
  // so even 20-40 KB/s cross-border cellular uplinks finish every chunk well inside 60s timeout.
  if (sizeBytes > 50 * 1024 * 1024) return 1_048_576; // 1 MB
  if (sizeBytes > 15 * 1024 * 1024) return 524_288;   // 512 KB
  return 262_144; // 256 KB
}

function isOwnedMultipartKey(ossKey: string, userId: string): boolean {
  return (
    ossKey.startsWith(`imports/${userId}/`) ||
    ossKey.startsWith(`tmp-asr/${userId}/`)
  );
}

/**
 * POST /api/import/multipart
 * 阿里云 OSS 原生分片直传协调接口（支持 cloud 云端书架 与 tmp-asr 临时字幕识别）：
 * - action: "init"     -> 发起 OSS MultipartUpload 并签发全部分片 PUT URL
 * - action: "complete" -> 校验 ETag 列表并服务端合并分片
 * - action: "abort"    -> 失败/取消时清理残留分片
 */
export async function POST(request: Request) {
  const userId = await resolveUserId(request);
  if (!userId) {
    return NextResponse.json(
      { error: { code: "UNAUTHORIZED", message: "请先登录后再上传文件" } },
      { status: 401 }
    );
  }

  let body: {
    action?: unknown;
    scope?: unknown;
    filename?: unknown;
    kind?: unknown;
    mimeType?: unknown;
    sizeBytes?: unknown;
    ossKey?: unknown;
    uploadId?: unknown;
    parts?: unknown;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  if (body.action === "init") {
    if (getActiveStorageProvider() !== "aliyun-oss") {
      return NextResponse.json(
        { error: "multipart_unsupported", message: "当前存储暂不支持分片上传" },
        { status: 503 }
      );
    }

    const scope = body.scope === "tmp-asr" ? "tmp-asr" : "cloud";
    const kind = body.kind === "pdf" || body.kind === "epub" ? body.kind : "audio";
    const sizeBytes = typeof body.sizeBytes === "number" ? body.sizeBytes : Number(body.sizeBytes);
    if (!Number.isFinite(sizeBytes) || sizeBytes <= 0 || sizeBytes > MAX_FILE_BYTES) {
      return NextResponse.json({ error: "invalid_size" }, { status: 400 });
    }

    const denied = await checkAdminFeature(
      userId,
      scope === "tmp-asr" ? "subtitle" : "import",
      false
    );
    if (denied) return denied;

    const rateLimit = await checkRateLimit(uploadLimiter, request, userId);
    if (!rateLimit.allowed) {
      const retryAfterSec = getRetryAfterSec(rateLimit.reset);
      return NextResponse.json(
        { error: "rate_limited", message: "上传过于频繁，请稍后再试", retryAfterSec },
        { status: 429, headers: { "Retry-After": String(retryAfterSec) } }
      );
    }

    if (scope === "cloud") {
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
    }

    const filename = typeof body.filename === "string" ? body.filename : `file.${kind === "audio" ? "mp3" : kind}`;
    const rawMime = typeof body.mimeType === "string" ? body.mimeType.trim() : "";
    const contentType =
      kind === "audio"
        ? inferAudioMimeType(filename, rawMime)
        : rawMime || DOC_CONTENT_TYPES[kind];
    const ext =
      kind === "pdf" ? ".pdf" : kind === "epub" ? ".epub" : inferAudioExtension(filename, contentType);
    const prefix = scope === "tmp-asr" ? "tmp-asr" : "imports";
    const ossKey = `${prefix}/${userId}/${randomUUID().replace(/-/g, "")}${ext}`;

    const partSize = choosePartSize(sizeBytes);
    const partCount = Math.max(1, Math.ceil(sizeBytes / partSize));
    if (partCount > 1000) {
      return NextResponse.json({ error: "too_many_parts" }, { status: 400 });
    }

    try {
      const { uploadId } = await initiateOssMultipartUpload({ key: ossKey, contentType });
      const partUrls = Array.from({ length: partCount }, (_, idx) => {
        const partNumber = idx + 1;
        return {
          partNumber,
          url: presignOssUploadPart({
            key: ossKey,
            uploadId,
            partNumber,
            contentType: PART_CONTENT_TYPE,
            expiresSeconds: 1800,
          }),
        };
      });

      return NextResponse.json({
        ossKey,
        uploadId,
        contentType,
        partSize,
        partCount,
        partContentType: PART_CONTENT_TYPE,
        partUrls,
      });
    } catch (err) {
      return NextResponse.json(
        {
          error: "multipart_init_failed",
          message: err instanceof Error ? err.message : "初始化分片上传失败",
        },
        { status: 502 }
      );
    }
  }

  if (body.action === "complete") {
    const ossKey = typeof body.ossKey === "string" ? body.ossKey.trim() : "";
    const uploadId = typeof body.uploadId === "string" ? body.uploadId.trim() : "";
    if (!ossKey || !uploadId || !isOwnedMultipartKey(ossKey, userId)) {
      return NextResponse.json({ error: "invalid_multipart_target" }, { status: 400 });
    }
    if (!Array.isArray(body.parts) || body.parts.length === 0) {
      return NextResponse.json({ error: "missing_parts" }, { status: 400 });
    }
    const parts = body.parts
      .map((item) => {
        if (!item || typeof item !== "object") return null;
        const rec = item as { partNumber?: unknown; etag?: unknown };
        const partNumber = Number(rec.partNumber);
        const etag = typeof rec.etag === "string" ? rec.etag.trim() : "";
        if (!Number.isInteger(partNumber) || partNumber < 1 || !etag) return null;
        return { partNumber, etag };
      })
      .filter((p): p is { partNumber: number; etag: string } => p !== null);

    if (parts.length !== body.parts.length) {
      return NextResponse.json({ error: "invalid_parts" }, { status: 400 });
    }

    try {
      await completeOssMultipartUpload({ key: ossKey, uploadId, parts });
      return NextResponse.json({ ok: true, ossKey });
    } catch (err) {
      return NextResponse.json(
        {
          error: "multipart_complete_failed",
          message: err instanceof Error ? err.message : "合并分片失败",
        },
        { status: 502 }
      );
    }
  }

  if (body.action === "abort") {
    const ossKey = typeof body.ossKey === "string" ? body.ossKey.trim() : "";
    const uploadId = typeof body.uploadId === "string" ? body.uploadId.trim() : "";
    if (ossKey && uploadId && isOwnedMultipartKey(ossKey, userId)) {
      await abortOssMultipartUpload({ key: ossKey, uploadId });
    }
    return NextResponse.json({ ok: true });
  }

  return NextResponse.json({ error: "unsupported_action" }, { status: 400 });
}
