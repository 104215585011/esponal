// Timestamp: 2026-12-02 04:50
import { Directory, File, Paths } from "expo-file-system";
import { API_BASE, ApiError, apiFetch, tokenStore } from "@/api/client";
import type { LocalLibraryItem } from "@/lib/localLibrary";
import type { LearningLanguage } from "@/lib/preferences";

export type StorageQuotaSummary = {
  tier: "admin" | "ultra" | "premium" | "free";
  tierLabel: string;
  unlimited: boolean;
  maxBytes: number | null;
  maxFiles: number | null;
  usedBytes: number;
  usedFiles: number;
};

export type AudioCue = {
  start: number;
  dur: number;
  text: string;
  zh?: string;
};

export type AudioSiblingTrack = {
  id: string;
  title: string;
  folder?: string | null;
  durationSec?: number | null;
  unitCount: number;
  lastPosition?: string;
  language?: string;
};

export type ImportedAudioDoc = {
  id: string;
  language?: string;
  title: string;
  kind: "audio" | "pdf" | "epub";
  status: string;
  failReason?: string | null;
  sizeBytes?: number;
  unitCount: number;
  lastPosition: string;
  folder?: string | null;
  mimeType?: string | null;
  durationSec?: number | null;
  transcript?: AudioCue[] | null;
  updatedAt?: string;
};

export type ImportedAudioDetailResponse = {
  document: ImportedAudioDoc;
  streamUrl: string | null;
  siblings: AudioSiblingTrack[];
};

const AUDIO_EXTENSIONS = [".mp3", ".m4a", ".wav", ".ogg", ".aac", ".webm"];
const MAX_PROXY_FALLBACK_BYTES = 4 * 1024 * 1024;

export function isSupportedAudioAsset(name: string, mimeType?: string | null): boolean {
  const lowerName = (name || "").trim().toLowerCase();
  const lowerMime = (mimeType || "").trim().toLowerCase();
  if (lowerMime.startsWith("audio/")) return true;
  return AUDIO_EXTENSIONS.some((ext) => lowerName.endsWith(ext));
}

export function inferMobileAudioMime(name: string, mimeType?: string | null): string {
  const lowerMime = (mimeType || "").trim().toLowerCase();
  if (lowerMime.startsWith("audio/")) {
    if (lowerMime === "audio/x-m4a") return "audio/mp4";
    if (lowerMime === "audio/mp3") return "audio/mpeg";
    return lowerMime;
  }
  const lower = (name || "").trim().toLowerCase();
  if (lower.endsWith(".m4a") || lower.endsWith(".mp4")) return "audio/mp4";
  if (lower.endsWith(".wav")) return "audio/wav";
  if (lower.endsWith(".ogg")) return "audio/ogg";
  if (lower.endsWith(".aac")) return "audio/aac";
  if (lower.endsWith(".webm")) return "audio/webm";
  return "audio/mpeg";
}

/**
 * 手机端直传音频到 COS（无 4MB 代理限制，单条最高 100MB）；若 COS 返回 451 且文件 ≤4MB 则自动回退代理上传。
 */
