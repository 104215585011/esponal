// Timestamp: 2026-12-03 20:30

export type UploadImportKind = "epub" | "pdf" | "audio";

export type UploadImportedDocumentOptions = {
  file: File;
  title?: string;
  folder?: string;
  durationSec?: number;
  language?: string;
  lastPosition?: string;
  transcript?: unknown[];
  onProgress?: (progress: number) => void;
  onStage?: (stage: string) => void;
  preferProxy?: boolean;
  onCosFailed?: () => void;
  signal?: AbortSignal;
};

type PresignResponse = {
  uploadUrl: string;
  ossKey: string;
  contentType: string;
  maxFileBytes: number;
  error?: string;
  message?: string;
};

type DocumentResponse = {
  document?: unknown;
  error?: string;
  message?: string;
};

const PROXY_UPLOAD_MAX_FILE_BYTES = 4 * 1024 * 1024;
const AUDIO_EXTENSIONS = [".mp3", ".m4a", ".wav", ".ogg", ".aac", ".webm"];
const PRESIGN_TIMEOUT_MS = 15_000;
const DOCUMENT_TIMEOUT_MS = 20_000;
const COS_CIRCUIT_KEY = "esponal.import.oss_blocked_until.v2";
const COS_CIRCUIT_TTL_MS = 30 * 60 * 1000;

function isCosCircuitOpen(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const raw = window.localStorage.getItem(COS_CIRCUIT_KEY);
    const until = raw ? Number(raw) : 0;
    return Number.isFinite(until) && until > Date.now();
  } catch {
    return false;
  }
}

function tripCosCircuit(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(COS_CIRCUIT_KEY, String(Date.now() + COS_CIRCUIT_TTL_MS));
  } catch {
    // ignore storage quota/privacy errors
  }
}

class CosUploadError extends Error {
  constructor(
    public readonly status: number,
    public readonly responseText: string,
  ) {
    super(`cos_upload_failed:${status}`);
  }
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  externalSignal?: AbortSignal
): Promise<Response> {
  if (externalSignal?.aborted) {
    throw new Error("upload_aborted");
  }
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const onExternalAbort = () => controller.abort();
  externalSignal?.addEventListener("abort", onExternalAbort, { once: true });

  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (error) {
    if (externalSignal?.aborted) {
      throw new Error("upload_aborted");
    }
    if (timedOut) {
      throw new Error("request_timeout");
    }
    throw error;
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener("abort", onExternalAbort);
  }
}

export function inferImportKind(file: File): UploadImportKind | null {
  const name = file.name.toLowerCase();
  const type = (file.type || "").toLowerCase();
  if (name.endsWith(".epub") || type === "application/epub+zip") {
    return "epub";
  }
  if (name.endsWith(".pdf") || type === "application/pdf") {
    return "pdf";
  }
  if (type.startsWith("audio/") || AUDIO_EXTENSIONS.some((ext) => name.endsWith(ext))) {
    return "audio";
  }
  return null;
}

export function inferUploadContentType(file: File, kind: UploadImportKind): string {
  if (file.type && file.type !== "application/octet-stream") {
    if (file.type === "audio/x-m4a") return "audio/mp4";
    if (file.type === "audio/mp3") return "audio/mpeg";
    return file.type;
  }
  if (kind === "epub") return "application/epub+zip";
  if (kind === "pdf") return "application/pdf";
  const lower = file.name.toLowerCase();
  if (lower.endsWith(".m4a") || lower.endsWith(".mp4")) return "audio/mp4";
  if (lower.endsWith(".wav")) return "audio/wav";
  if (lower.endsWith(".ogg")) return "audio/ogg";
  if (lower.endsWith(".aac")) return "audio/aac";
  if (lower.endsWith(".webm")) return "audio/webm";
  return "audio/mpeg";
}

