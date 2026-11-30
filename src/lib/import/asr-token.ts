// Timestamp: 2026-11-30 23:46
import { createHmac, timingSafeEqual } from "node:crypto";

const DEFAULT_TTL_SEC = 300;

function getSigningSecret(): string {
  const secret =
    process.env.NEXTAUTH_SECRET?.trim() ||
    process.env.MESSAGE_ENCRYPTION_KEY?.trim() ||
    "";
  return secret;
}

export function createAsrFileSignature(input: {
  documentId: string;
  userId: string;
  exp: number;
}): string | null {
  const secret = getSigningSecret();
  if (!secret) return null;
  const payload = `asr:${input.documentId}:${input.userId}:${input.exp}`;
  return createHmac("sha256", secret).update(payload).digest("hex");
}

export function buildSignedAsrFileUrl(input: {
  origin: string;
  documentId: string;
  userId: string;
  ttlSec?: number;
}): string | null {
  const cleanOrigin = input.origin.replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(cleanOrigin)) return null;
  if (/^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d+)?$/i.test(cleanOrigin)) {
    return null;
  }
  const exp = Math.floor(Date.now() / 1000) + (input.ttlSec ?? DEFAULT_TTL_SEC);
  const sig = createAsrFileSignature({
    documentId: input.documentId,
    userId: input.userId,
    exp
  });
  if (!sig) return null;
  const params = new URLSearchParams({
    asrUid: input.userId,
    asrExp: String(exp),
    asrSig: sig
  });
  return `${cleanOrigin}/api/import/${encodeURIComponent(input.documentId)}/file?${params.toString()}`;
}

export function verifyAsrFileRequest(
  request: Request,
  documentId: string
): string | null {
  try {
    const url = new URL(request.url);
    const uid = url.searchParams.get("asrUid")?.trim() ?? "";
    const expStr = url.searchParams.get("asrExp")?.trim() ?? "";
    const sig = url.searchParams.get("asrSig")?.trim() ?? "";
    if (!uid || !expStr || !sig) return null;

    const exp = Number(expStr);
    if (!Number.isSafeInteger(exp) || exp < Math.floor(Date.now() / 1000)) {
      return null;
    }

    const expected = createAsrFileSignature({ documentId, userId: uid, exp });
    if (!expected || expected.length !== sig.length) return null;

    const ok = timingSafeEqual(Buffer.from(expected, "utf8"), Buffer.from(sig, "utf8"));
    return ok ? uid : null;
  } catch {
    return null;
  }
}
