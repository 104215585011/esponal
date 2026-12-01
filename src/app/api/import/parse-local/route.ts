// Timestamp: 2026-12-02 04:45
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { getAuthedUserId } from "@/lib/api-auth";
import { getAuthOptions } from "@/lib/auth";
import { parseEpubForReader } from "@/lib/import/epub";
import { parsePdfForReader } from "@/lib/import/pdf";
import { checkRateLimit, getRetryAfterSec, uploadLimiter } from "@/lib/ratelimit";
import { presignDelete, presignGet, presignPut } from "@/lib/storage/cos";

export const runtime = "nodejs";
export const maxDuration = 60;

const MAX_INLINE_PARSE_BYTES = 4 * 1024 * 1024;
const MAX_TMP_PARSE_BYTES = 100 * 1024 * 1024;

async function resolveUserId(request: Request) {
  const fromBearer = await getAuthedUserId(request);
  if (fromBearer) return fromBearer;
  const session = await getServerSession(getAuthOptions());
  const id = (session?.user as { id?: unknown } | undefined)?.id;
  return typeof id === "string" ? id : null;
}

async function parseBytes(kind: "epub" | "pdf", bytes: Uint8Array) {
  if (kind === "epub") {
    const { chapters } = parseEpubForReader(bytes);
    return { chapters, unitCount: chapters.length };
  }
  const { pages, unitCount } = await parsePdfForReader(bytes);
  return { pages, unitCount };
}

/**
 * POST /api/import/parse-local
 * 为移动端纯本地 PDF / EPUB 提供一次性无状态文本解析（不入库、不占 300MB 云端额度，移动端拿到后本地永久缓存）：
 * 1) FormData(file, kind) -> ≤4MB 直接解析返回 chapters/pages
 * 2) JSON { action: "presign", kind, sizeBytes } -> 签发 tmp-parse/<userId>/... 临时 PUT URL
 * 3) JSON { action: "parse", kind, tmpOssKey } -> 从临时 OSS 拉取解析并立即删除临时对象
 */
export async function POST(request: Request) {
  const userId = await resolveUserId(request);
  if (!userId) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const rateLimit = await checkRateLimit(uploadLimiter, request, userId);
  if (!rateLimit.allowed) {
    const retryAfterSec = getRetryAfterSec(rateLimit.reset);
    return NextResponse.json(
      { error: "rate_limited", message: "解析过于频繁，请稍后再试", retryAfterSec },
      { status: 429, headers: { "Retry-After": String(retryAfterSec) } }
    );
  }

  const contentTypeHeader = (request.headers.get("content-type") ?? "").toLowerCase();
  if (contentTypeHeader.includes("multipart/form-data")) {
    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return NextResponse.json({ error: "invalid_form_data" }, { status: 400 });
    }
    const file = form.get("file");
    if (!file || typeof file === "string" || typeof (file as Blob).arrayBuffer !== "function") {
      return NextResponse.json({ error: "missing_file" }, { status: 400 });
    }
    const blob = file as Blob & { name?: unknown };
    const name = typeof blob.name === "string" ? blob.name.toLowerCase() : "";
    const rawKind = String(form.get("kind") ?? "").toLowerCase();
    const kind =
      rawKind === "pdf" || name.endsWith(".pdf")
        ? "pdf"
        : rawKind === "epub" || name.endsWith(".epub")
          ? "epub"
          : null;
    if (!kind) {
      return NextResponse.json({ error: "unsupported_kind" }, { status: 400 });
    }
    const buf = new Uint8Array(await blob.arrayBuffer());
    if (buf.byteLength === 0 || buf.byteLength > MAX_INLINE_PARSE_BYTES) {
      return NextResponse.json({ error: "file_too_large" }, { status: 413 });
    }
    try {
      return NextResponse.json(await parseBytes(kind, buf));
    } catch {
      return NextResponse.json({ error: `${kind}_parse_failed` }, { status: 422 });
    }
  }

  let body: { action?: unknown; kind?: unknown; sizeBytes?: unknown; tmpOssKey?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const kind = body.kind === "pdf" || body.kind === "epub" ? body.kind : null;
  if (!kind) {
    return NextResponse.json({ error: "unsupported_kind" }, { status: 400 });
  }

  if (body.action === "presign") {
    const sizeBytes = typeof body.sizeBytes === "number" ? body.sizeBytes : Number(body.sizeBytes);
    if (!Number.isFinite(sizeBytes) || sizeBytes <= 0 || sizeBytes > MAX_TMP_PARSE_BYTES) {
      return NextResponse.json({ error: "invalid_size" }, { status: 400 });
    }
    const contentType = kind === "pdf" ? "application/pdf" : "application/epub+zip";
    const tmpOssKey = `tmp-parse/${userId}/${randomUUID().replace(/-/g, "")}.${kind}`;
    try {
      const uploadUrl = await presignPut({ key: tmpOssKey, contentType, expiresSeconds: 300 });
      return NextResponse.json({ uploadUrl, tmpOssKey, contentType });
    } catch {
      return NextResponse.json({ error: "storage_unconfigured" }, { status: 503 });
    }
  }

  if (body.action === "parse") {
    const tmpOssKey = typeof body.tmpOssKey === "string" ? body.tmpOssKey.trim() : "";
    if (!tmpOssKey.startsWith(`tmp-parse/${userId}/`)) {
      return NextResponse.json({ error: "invalid_tmp_key" }, { status: 400 });
    }
    try {
      const getUrl = await presignGet({ key: tmpOssKey, expiresSeconds: 300 });
      const res = await fetch(getUrl, { cache: "no-store" });
      if (!res.ok) {
        return NextResponse.json({ error: "source_unavailable" }, { status: 502 });
      }
      const bytes = new Uint8Array(await res.arrayBuffer());
      return NextResponse.json(await parseBytes(kind, bytes));
    } catch {
      return NextResponse.json({ error: `${kind}_parse_failed` }, { status: 422 });
    } finally {
      try {
        const delUrl = await presignDelete({ key: tmpOssKey, expiresSeconds: 120 });
        await fetch(delUrl, { method: "DELETE" });
      } catch {
        // Best-effort temp cleanup
      }
    }
  }

  return NextResponse.json({ error: "unsupported_action" }, { status: 400 });
}