/** Reads local audio file duration in the browser before upload (best-effort, non-blocking). */
export function probeAudioDurationInBrowser(file: File): Promise<number | undefined> {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return Promise.resolve(undefined);
  }
  return new Promise((resolve) => {
    const audio = document.createElement("audio");
    const objectUrl = URL.createObjectURL(file);
    let settled = false;
    const finish = (value: number | undefined) => {
      if (settled) return;
      settled = true;
      URL.revokeObjectURL(objectUrl);
      resolve(value);
    };
    const timer = window.setTimeout(() => finish(undefined), 3500);
    audio.preload = "metadata";
    audio.onloadedmetadata = () => {
      window.clearTimeout(timer);
      const sec = Number.isFinite(audio.duration) && audio.duration > 0 ? Math.round(audio.duration) : undefined;
      finish(sec);
    };
    audio.onerror = () => {
      window.clearTimeout(timer);
      finish(undefined);
    };
    audio.src = objectUrl;
  });
}

function putFileWithProgress(
  uploadUrl: string,
  file: File,
  contentType: string,
  options?: {
    onProgress?: (progress: number) => void;
    onStage?: (stage: string) => void;
    signal?: AbortSignal;
    stallTimeoutMs?: number;
  }
) {
  return new Promise<void>((resolve, reject) => {
    if (options?.signal?.aborted) {
      reject(new Error("upload_aborted"));
      return;
    }
    const request = new XMLHttpRequest();
    const stallMs =
      options?.stallTimeoutMs ??
      (file.size <= PROXY_UPLOAD_MAX_FILE_BYTES ? 20_000 : 60_000);
    let stalled = false;
    let settled = false;
    let stallTimer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (stallTimer) {
        clearTimeout(stallTimer);
        stallTimer = null;
      }
      options?.signal?.removeEventListener("abort", onExternalAbort);
    };

    const resetStallTimer = () => {
      if (stallTimer) clearTimeout(stallTimer);
      stallTimer = setTimeout(() => {
        stalled = true;
        request.abort();
      }, stallMs);
    };

    const onExternalAbort = () => {
      request.abort();
    };
    options?.signal?.addEventListener("abort", onExternalAbort, { once: true });

    request.open("PUT", uploadUrl);
    request.setRequestHeader("Content-Type", contentType);
    request.timeout = file.size <= PROXY_UPLOAD_MAX_FILE_BYTES ? 35_000 : 360_000;
    request.upload.onprogress = (event) => {
      resetStallTimer();
      if (!event.lengthComputable) return;
      const pct = Math.round((event.loaded / event.total) * 100);
      options?.onProgress?.(pct);
      options?.onStage?.(`云存储直传 ${pct}%`);
    };
    request.onload = () => {
      if (settled) return;
      settled = true;
      cleanup();
      if (request.status >= 200 && request.status < 300) {
        options?.onProgress?.(100);
        resolve();
        return;
      }
      reject(new CosUploadError(request.status, request.responseText));
    };
    request.onerror = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new CosUploadError(0, ""));
    };
    request.ontimeout = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new CosUploadError(408, "timeout"));
    };
    request.onabort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      if (options?.signal?.aborted) {
        reject(new Error("upload_aborted"));
        return;
      }
      if (stalled) {
        reject(new CosUploadError(408, "stall_timeout"));
        return;
      }
      reject(new CosUploadError(0, "aborted"));
    };

    resetStallTimer();
    request.send(file);
  });
}