export async function uploadAudioFileToCos(input: {
  uri: string;
  name: string;
  mimeType?: string | null;
  size?: number;
  folder?: string;
  language: LearningLanguage;
}): Promise<ImportedAudioDoc> {
  const contentType = inferMobileAudioMime(input.name, input.mimeType);
  const title = input.name.replace(/\.[^.]+$/, "").trim() || "导入音频";
  const folder = input.folder?.trim() || undefined;

  const fileObj = new File(input.uri);
  const sizeBytes =
    typeof input.size === "number" && input.size > 0
      ? input.size
      : typeof fileObj.size === "number" && fileObj.size > 0
        ? fileObj.size
        : 0;

  if (sizeBytes <= 0) {
    throw new Error("无法读取音频文件大小");
  }

  const tryProxyFallback = async () => {
    const form = new FormData();
    form.append("file", {
      uri: input.uri,
      name: input.name,
      type: contentType
    } as unknown as Blob);
    form.append("title", title);
    form.append("language", input.language);
    if (folder) form.append("folder", folder);
    const fallback = await apiFetch<{ document: ImportedAudioDoc }>("/api/import/upload", {
      method: "POST",
      body: form
    });
    return fallback.document;
  };

  let presign: { uploadUrl: string; ossKey: string; contentType: string };
  try {
    presign = await apiFetch<{
      uploadUrl: string;
      ossKey: string;
      contentType: string;
    }>("/api/import/presign", {
      method: "POST",
      body: JSON.stringify({
        filename: input.name,
        kind: "audio",
        sizeBytes,
        contentType
      })
    });
  } catch (err) {
    // 业务明确拒绝（未登录 / 空间配额已满 / 文件数超限 / 上传过频 / 类型不支持）直接抛出中文提示，不走代理回退
    if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
      throw err;
    }
    if (sizeBytes <= MAX_PROXY_FALLBACK_BYTES) {
      return tryProxyFallback();
    }
    throw err;
  }

  // Read local file URI as Blob and PUT directly to signed COS URL
  let putOk = false;
  let putStatus = 0;
  try {
    const localBlob = await (await fetch(input.uri)).blob();
    const putRes = await fetch(presign.uploadUrl, {
      method: "PUT",
      headers: {
        "Content-Type": presign.contentType || contentType
      },
      body: localBlob
    });
    putOk = putRes.ok;
    putStatus = putRes.status;
  } catch {
    putOk = false;
    putStatus = 0;
  }

  if (!putOk) {
    if (sizeBytes <= MAX_PROXY_FALLBACK_BYTES) {
      return tryProxyFallback();
    }
    throw new Error(`上传音频失败 (${putStatus || "network"})`);
  }

  const created = await apiFetch<{ document: ImportedAudioDoc }>("/api/import/document", {
    method: "POST",
    body: JSON.stringify({
      title,
      kind: "audio",
      ossKey: presign.ossKey,
      sizeBytes,
      folder,
      mimeType: presign.contentType || contentType,
      language: input.language
    })
  });

  return created.document;
}

export async function fetchAudioDetail(id: string): Promise<ImportedAudioDetailResponse> {
  return apiFetch<ImportedAudioDetailResponse>(`/api/import/${encodeURIComponent(id)}`);
}

const MAX_LOCAL_CACHE_BYTES = 25 * 1024 * 1024;

function extForAudioMime(mimeType?: string | null): string {
  const lower = (mimeType || "").toLowerCase();
  if (lower.includes("mp4") || lower.includes("m4a")) return ".m4a";
  if (lower.includes("wav")) return ".wav";
  if (lower.includes("ogg")) return ".ogg";
  if (lower.includes("aac")) return ".aac";
  if (lower.includes("webm")) return ".webm";
  return ".mp3";
}

/**
 * 解析音频播放源：对 ≤25MB 的私有音频自动下载到本机缓存目录后本地播放，
 * 彻底消除跨国 HTTP Range 回拖卡顿、静音或单句循环断流问题；下载失败则无缝回退流式地址。
 */
