// Timestamp: 2026-12-03 18:16
import { createHash, createHmac } from "node:crypto";

type PresignInput = {
  key: string;
  contentType?: string;
  responseContentDisposition?: string;
  responseContentType?: string;
  expiresSeconds?: number;
};

const DEFAULT_GET_EXPIRES_SECONDS = 900;
const DEFAULT_PUT_EXPIRES_SECONDS = 900;

type AliyunOssConfig = {
  bucket: string;
  regionHost: string;
  customDomain: string | null;
  accessKeyId: string;
  accessKeySecret: string;
};

function readRequiredEnv(name: string) {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing ${name}`);
  }
  return value;
}

function normalizeAliyunOssBucket(rawBucket: string): string {
  return rawBucket
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\.oss-[a-z0-9-]+\.aliyuncs\.com.*$/i, "")
    .replace(/^\/+|\/+$/g, "");
}

function normalizeAliyunOssRegion(rawRegion: string): string {
  const cleaned = rawRegion
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\.aliyuncs\.com.*$/i, "")
    .replace(/^.*\.(oss-[a-z0-9-]+)$/i, "$1")
    .replace(/-internal$/i, "")
    .replace(/^\/+|\/+$/g, "");
  if (!cleaned) return "";
  return cleaned.startsWith("oss-") ? cleaned : `oss-${cleaned}`;
}

function getAliyunOssConfig(): AliyunOssConfig | null {
  const bucket = normalizeAliyunOssBucket(process.env.OSS_BUCKET ?? "");
  const rawRegion = process.env.OSS_REGION?.trim() ?? "";
  const accessKeyId = process.env.OSS_ACCESS_KEY_ID?.trim() ?? "";
  const accessKeySecret = process.env.OSS_ACCESS_KEY_SECRET?.trim() ?? "";
  if (!bucket || !rawRegion || !accessKeyId || !accessKeySecret) {
    return null;
  }
  const regionHost = normalizeAliyunOssRegion(rawRegion);
  if (!regionHost) return null;
  const rawCustom = process.env.OSS_CUSTOM_DOMAIN?.trim() ?? "";
  const customDomain = rawCustom
    ? rawCustom.replace(/^https?:\/\//i, "").replace(/\/+$/g, "")
    : null;
  return {
    bucket,
    regionHost,
    customDomain,
    accessKeyId,
    accessKeySecret,
  };
}

export function getStoragePublicDiagnostics() {
  const oss = getAliyunOssConfig();
  if (oss) {
    return {
      provider: "aliyun-oss" as const,
      bucket: oss.bucket,
      regionHost: oss.regionHost,
      targetHost: oss.customDomain || `${oss.bucket}.${oss.regionHost}.aliyuncs.com`,
      rawRegionHadInternal: /-internal/i.test(process.env.OSS_REGION ?? ""),
    };
  }
  if (
    process.env.COS_SECRET_ID?.trim() &&
    process.env.COS_SECRET_KEY?.trim() &&
    process.env.COS_BUCKET?.trim() &&
    process.env.COS_REGION?.trim()
  ) {
    const bucket = process.env.COS_BUCKET.trim();
    const region = process.env.COS_REGION.trim();
    return {
      provider: "tencent-cos" as const,
      bucket,
      regionHost: region,
      targetHost: `${bucket}.cos.${region}.myqcloud.com`,
      rawRegionHadInternal: false,
    };
  }
  return {
    provider: "none" as const,
    bucket: null,
    regionHost: null,
    targetHost: null,
    rawRegionHadInternal: false,
  };
}

export function getActiveStorageProvider(): "aliyun-oss" | "tencent-cos" | "none" {
  if (getAliyunOssConfig()) return "aliyun-oss";
  if (
    process.env.COS_SECRET_ID?.trim() &&
    process.env.COS_SECRET_KEY?.trim() &&
    process.env.COS_BUCKET?.trim() &&
    process.env.COS_REGION?.trim()
  ) {
    return "tencent-cos";
  }
  return "none";
}

function hmac(key: Buffer | string, value: string) {
  return createHmac("sha256", key).update(value).digest();
}

function sha256Hex(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function formatAmzDate(date: Date) {
  return date.toISOString().replace(/[:-]|\.\d{3}/g, "");
}

function encodeKeyPath(key: string) {
  return key
    .replace(/^\/+/, "")
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function buildCanonicalQuery(params: Record<string, string>) {
  return Object.entries(params)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join("&");
}

function signingKey(secretKey: string, dateStamp: string, region: string) {
  const dateKey = hmac(`AWS4${secretKey}`, dateStamp);
  const regionKey = hmac(dateKey, region);
  const serviceKey = hmac(regionKey, "s3");
  return hmac(serviceKey, "aws4_request");
}

/**
 * Generates an Aliyun OSS V1 Query-String presigned URL.
 * Works across all OSS regions (including oss-cn-hongkong) for GET, PUT, and DELETE.
 */
function presignAliyunOss(
  method: "DELETE" | "GET" | "PUT",
  input: PresignInput,
  cfg: AliyunOssConfig
): string {
  const expiresSeconds =
    input.expiresSeconds ??
    (method === "GET" ? DEFAULT_GET_EXPIRES_SECONDS : DEFAULT_PUT_EXPIRES_SECONDS);
  const expires = Math.floor(Date.now() / 1000) + Math.max(1, Math.floor(expiresSeconds));
  const cleanKey = input.key.replace(/^\/+/, "");
  const contentType = method === "PUT" ? (input.contentType ?? "") : "";

  const subResourceParams: Record<string, string> = {};
  if (input.responseContentDisposition) {
    subResourceParams["response-content-disposition"] = input.responseContentDisposition;
  }
  if (input.responseContentType) {
    subResourceParams["response-content-type"] = input.responseContentType;
  }

  const subResourceEntries = Object.entries(subResourceParams).sort(([a], [b]) =>
    a.localeCompare(b)
  );
  const canonicalResource =
    subResourceEntries.length > 0
      ? `/${cfg.bucket}/${cleanKey}?${subResourceEntries.map(([k, v]) => `${k}=${v}`).join("&")}`
      : `/${cfg.bucket}/${cleanKey}`;

  const stringToSign = [
    method,
    "",
    contentType,
    String(expires),
    canonicalResource,
  ].join("\n");

  const signature = createHmac("sha1", cfg.accessKeySecret)
    .update(stringToSign)
    .digest("base64");

  const queryParts = [
    `OSSAccessKeyId=${encodeURIComponent(cfg.accessKeyId)}`,
    `Expires=${expires}`,
    `Signature=${encodeURIComponent(signature)}`,
    ...subResourceEntries.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`),
  ];

  const host = cfg.customDomain || `${cfg.bucket}.${cfg.regionHost}.aliyuncs.com`;
  return `https://${host}/${encodeKeyPath(cleanKey)}?${queryParts.join("&")}`;
}