function uploadViaProxy(
  file: File,
  options: {
    title?: string;
    folder?: string;
    durationSec?: number;
    language?: string;
    onProgress?: (progress: number) => void;
    onStage?: (stage: string) => void;
    signal?: AbortSignal;
  }
) {
  return new Promise<unknown>((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new Error("upload_aborted"));
      return;
    }

    const formData = new FormData();
    formData.append("file", file);
    if (options.title?.trim()) {
      formData.append("title", options.title.trim());
    }
    if (options.folder?.trim()) {
      formData.append("folder", options.folder.trim());
    }
    if (typeof options.durationSec === "number" && options.durationSec > 0) {
      formData.append("durationSec", String(Math.round(options.durationSec)));
    }
    if (options.language?.trim()) {
      formData.append("language", options.language.trim());
    }

    const request = new XMLHttpRequest();
    let stalled = false;
    let settled = false;
    let stallTimer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (stallTimer) {
        clearTimeout(stallTimer);
        stallTimer = null;
      }
      options.signal?.removeEventListener("abort", onExternalAbort);
    };

    const armTimer = (ms: number) => {
      if (stallTimer) clearTimeout(stallTimer);
      stallTimer = setTimeout(() => {
        stalled = true;
        request.abort();
      }, ms);
    };

    const onExternalAbort = () => request.abort();
    options.signal?.addEventListener("abort", onExternalAbort, { once: true });

    options.onStage?.("服务端上传中 0%");
    request.open("POST", "/api/import/upload");
    request.timeout = 75_000;

    request.upload.onprogress = (event) => {
      armTimer(30_000);
      if (!event.lengthComputable) return;
      const rawPct = Math.round((event.loaded / event.total) * 100);
      const mappedPct = Math.min(92, Math.round(rawPct * 0.92));
      options.onProgress?.(mappedPct);
      if (rawPct >= 100) {
        options.onStage?.("服务端入库中…");
        armTimer(55_000);
      } else {
        options.onStage?.(`服务端上传中 ${rawPct}%`);
      }
    };

    request.upload.onload = () => {
      options.onProgress?.(94);
      options.onStage?.("服务端入库中…");
      armTimer(55_000);
    };

    request.onload = () => {
      if (settled) return;
      settled = true;
      cleanup();
      let payload: DocumentResponse = {};
      try {
        payload = JSON.parse(request.responseText || "{}") as DocumentResponse;
      } catch {
        payload = {};
      }
      if (request.status >= 200 && request.status < 300 && payload.document) {
        options.onProgress?.(100);
        options.onStage?.("已完成");
        resolve(payload.document);
        return;
      }
      if (request.status === 401) {
        reject(new Error("unauthorized"));
        return;
      }
      if (request.status === 413) {
        reject(new Error("proxy_file_too_large"));
        return;
      }
      if (request.status === 504) {
        reject(new Error("proxy_upload_timeout"));
        return;
      }
      reject(new Error(payload.message ?? payload.error ?? `proxy_upload_failed:${request.status}`));
    };

    request.onerror = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error("proxy_network_error"));
    };

    request.ontimeout = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error("proxy_upload_timeout"));
    };

    request.onabort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      if (options.signal?.aborted) {
        reject(new Error("upload_aborted"));
        return;
      }
      reject(new Error(stalled ? "proxy_upload_timeout" : "proxy_upload_aborted"));
    };

    armTimer(30_000);
    request.send(formData);
  });
}