export async function resolvePlaybackSource(
  id: string,
  streamUrl: string | null,
  meta?: { mimeType?: string | null; sizeBytes?: number | null }
): Promise<{ uri: string; headers?: Record<string, string> }> {
  const token = await tokenStore.getAccess();
  const isExternal = Boolean(streamUrl && /^https?:\/\//i.test(streamUrl));
  const remoteUrl = isExternal
    ? streamUrl!
    : `${API_BASE}${streamUrl?.startsWith("/") ? streamUrl : `/api/import/${encodeURIComponent(id)}/file`}`;
  const headers = !isExternal && token ? { Authorization: `Bearer ${token}` } : undefined;

  const expectedSize = typeof meta?.sizeBytes === "number" && meta.sizeBytes > 0 ? meta.sizeBytes : 0;
  if (expectedSize <= MAX_LOCAL_CACHE_BYTES) {
    try {
      const dir = new Directory(Paths.cache, "audio-cache");
      if (!dir.exists) {
        dir.create({ intermediates: true });
      }
      const safeId = id.replace(/[^a-zA-Z0-9_-]/g, "") || "track";
      const ext = extForAudioMime(meta?.mimeType);
      const cacheFile = new File(dir, `${safeId}${ext}`);

      if (cacheFile.exists && typeof cacheFile.size === "number" && cacheFile.size > 1000) {
        if (!expectedSize || Math.abs(cacheFile.size - expectedSize) <= 2048) {
          return { uri: cacheFile.uri };
        }
        try {
          cacheFile.delete();
        } catch {
          // ignore stale cache delete error
        }
      }

      const downloaded = await File.downloadFileAsync(
        remoteUrl,
        cacheFile,
        headers ? { headers } : undefined
      );
      if (downloaded.exists && typeof downloaded.size === "number" && downloaded.size > 1000) {
        return { uri: downloaded.uri };
      }
    } catch {
      // 下载缓存失败时无缝回退在线流式播放
    }
  }

  return {
    uri: remoteUrl,
    ...(headers ? { headers } : {})
  };
}

export async function saveAudioProgress(id: string, sec: number, durationSec?: number) {
  await apiFetch(`/api/import/${encodeURIComponent(id)}/progress`, {
    method: "POST",
    body: JSON.stringify({
      lastPosition: `audio:${Math.max(0, Math.floor(sec))}`,
      ...(durationSec && durationSec > 0 ? { durationSec: Math.round(durationSec) } : {})
    })
  });
}

export async function generateAudioSubtitlesWindow(
  id: string,
  startSec: number,
  durationSec?: number,
  force = false
) {
  return apiFetch<{
    cues: AudioCue[];
    nextStartSec?: number | null;
    done?: boolean;
    cached?: boolean;
  }>(`/api/import/${encodeURIComponent(id)}/subtitles`, {
    method: "POST",
    body: JSON.stringify({
      startSec,
      ...(durationSec && durationSec > 0 ? { durationSec: Math.round(durationSec) } : {}),
      force
    })
  });
}

export async function putAudioSubtitles(
  id: string,
  payload: {
    rawText?: string;
    cues?: AudioCue[];
    durationSec?: number;
    translateMissing?: boolean;
  }
) {
  return apiFetch<{ cues: AudioCue[] }>(`/api/import/${encodeURIComponent(id)}/subtitles`, {
    method: "PUT",
    body: JSON.stringify(payload)
  });
}

/**
 * 将任意本机文件（PDF / EPUB / 音频）上传到云端（阿里云 OSS），并同步本机进度与字幕。
 */
export async function uploadLocalItemToCloud(item: LocalLibraryItem): Promise<ImportedAudioDoc> {
  const fileObj = new File(item.localUri);
  const sizeBytes =
    typeof fileObj.size === "number" && fileObj.size > 0 ? fileObj.size : item.sizeBytes;
  if (sizeBytes <= 0) {
    throw new Error("本机原文件缺失，无法上传云端");
  }

  const tryProxyFallback = async () => {
    const form = new FormData();
    form.append("file", {
      uri: item.localUri,
      name: item.filename,
      type: item.mimeType
    } as unknown as Blob);
    form.append("title", item.title);
    form.append("language", item.language);
    if (item.folder) form.append("folder", item.folder);
    if (item.durationSec) form.append("durationSec", String(item.durationSec));
    const fallback = await apiFetch<{ document: ImportedAudioDoc }>("/api/import/upload", {
      method: "POST",
      body: form
    });
    return fallback.document;
  };

  let presign: { uploadUrl: string; ossKey: string; contentType: string };
  try {
    presign = await apiFetch<{
      uploadUrl: string;
      ossKey: string;
      contentType: string;
    }>("/api/import/presign", {
      method: "POST",
      body: JSON.stringify({
        filename: item.filename,
        kind: item.kind,
        sizeBytes,
        contentType: item.mimeType
      })
    });
  } catch (err) {
    if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
      throw err;
    }
    if (sizeBytes <= MAX_PROXY_FALLBACK_BYTES) {
      return tryProxyFallback();
    }
    throw err;
  }

  let putOk = false;
  let putStatus = 0;
  try {
    const localBlob = await (await fetch(item.localUri)).blob();
    const putRes = await fetch(presign.uploadUrl, {
      method: "PUT",
      headers: {
        "Content-Type": presign.contentType || item.mimeType
      },
      body: localBlob
    });
    putOk = putRes.ok;
    putStatus = putRes.status;
  } catch {
    putOk = false;
    putStatus = 0;
  }

  if (!putOk) {
    if (sizeBytes <= MAX_PROXY_FALLBACK_BYTES) {
      return tryProxyFallback();
    }
    throw new Error(`上传云端失败 (${putStatus || "network"})`);
  }

  const created = await apiFetch<{ document: ImportedAudioDoc }>("/api/import/document", {
    method: "POST",
    body: JSON.stringify({
      title: item.title,
      kind: item.kind,
      ossKey: presign.ossKey,
      sizeBytes,
      unitCount: item.unitCount,
      folder: item.folder ?? undefined,
      mimeType: presign.contentType || item.mimeType,
      durationSec: item.durationSec ?? undefined,
      language: item.language,
      ...(item.lastPosition ? { lastPosition: item.lastPosition } : {}),
      ...(Array.isArray(item.transcript) && item.transcript.length > 0
        ? { transcript: item.transcript }
        : {})
    })
  });

  return created.document;
}

