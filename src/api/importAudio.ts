// Timestamp: 2026-12-01 16:08
import { Directory, File, Paths } from "expo-file-system";
import { API_BASE, ApiError, apiFetch, tokenStore } from "@/api/client";
import type { LearningLanguage } from "@/lib/preferences";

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