export async function uploadImportedDocument({
  file,
  title,
  folder,
  durationSec,
  language,
  lastPosition,
  transcript,
  onProgress,
  onStage,
  preferProxy,
  onCosFailed,
  signal,
}: UploadImportedDocumentOptions) {
  if (signal?.aborted) {
    throw new Error("upload_aborted");
  }

  const kind = inferImportKind(file);
  if (!kind) {
    throw new Error("unsupported_file_type");
  }

  if (kind === "audio" && (!durationSec || durationSec <= 0)) {
    onStage?.("读取音频时长…");
  }
  const resolvedDurationSec =
    kind === "audio" && (!durationSec || durationSec <= 0)
      ? await probeAudioDurationInBrowser(file)
      : durationSec;

  const canFallbackToProxy = file.size <= PROXY_UPLOAD_MAX_FILE_BYTES;
  const contentType = inferUploadContentType(file, kind);

  if ((preferProxy || isCosCircuitOpen()) && canFallbackToProxy) {
    return uploadViaProxy(file, {
      title,
      folder,
      durationSec: resolvedDurationSec,
      language,
      onProgress,
      onStage,
      signal,
    });
  }

  let ossKey = "";
  let finalContentType = contentType;

  // For >= 3MB files, prefer 256KB OSS Multipart Upload (3 concurrent + 3 retries per chunk)
  if (file.size >= 3 * 1024 * 1024) {
    onStage?.("初始化分片上传…");
    const initRes = await fetchWithTimeout(
      "/api/import/multipart",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "init",
          scope: "cloud",
          kind,
          filename: file.name,
          mimeType: contentType,
          sizeBytes: file.size,
        }),
      },
      PRESIGN_TIMEOUT_MS,
      signal
    ).catch(() => null);

    if (initRes && initRes.status === 401) {
      throw new Error("unauthorized");
    }
    if (initRes && initRes.status >= 400 && initRes.status < 500) {
      const errBody = (await initRes.json().catch(() => ({}))) as { message?: string; error?: string };
      throw new Error(errBody.message ?? errBody.error ?? `multipart_init_failed:${initRes.status}`);
    }

    if (initRes?.ok) {
      const init = (await initRes.json()) as {
        ossKey: string;
        uploadId: string;
        contentType: string;
        partSize: number;
        partContentType: string;
        partUrls: Array<{ partNumber: number; url: string }>;
      };
      const totalParts = init.partUrls.length;
      const completedParts: Array<{ partNumber: number; etag: string }> = [];
      let doneCount = 0;
      let cursor = 0;
      let aborted = false;

      const uploadOnePart = async (part: { partNumber: number; url: string }) => {
        const start = (part.partNumber - 1) * init.partSize;
        const end = Math.min(file.size, start + init.partSize);
        const slice = file.slice(start, end);
        for (let attempt = 1; attempt <= 3; attempt += 1) {
          if (signal?.aborted) throw new Error("upload_aborted");
          try {
            const putRes = await fetchWithTimeout(
              part.url,
              {
                method: "PUT",
                headers: { "Content-Type": init.partContentType || "application/octet-stream" },
                body: slice,
              },
              60_000,
              signal
            );
            if (!putRes.ok) {
              if (attempt === 3) throw new CosUploadError(putRes.status, "");
              continue;
            }
            const etag = putRes.headers.get("etag")?.trim();
            if (!etag) {
              throw new Error("NO_ETAG_EXPOSED");
            }
            completedParts.push({ partNumber: part.partNumber, etag });
            doneCount += 1;
            const pct = Math.min(99, Math.round((doneCount / totalParts) * 100));
            onProgress?.(pct);
            onStage?.(`分片上传 ${pct}% (${doneCount}/${totalParts})`);
            return;
          } catch (err) {
            if (err instanceof Error && (err.message === "upload_aborted" || err.message === "NO_ETAG_EXPOSED")) {
              throw err;
            }
            if (attempt === 3) throw err;
            await new Promise((r) => setTimeout(r, 800 * attempt));
          }
        }
      };

      try {
        const workers = Array.from({ length: Math.min(3, totalParts) }, async () => {
          while (cursor < totalParts && !aborted) {
            const idx = cursor;
            cursor += 1;
            await uploadOnePart(init.partUrls[idx]!);
          }
        });
        await Promise.all(workers);

        onStage?.("合并分片…");
        const compRes = await fetchWithTimeout(
          "/api/import/multipart",
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              action: "complete",
              ossKey: init.ossKey,
              uploadId: init.uploadId,
              parts: completedParts,
            }),
          },
          DOCUMENT_TIMEOUT_MS,
          signal
        );
        if (!compRes.ok) {
          throw new Error(`multipart_complete_failed:${compRes.status}`);
        }
        ossKey = init.ossKey;
        finalContentType = init.contentType || contentType;
        onProgress?.(100);
      } catch (err) {
        aborted = true;
        void fetch("/api/import/multipart", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "abort",
            ossKey: init.ossKey,
            uploadId: init.uploadId,
          }),
        }).catch(() => undefined);
        if (err instanceof Error && err.message === "upload_aborted") throw err;
        // If CORS doesn't expose ETag or multipart errored, fall through to single PUT
      }
    }
  }

  if (!ossKey) {
    onStage?.("获取上传凭证…");
    let presignResponse: Response;
    try {
      presignResponse = await fetchWithTimeout(
        "/api/import/presign",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            filename: file.name,
            kind,
            sizeBytes: file.size,
            contentType,
          }),
        },
        PRESIGN_TIMEOUT_MS,
        signal
      );
    } catch (err) {
      if (err instanceof Error && err.message === "upload_aborted") throw err;
      onCosFailed?.();
      if (canFallbackToProxy) {
        return uploadViaProxy(file, {
          title,
          folder,
          durationSec: resolvedDurationSec,
          language,
          onProgress,
          onStage,
          signal,
        });
      }
      throw err;
    }

    const presignPayload = (await presignResponse.json().catch(() => ({}))) as Partial<PresignResponse>;

    if (presignResponse.status === 401) {
      throw new Error("unauthorized");
    }

    if (!presignResponse.ok || !presignPayload.uploadUrl || !presignPayload.ossKey) {
      if (presignResponse.status >= 500) {
        onCosFailed?.();
        if (canFallbackToProxy) {
          return uploadViaProxy(file, {
            title,
            folder,
            durationSec: resolvedDurationSec,
            language,
            onProgress,
            onStage,
            signal,
          });
        }
      }
      throw new Error(presignPayload.message ?? presignPayload.error ?? `presign_failed:${presignResponse.status}`);
    }

    onStage?.("云存储直传中…");
    try {
      await putFileWithProgress(
        presignPayload.uploadUrl,
        file,
        presignPayload.contentType || contentType,
        {
          onProgress,
          onStage,
          signal,
        }
      );
    } catch (error) {
      if (error instanceof Error && error.message === "upload_aborted") {
        throw error;
      }
      if (
        error instanceof CosUploadError &&
        (error.status === 451 ||
          error.status === 0 ||
          error.status === 403 ||
          error.status === 408 ||
          error.status >= 500)
      ) {
        tripCosCircuit();
        onCosFailed?.();
        if (canFallbackToProxy) {
          onProgress?.(0);
          return uploadViaProxy(file, {
            title,
            folder,
            durationSec: resolvedDurationSec,
            language,
            onProgress,
            onStage,
            signal,
          });
        }
        throw new Error(`cos_upload_failed:${error.status}:over_4mb`);
      }
      throw error;
    }

    ossKey = presignPayload.ossKey;
    finalContentType = presignPayload.contentType || contentType;
  }

  onStage?.("写入资料库…");
  const documentResponse = await fetchWithTimeout(
    "/api/import/document",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: title?.trim() || file.name.replace(/\.[^.]+$/, ""),
        kind,
        ossKey,
        sizeBytes: file.size,
        unitCount: Array.isArray(transcript) && transcript.length > 0 ? transcript.length : 0,
        folder: folder?.trim() || undefined,
        mimeType: finalContentType,
        durationSec: resolvedDurationSec,
        language,
        ...(lastPosition ? { lastPosition } : {}),
        ...(Array.isArray(transcript) && transcript.length > 0 ? { transcript } : {}),
      }),
    },
    DOCUMENT_TIMEOUT_MS,
    signal
  );
  const documentPayload = (await documentResponse.json().catch(() => ({}))) as DocumentResponse;
  if (!documentResponse.ok || !documentPayload.document) {
    throw new Error(documentPayload.error ?? `document_create_failed:${documentResponse.status}`);
  }

  onStage?.("已完成");
  return documentPayload.document;
}