/**
 * 为纯本地音频生成高精度 AI 双语字幕（走临时 tmp-asr/ OSS 通道，识别完成立即清理，不占云端空间）。
 */
export async function generateLocalAudioSubtitles(
  item: LocalLibraryItem,
  durationSec?: number
): Promise<{ cues: AudioCue[]; durationSec?: number; chargedCredits?: number }> {
  const fileObj = new File(item.localUri);
  const sizeBytes =
    typeof fileObj.size === "number" && fileObj.size > 0 ? fileObj.size : item.sizeBytes;

  // Step 1: Try temporary OSS presign -> direct PUT -> DashScope full-track ASR
  try {
    const presign = await apiFetch<{
      uploadUrl: string;
      tmpOssKey: string;
      contentType: string;
    }>("/api/import/local-subtitles", {
      method: "POST",
      body: JSON.stringify({
        action: "presign",
        filename: item.filename,
        mimeType: item.mimeType,
        sizeBytes
      })
    });

    const localBlob = await (await fetch(item.localUri)).blob();
    const putRes = await fetch(presign.uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": presign.contentType || item.mimeType },
      body: localBlob
    });

    if (putRes.ok) {
      return await apiFetch<{ cues: AudioCue[]; durationSec?: number; chargedCredits?: number }>(
        "/api/import/local-subtitles",
        {
          method: "POST",
          body: JSON.stringify({
            action: "transcribe",
            tmpOssKey: presign.tmpOssKey,
            language: item.language,
            durationSec: durationSec || item.durationSec || undefined
          })
        }
      );
    }
  } catch (err) {
    if (err instanceof ApiError && (err.status === 401 || err.status === 402 || err.status === 429 || err.status === 503)) {
      throw err;
    }
    // Fall through to FormData fallback if <= 4MB
  }

  if (sizeBytes <= MAX_PROXY_FALLBACK_BYTES) {
    const form = new FormData();
    form.append("file", {
      uri: item.localUri,
      name: item.filename,
      type: item.mimeType
    } as unknown as Blob);
    form.append("language", item.language);
    if (durationSec || item.durationSec) {
      form.append("durationSec", String(durationSec || item.durationSec));
    }
    return await apiFetch<{ cues: AudioCue[]; durationSec?: number; chargedCredits?: number }>(
      "/api/import/local-subtitles",
      {
        method: "POST",
        body: form
      }
    );
  }

  throw new Error("临时上传音频失败，请检查网络连接后重试");
}

/**
 * 为纯本地 PDF / EPUB 提供一次性无状态文本解析（不入库、不占云端额度）。
 */
export async function parseLocalDocumentViaServer<T>(item: LocalLibraryItem): Promise<T> {
  const fileObj = new File(item.localUri);
  const sizeBytes =
    typeof fileObj.size === "number" && fileObj.size > 0 ? fileObj.size : item.sizeBytes;

  if (sizeBytes <= MAX_PROXY_FALLBACK_BYTES) {
    const form = new FormData();
    form.append("file", {
      uri: item.localUri,
      name: item.filename,
      type: item.mimeType
    } as unknown as Blob);
    form.append("kind", item.kind);
    return await apiFetch<T>("/api/import/parse-local", {
      method: "POST",
      body: form
    });
  }

  const presign = await apiFetch<{
    uploadUrl: string;
    tmpOssKey: string;
    contentType: string;
  }>("/api/import/parse-local", {
    method: "POST",
    body: JSON.stringify({
      action: "presign",
      kind: item.kind,
      sizeBytes
    })
  });

  const localBlob = await (await fetch(item.localUri)).blob();
  const putRes = await fetch(presign.uploadUrl, {
    method: "PUT",
    headers: { "Content-Type": presign.contentType || item.mimeType },
    body: localBlob
  });
  if (!putRes.ok) {
    throw new Error(`解析临时上传失败 (${putRes.status})`);
  }

  return await apiFetch<T>("/api/import/parse-local", {
    method: "POST",
    body: JSON.stringify({
      action: "parse",
      kind: item.kind,
      tmpOssKey: presign.tmpOssKey
    })
  });
}

