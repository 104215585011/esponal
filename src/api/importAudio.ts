// Timestamp: 2026-12-03 18:38
import { Directory, File, FileMode, Paths, UploadType } from "expo-file-system";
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
const MULTIPART_THRESHOLD_BYTES = 3 * 1024 * 1024;

function extractOssErrorCode(body?: string | null): string {
  if (!body) return "";
  const code = /<Code>([^<]+)<\/Code>/i.exec(body)?.[1]?.trim();
  return code ? ` ${code}` : "";
}

function extractHeaderCaseInsensitive(
  headers: Record<string, string> | undefined,
  name: string
): string {
  if (!headers) return "";
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower && typeof v === "string") {
      return v.trim();
    }
  }
  return "";
}

/**
 * 阿里云 OSS 原生分片并发上传（≥3MB 自动启用）：
 * - 按 1.5MB 切片（单句柄顺序切片，内存峰值仅 1.5MB），3 路并发直传 OSS，单片超时自动重试 3 次；
 * - 彻底规避 5G 单连接 60s 超时与大文件断传重来问题。
 */
async function uploadLocalFileMultipartToOss(input: {
  fileUri: string;
  sizeBytes: number;
  scope: "cloud" | "tmp-asr";
  kind: "audio" | "pdf" | "epub";
  filename: string;
  mimeType: string;
  onProgress?: (text: string, ratio: number) => void;
}): Promise<{ ossKey: string; contentType: string }> {
  const fileObj = new File(input.fileUri);
  if (!fileObj.exists) {
    throw new Error("本机原文件缺失，无法上传");
  }

  input.onProgress?.("正在初始化分片上传…", 0.02);
  const init = await apiFetch<{
    ossKey: string;
    uploadId: string;
    contentType: string;
    partSize: number;
    partContentType: string;
    partUrls: Array<{ partNumber: number; url: string }>;
  }>("/api/import/multipart", {
    method: "POST",
    body: JSON.stringify({
      action: "init",
      scope: input.scope,
      kind: input.kind,
      filename: input.filename,
      mimeType: input.mimeType,
      sizeBytes: input.sizeBytes
    })
  });

  const partsDir = new Directory(Paths.cache, "oss-parts");
  if (!partsDir.exists) {
    partsDir.create({ intermediates: true });
  }

  const totalParts = init.partUrls.length;
  const completedParts: Array<{ partNumber: number; etag: string }> = [];
  const tempPartFiles: File[] = [];
  let doneCount = 0;

  const slicePrefix = `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const partTasks: Array<{ partNumber: number; url: string; tempFile: File }> = [];
  const handle = fileObj.open(FileMode.ReadOnly);
  try {
    for (const part of init.partUrls) {
      const start = (part.partNumber - 1) * init.partSize;
      const len = Math.min(init.partSize, Math.max(0, input.sizeBytes - start));
      if (len <= 0) break;
      handle.offset = start;
      const chunkBytes = await handle.readBytes(len);
      const partFile = new File(partsDir, `${slicePrefix}_${part.partNumber}.bin`);
      partFile.create({ overwrite: true });
      await partFile.write(chunkBytes);
      tempPartFiles.push(partFile);
      partTasks.push({ partNumber: part.partNumber, url: part.url, tempFile: partFile });
    }
  } finally {
    try {
      handle.close();
    } catch {
      // ignore close error
    }
  }

  const cleanupTempParts = () => {
    for (const tf of tempPartFiles) {
      try {
        if (tf.exists) tf.delete();
      } catch {
        // ignore
      }
    }
  };

  let cursor = 0;
  let aborted = false;

  const uploadOnePart = async (task: { partNumber: number; url: string; tempFile: File }) => {
    let lastDetail = "";
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      if (aborted) return;
      try {
        const res = await task.tempFile.upload(task.url, {
          httpMethod: "PUT",
          uploadType: UploadType.BINARY_CONTENT,
          headers: {
            "Content-Type": init.partContentType || "application/octet-stream"
          }
        });
        if (res.status >= 200 && res.status < 300) {
          const etag = extractHeaderCaseInsensitive(res.headers, "etag");
          if (!etag) {
            throw new Error("OSS 未返回分片 ETag");
          }
          completedParts.push({ partNumber: task.partNumber, etag });
          doneCount += 1;
          const pct = Math.min(99, Math.round((doneCount / partTasks.length) * 100));
          input.onProgress?.(
            `正在分片上传 ${pct}% (${doneCount}/${partTasks.length} 片)…`,
            doneCount / partTasks.length
          );
          try {
            if (task.tempFile.exists) task.tempFile.delete();
          } catch {
            // ignore
          }
          return;
        }
        lastDetail = `OSS ${res.status}${extractOssErrorCode(res.body)}`;
      } catch (err) {
        lastDetail = err instanceof Error ? err.message : "network";
      }
      if (attempt < 3) {
        await new Promise((r) => setTimeout(r, 900 * attempt));
      }
    }
    aborted = true;
    throw new Error(`分片 ${task.partNumber}/${totalParts} 上传失败（${lastDetail || "timeout"}）`);
  };

  try {
    const concurrency = Math.min(3, partTasks.length);
    const workers = Array.from({ length: concurrency }, async () => {
      while (cursor < partTasks.length && !aborted) {
        const idx = cursor;
        cursor += 1;
        await uploadOnePart(partTasks[idx]!);
      }
    });
    await Promise.all(workers);

    input.onProgress?.("正在合并分片…", 0.99);
    await apiFetch("/api/import/multipart", {
      method: "POST",
      body: JSON.stringify({
        action: "complete",
        ossKey: init.ossKey,
        uploadId: init.uploadId,
        parts: completedParts
      })
    });

    return { ossKey: init.ossKey, contentType: init.contentType };
  } catch (err) {
    void apiFetch("/api/import/multipart", {
      method: "POST",
      body: JSON.stringify({
        action: "abort",
        ossKey: init.ossKey,
        uploadId: init.uploadId
      })
    }).catch(() => undefined);
    throw err;
  } finally {
    cleanupTempParts();
  }
}

/**
 * 使用 expo-file-system 原生流式 BINARY PUT 上传本机文件到预签名 OSS URL：
 * 彻底规避 React Native fetch(file://).blob() 在 Android OkHttp 下改写 Content-Type 导致 OSS 403 与内存峰值问题。
 */
async function putLocalFileToPresignedUrl(
  fileUri: string,
  uploadUrl: string,
  contentType: string
): Promise<{ ok: boolean; status: number; detail: string }> {
  try {
    const fileObj = new File(fileUri);
    if (!fileObj.exists) {
      return { ok: false, status: 0, detail: "本机原文件缺失" };
    }
    const res = await fileObj.upload(uploadUrl, {
      httpMethod: "PUT",
      uploadType: UploadType.BINARY_CONTENT,
      headers: {
        "Content-Type": contentType
      }
    });
    const ok = res.status >= 200 && res.status < 300;
    return {
      ok,
      status: res.status,
      detail: ok ? "" : `OSS ${res.status}${extractOssErrorCode(res.body)}`
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "network";
    return { ok: false, status: 0, detail: msg };
  }
}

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

  const put = await putLocalFileToPresignedUrl(
    input.uri,
    presign.uploadUrl,
    presign.contentType || contentType
  );

  if (!put.ok) {
    if (sizeBytes <= MAX_PROXY_FALLBACK_BYTES) {
      return tryProxyFallback();
    }
    throw new Error(`上传音频失败 (${put.detail || put.status || "network"})`);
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

  let ossKey = "";
  let finalContentType = item.mimeType;

  if (sizeBytes >= MULTIPART_THRESHOLD_BYTES) {
    const mp = await uploadLocalFileMultipartToOss({
      fileUri: item.localUri,
      sizeBytes,
      scope: "cloud",
      kind: item.kind,
      filename: item.filename,
      mimeType: item.mimeType
    });
    ossKey = mp.ossKey;
    finalContentType = mp.contentType || item.mimeType;
  } else {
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

    const put = await putLocalFileToPresignedUrl(
      item.localUri,
      presign.uploadUrl,
      presign.contentType || item.mimeType
    );

    if (!put.ok) {
      if (sizeBytes <= MAX_PROXY_FALLBACK_BYTES) {
        return tryProxyFallback();
      }
      throw new Error(`上传云端失败 (${put.detail || put.status || "network"})`);
    }
    ossKey = presign.ossKey;
    finalContentType = presign.contentType || item.mimeType;
  }

  const created = await apiFetch<{ document: ImportedAudioDoc }>("/api/import/document", {
    method: "POST",
    body: JSON.stringify({
      title: item.title,
      kind: item.kind,
      ossKey,
      sizeBytes,
      unitCount: item.unitCount,
      folder: item.folder ?? undefined,
      mimeType: finalContentType,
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
 * 为纯本地音频生成高精度 AI 双语字幕：
 * - ≥3MB 自动走 OSS 分片并发上传（1.5MB/片 × 3并发 + 自动重试），不占云端空间；
 * - 识别走「异步提交 start-asr + 轮询 poll-asr」，彻底告别长音频 60s 接口超时，识别完即删临时音频；
 * - 原文时间轴出炉后立即回调展示，再分批并行补齐中文双语翻译。
 */
export async function generateLocalAudioSubtitles(
  item: LocalLibraryItem,
  durationSec?: number,
  options?: {
    onProgress?: (text: string) => void;
    onPartialCues?: (cues: AudioCue[]) => void;
  }
): Promise<{ cues: AudioCue[]; durationSec?: number; chargedCredits?: number }> {
  const fileObj = new File(item.localUri);
  const sizeBytes =
    typeof fileObj.size === "number" && fileObj.size > 0 ? fileObj.size : item.sizeBytes;
  const report = (text: string) => options?.onProgress?.(text);

  let tmpOssKey = "";
  let uploadFailureDetail = "";

  // Step 1A: >= 3MB uses chunked 3-way parallel OSS Multipart Upload with per-chunk retry
  if (sizeBytes >= MULTIPART_THRESHOLD_BYTES) {
    try {
      const mp = await uploadLocalFileMultipartToOss({
        fileUri: item.localUri,
        sizeBytes,
        scope: "tmp-asr",
        kind: "audio",
        filename: item.filename,
        mimeType: item.mimeType,
        onProgress: (text) => report(text)
      });
      tmpOssKey = mp.ossKey;
    } catch (err) {
      if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
        throw err;
      }
      uploadFailureDetail = err instanceof Error ? err.message : "分片上传失败";
    }
  } else {
    // Step 1B: < 3MB uses single native binary PUT
    let presign: { uploadUrl: string; tmpOssKey: string; contentType: string } | null = null;
    try {
      report("正在上传临时音频（不占云端空间）…");
      presign = await apiFetch<{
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
    } catch (err) {
      if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
        throw err;
      }
      uploadFailureDetail = err instanceof Error ? err.message : "获取签名失败";
    }

    if (presign) {
      const put = await putLocalFileToPresignedUrl(
        item.localUri,
        presign.uploadUrl,
        presign.contentType || item.mimeType
      );
      if (put.ok) {
        tmpOssKey = presign.tmpOssKey;
      } else {
        uploadFailureDetail = put.detail || `HTTP ${put.status || "network"}`;
      }
    }
  }

  // Step 2: Async submit + poll ASR + batched parallel translation (supports 5 min ~ 1+ hour audio!)
  if (tmpOssKey) {
    report("上传完成，正在提交高精度语音识别…");
    const started = await apiFetch<{ taskId: string; model: string; tmpOssKey: string }>(
      "/api/import/local-subtitles",
      {
        method: "POST",
        body: JSON.stringify({
          action: "start-asr",
          tmpOssKey,
          language: item.language,
          durationSec: durationSec || item.durationSec || undefined
        })
      }
    );

    let activeTaskId = started.taskId;
    let activeModel = started.model;
    let recognizedCues: AudioCue[] = [];
    let finalDurationSec = durationSec || item.durationSec || undefined;
    let chargedCredits = 0;

    const pollDeadline = Date.now() + 240_000;
    let tick = 0;
    while (Date.now() < pollDeadline) {
      await new Promise((r) => setTimeout(r, tick === 0 ? 1500 : 2200));
      tick += 1;
      report(`AI 正在高精度听写语音（已耗时 ${Math.round(tick * 2)} 秒）…`);
      const polled = await apiFetch<{
        status: "running" | "succeeded";
        taskId?: string;
        model?: string;
        cues?: AudioCue[];
        durationSec?: number;
        chargedCredits?: number;
      }>("/api/import/local-subtitles", {
        method: "POST",
        body: JSON.stringify({
          action: "poll-asr",
          taskId: activeTaskId,
          model: activeModel,
          tmpOssKey,
          language: item.language,
          durationSec: durationSec || item.durationSec || undefined
        })
      });

      if (polled.status === "succeeded" && Array.isArray(polled.cues)) {
        recognizedCues = polled.cues;
        finalDurationSec = polled.durationSec ?? finalDurationSec;
        chargedCredits = polled.chargedCredits ?? 0;
        break;
      }
      if (polled.taskId) activeTaskId = polled.taskId;
      if (polled.model) activeModel = polled.model;
    }

    if (recognizedCues.length === 0) {
      throw new Error("语音识别超时或未识别出有效语音，请重试");
    }

    // Immediately surface timestamped original transcript
    const workingCues = recognizedCues.map((c) => ({ ...c }));
    options?.onPartialCues?.(workingCues);

    const BATCH_SIZE = 45;
    const totalBatches = Math.ceil(workingCues.length / BATCH_SIZE);
    let doneBatches = 0;
    let batchCursor = 0;
    report(`原文已就绪，正在补齐中文翻译 (0/${totalBatches})…`);

    const workers = Array.from({ length: Math.min(3, totalBatches) }, async () => {
      while (batchCursor < totalBatches) {
        const current = batchCursor;
        batchCursor += 1;
        const offset = current * BATCH_SIZE;
        const slice = workingCues.slice(offset, offset + BATCH_SIZE);
        try {
          const tr = await apiFetch<{ translations?: string[] }>("/api/import/local-subtitles", {
            method: "POST",
            body: JSON.stringify({
              action: "translate-cues",
              language: item.language,
              texts: slice.map((c) => c.text)
            })
          });
          if (Array.isArray(tr.translations)) {
            for (let i = 0; i < slice.length; i += 1) {
              const zh = tr.translations[i]?.trim();
              if (zh) workingCues[offset + i].zh = zh;
            }
            options?.onPartialCues?.([...workingCues]);
          }
        } catch {
          // keep partial translations
        } finally {
          doneBatches += 1;
          report(`原文已就绪，正在补齐中文翻译 (${doneBatches}/${totalBatches})…`);
        }
      }
    });
    await Promise.all(workers);

    return {
      cues: workingCues,
      durationSec: finalDurationSec,
      chargedCredits
    };
  }

  if (sizeBytes <= MAX_PROXY_FALLBACK_BYTES) {
    report("正在通过备用通道识别小音频…");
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

  throw new Error(
    uploadFailureDetail
      ? `临时上传音频失败（${uploadFailureDetail}），请重试`
      : "临时上传音频失败，请检查网络连接后重试"
  );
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

  const put = await putLocalFileToPresignedUrl(
    item.localUri,
    presign.uploadUrl,
    presign.contentType || item.mimeType
  );
  if (!put.ok) {
    throw new Error(`解析临时上传失败 (${put.detail || put.status || "network"})`);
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

