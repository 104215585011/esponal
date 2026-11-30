// Timestamp: 2026-11-30 21:29
import { File } from "expo-file-system";
import { API_BASE, apiFetch, tokenStore } from "@/api/client";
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

export async function resolvePlaybackSource(
  id: string,
  streamUrl: string | null
): Promise<{ uri: string; headers?: Record<string, string> }> {
  if (streamUrl && /^https?:\/\//i.test(streamUrl)) {
    return { uri: streamUrl };
  }
  const token = await tokenStore.getAccess();
  const path = streamUrl?.startsWith("/") ? streamUrl : `/api/import/${encodeURIComponent(id)}/file`;
  return {
    uri: `${API_BASE}${path}`,
    ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {})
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