async function presign(method: "DELETE" | "GET" | "PUT", input: PresignInput) {
  const aliyunOss = getAliyunOssConfig();
  if (aliyunOss) {
    return presignAliyunOss(method, input, aliyunOss);
  }

  const secretId = readRequiredEnv("COS_SECRET_ID");
  const secretKey = readRequiredEnv("COS_SECRET_KEY");
  const bucket = readRequiredEnv("COS_BUCKET");
  const region = readRequiredEnv("COS_REGION");

  const now = new Date();
  const amzDate = formatAmzDate(now);
  const dateStamp = amzDate.slice(0, 8);
  const host = `${bucket}.cos.${region}.myqcloud.com`;
  const credentialScope = `${dateStamp}/${region}/s3/aws4_request`;
  const expiresSeconds = input.expiresSeconds ?? (method === "GET" ? DEFAULT_GET_EXPIRES_SECONDS : DEFAULT_PUT_EXPIRES_SECONDS);
  const canonicalUri = `/${encodeKeyPath(input.key)}`;
  const signedHeaders = "host";
  const queryParams: Record<string, string> = {
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${secretId}/${credentialScope}`,
    "X-Amz-Date": amzDate,
    "X-Amz-Expires": String(expiresSeconds),
    "X-Amz-SignedHeaders": signedHeaders,
  };
  if (input.responseContentDisposition) {
    queryParams["response-content-disposition"] = input.responseContentDisposition;
  }
  if (input.responseContentType) {
    queryParams["response-content-type"] = input.responseContentType;
  }
  const query = buildCanonicalQuery(queryParams);
  const canonicalRequest = [
    method,
    canonicalUri,
    query,
    `host:${host}\n`,
    signedHeaders,
    "UNSIGNED-PAYLOAD",
  ].join("\n");
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join("\n");
  const signature = createHmac("sha256", signingKey(secretKey, dateStamp, region))
    .update(stringToSign)
    .digest("hex");

  return `https://${host}${canonicalUri}?${query}&X-Amz-Signature=${signature}`;
}

export async function presignPut(input: PresignInput) {
  return presign("PUT", {
    ...input,
    expiresSeconds: input.expiresSeconds ?? DEFAULT_PUT_EXPIRES_SECONDS,
  });
}

export async function presignGet(input: Omit<PresignInput, "contentType">) {
  return presign("GET", {
    ...input,
    expiresSeconds: input.expiresSeconds ?? DEFAULT_GET_EXPIRES_SECONDS,
  });
}

export async function presignDelete(input: Omit<PresignInput, "contentType">) {
  return presign("DELETE", {
    ...input,
    expiresSeconds: input.expiresSeconds ?? DEFAULT_GET_EXPIRES_SECONDS,
  });
}

function presignAliyunOssMultipartUrl(input: {
  method: "POST" | "PUT" | "DELETE";
  key: string;
  contentType?: string;
  subResourceQuery: string;
  canonicalSubResource: string;
  expiresSeconds?: number;
  cfg: AliyunOssConfig;
}) {
  const expiresSeconds = input.expiresSeconds ?? 1800;
  const expires = Math.floor(Date.now() / 1000) + Math.max(60, Math.floor(expiresSeconds));
  const cleanKey = input.key.replace(/^\/+/, "");
  const contentType = input.contentType ?? "";
  const canonicalResource = `/${input.cfg.bucket}/${cleanKey}?${input.canonicalSubResource}`;
  const stringToSign = [
    input.method,
    "",
    contentType,
    String(expires),
    canonicalResource,
  ].join("\n");
  const signature = createHmac("sha1", input.cfg.accessKeySecret)
    .update(stringToSign)
    .digest("base64");
  const authQuery = [
    `OSSAccessKeyId=${encodeURIComponent(input.cfg.accessKeyId)}`,
    `Expires=${expires}`,
    `Signature=${encodeURIComponent(signature)}`,
  ].join("&");
  const host = input.cfg.customDomain || `${input.cfg.bucket}.${input.cfg.regionHost}.aliyuncs.com`;
  return `https://${host}/${encodeKeyPath(cleanKey)}?${input.subResourceQuery}&${authQuery}`;
}

export async function initiateOssMultipartUpload(input: {
  key: string;
  contentType: string;
}): Promise<{ uploadId: string }> {
  const cfg = getAliyunOssConfig();
  if (!cfg) {
    throw new Error("Aliyun OSS is not configured");
  }
  const url = presignAliyunOssMultipartUrl({
    method: "POST",
    key: input.key,
    contentType: input.contentType,
    subResourceQuery: "uploads",
    canonicalSubResource: "uploads",
    expiresSeconds: 300,
    cfg,
  });
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": input.contentType },
    signal: AbortSignal.timeout(15_000),
  });
  const xml = await res.text();
  if (!res.ok) {
    const code = /<Code>([^<]+)<\/Code>/i.exec(xml)?.[1] ?? "";
    throw new Error(`OSS initiate multipart failed (${res.status}${code ? ` ${code}` : ""})`);
  }
  const uploadId = /<UploadId>([^<]+)<\/UploadId>/i.exec(xml)?.[1]?.trim();
  if (!uploadId) {
    throw new Error("OSS initiate multipart missing UploadId");
  }
  return { uploadId };
}