/**
 * 从云端下载原文件到临时路径，供「移出云端（保留本机）」使用。
 */
export async function downloadCloudFileToTemp(
  id: string,
  kind: "pdf" | "epub" | "audio",
  mimeType?: string | null
): Promise<string> {
  const token = await tokenStore.getAccess();
  const dir = new Directory(Paths.cache, "cloud-move");
  if (!dir.exists) dir.create({ intermediates: true });
  const ext = kind === "pdf" ? ".pdf" : kind === "epub" ? ".epub" : extForAudioMime(mimeType);
  const target = new File(dir, `${id.replace(/[^a-zA-Z0-9_-]/g, "")}_${Date.now()}${ext}`);
  const downloaded = await File.downloadFileAsync(
    `${API_BASE}/api/import/${encodeURIComponent(id)}/file`,
    target,
    token ? { headers: { Authorization: `Bearer ${token}` } } : undefined
  );
  if (!downloaded.exists) {
    throw new Error("下载云端原件失败");
  }
  return downloaded.uri;
}

/** 轻量纯前端字幕文本解析（支持 SRT / VTT / LRC / 纯文本），用于纯本地音频离线导入字幕 */
export function parseRawSubtitleTextLocal(rawText: string, durationSec?: number): AudioCue[] {
  const text = (rawText || "").replace(/\r\n/g, "\n").trim();
  if (!text) return [];

  // SRT / VTT
  const blocks = text.replace(/^WEBVTT[^\n]*\n+/i, "").split(/\n{2,}/);
  const timedCues: AudioCue[] = [];
  const timeRe = /(?:(\d{1,2}):)?(\d{1,2}):(\d{2})[.,](\d{1,3})\s*-->\s*(?:(\d{1,2}):)?(\d{1,2}):(\d{2})[.,](\d{1,3})/;

  for (const block of blocks) {
    const lines = block.split("\n").map((l) => l.trim()).filter(Boolean);
    const tsIdx = lines.findIndex((l) => timeRe.test(l));
    if (tsIdx >= 0) {
      const m = timeRe.exec(lines[tsIdx]);
      if (!m) continue;
      const start =
        (Number(m[1] || 0) * 3600) +
        Number(m[2]) * 60 +
        Number(m[3]) +
        Number(m[4].padEnd(3, "0")) / 1000;
      const end =
        (Number(m[5] || 0) * 3600) +
        Number(m[6]) * 60 +
        Number(m[7]) +
        Number(m[8].padEnd(3, "0")) / 1000;
      const body = lines.slice(tsIdx + 1).join(" ").replace(/<[^>]+>/g, "").trim();
      if (body) {
        timedCues.push({ start, dur: Math.max(0.5, end - start), text: body });
      }
    }
  }
  if (timedCues.length > 0) return timedCues.sort((a, b) => a.start - b.start);

  // LRC
  const lrcLines: Array<{ start: number; text: string }> = [];
  for (const line of text.split("\n")) {
    const m = /^\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]\s*(.+)$/.exec(line.trim());
    if (m) {
      const start = Number(m[1]) * 60 + Number(m[2]) + Number((m[3] || "0").padEnd(3, "0")) / 1000;
      const body = m[4].trim();
      if (body) lrcLines.push({ start, text: body });
    }
  }
  if (lrcLines.length > 0) {
    lrcLines.sort((a, b) => a.start - b.start);
    return lrcLines.map((item, i) => ({
      start: item.start,
      dur: i < lrcLines.length - 1 ? Math.max(0.5, lrcLines[i + 1].start - item.start) : 4,
      text: item.text
    }));
  }

  // Plain text lines distributed evenly
  const plain = text
    .split(/\n+/)
    .map((l) => l.trim())
    .filter(Boolean);
  const total = durationSec && durationSec > 0 ? durationSec : plain.length * 4;
  const step = Math.max(1.5, total / Math.max(1, plain.length));
  return plain.map((line, i) => ({
    start: Number((i * step).toFixed(2)),
    dur: Number(step.toFixed(2)),
    text: line
  }));
}