export function presignOssUploadPart(input: {
  key: string;
  uploadId: string;
  partNumber: number;
  contentType?: string;
  expiresSeconds?: number;
}): string {
  const cfg = getAliyunOssConfig();
  if (!cfg) {
    throw new Error("Aliyun OSS is not configured");
  }
  const partNumber = Math.max(1, Math.floor(input.partNumber));
  const uploadId = input.uploadId.trim();
  const contentType = input.contentType ?? "application/octet-stream";
  const canonicalSubResource = `partNumber=${partNumber}&uploadId=${uploadId}`;
  const subResourceQuery = `partNumber=${partNumber}&uploadId=${encodeURIComponent(uploadId)}`;
  return presignAliyunOssMultipartUrl({
    method: "PUT",
    key: input.key,
    contentType,
    subResourceQuery,
    canonicalSubResource,
    expiresSeconds: input.expiresSeconds ?? 1800,
    cfg,
  });
}

export async function completeOssMultipartUpload(input: {
  key: string;
  uploadId: string;
  parts: Array<{ partNumber: number; etag: string }>;
}): Promise<void> {
  const cfg = getAliyunOssConfig();
  if (!cfg) {
    throw new Error("Aliyun OSS is not configured");
  }
  const uploadId = input.uploadId.trim();
  const sorted = [...input.parts].sort((a, b) => a.partNumber - b.partNumber);
  const partsXml = sorted
    .map((p) => {
      const cleanEtag = p.etag.trim().replace(/^"+|"+$/g, "");
      return `<Part><PartNumber>${Math.floor(p.partNumber)}</PartNumber><ETag>"${cleanEtag}"</ETag></Part>`;
    })
    .join("");
  const bodyXml = `<CompleteMultipartUpload>${partsXml}</CompleteMultipartUpload>`;
  const url = presignAliyunOssMultipartUrl({
    method: "POST",
    key: input.key,
    contentType: "application/xml",
    subResourceQuery: `uploadId=${encodeURIComponent(uploadId)}`,
    canonicalSubResource: `uploadId=${uploadId}`,
    expiresSeconds: 300,
    cfg,
  });
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/xml" },
    body: bodyXml,
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) {
    const xml = await res.text().catch(() => "");
    const code = /<Code>([^<]+)<\/Code>/i.exec(xml)?.[1] ?? "";
    throw new Error(`OSS complete multipart failed (${res.status}${code ? ` ${code}` : ""})`);
  }
}

export async function abortOssMultipartUpload(input: {
  key: string;
  uploadId: string;
}): Promise<void> {
  const cfg = getAliyunOssConfig();
  if (!cfg) return;
  const uploadId = input.uploadId.trim();
  const url = presignAliyunOssMultipartUrl({
    method: "DELETE",
    key: input.key,
    contentType: "",
    subResourceQuery: `uploadId=${encodeURIComponent(uploadId)}`,
    canonicalSubResource: `uploadId=${uploadId}`,
    expiresSeconds: 180,
    cfg,
  });
  await fetch(url, { method: "DELETE", signal: AbortSignal.timeout(10_000) }).catch(() => undefined);
}
