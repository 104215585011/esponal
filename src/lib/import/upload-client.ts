// Timestamp: 2026-11-30 21:21

export type UploadImportKind = "epub" | "pdf" | "audio";

export type UploadImportedDocumentOptions = {
  file: File;
  title?: string;
  folder?: string;
  durationSec?: number;
  language?: string;
  onProgress?: (progress: number) => void;
};

type PresignResponse = {
  uploadUrl: string;
  ossKey: string;
  contentType: string;
  maxFileBytes: number;
  error?: string;
};

type DocumentResponse = {
  document?: unknown;
  error?: string;
};

const PROXY_UPLOAD_MAX_FILE_BYTES = 4 * 1024 * 1024;
const AUDIO_EXTENSIONS = [".mp3", ".m4a", ".wav", ".ogg", ".aac", ".webm"];

class CosUploadError extends Error {
  constructor(
    public readonly status: number,
    public readonly responseText: string,
  ) {
    super(`cos_upload_failed:${status}`);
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

function putFileWithProgress(uploadUrl: string, file: File, contentType: string, onProgress?: (progress: number) => void) {
  return new Promise<void>((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("PUT", uploadUrl);
    request.setRequestHeader("Content-Type", contentType);
    request.upload.onprogress = (event) => {
      if (!event.lengthComputable || !onProgress) return;
      onProgress(Math.round((event.loaded / event.total) * 100));
    };
    request.onload = () => {
      if (request.status >= 200 && request.status < 300) {
        onProgress?.(100);
        resolve();
        return;
      }
      reject(new CosUploadError(request.status, request.responseText));
    };
    request.onerror = () => reject(new CosUploadError(0, ""));
    request.send(file);
  });
}

async function uploadViaProxy(
  file: File,
  options: {
    title?: string;
    folder?: string;
    durationSec?: number;
    language?: string;
    onProgress?: (progress: number) => void;
  }
) {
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

  const response = await fetch("/api/import/upload", {
    method: "POST",
    body: formData,
  });
  const payload = (await response.json().catch(() => ({}))) as DocumentResponse;
  if (!response.ok || !payload.document) {
    if (response.status === 401) throw new Error("unauthorized");
    if (response.status === 413) throw new Error("proxy_file_too_large");
    throw new Error(payload.error ?? `proxy_upload_failed:${response.status}`);
  }
  options.onProgress?.(100);
  return payload.document;
}

export async function uploadImportedDocument({
  file,
  title,
  folder,
  durationSec,
  language,
  onProgress,
}: UploadImportedDocumentOptions) {
  const kind = inferImportKind(file);
  if (!kind) {
    throw new Error("unsupported_file_type");
  }

  const resolvedDurationSec =
    kind === "audio" && (!durationSec || durationSec <= 0)
      ? await probeAudioDurationInBrowser(file)
      : durationSec;

  const canFallbackToProxy = file.size <= PROXY_UPLOAD_MAX_FILE_BYTES;
  const contentType = inferUploadContentType(file, kind);

  const presignResponse = await fetch("/api/import/presign", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      filename: file.name,
      kind,
      sizeBytes: file.size,
      contentType,
    }),
  });
  const presignPayload = (await presignResponse.json().catch(() => ({}))) as Partial<PresignResponse>;

  if (presignResponse.status === 401) {
    throw new Error("unauthorized");
  }

  if (!presignResponse.ok || !presignPayload.uploadUrl || !presignPayload.ossKey) {
    if (presignResponse.status >= 500 && canFallbackToProxy) {
      return uploadViaProxy(file, {
        title,
        folder,
        durationSec: resolvedDurationSec,
        language,
        onProgress,
      });
    }
    throw new Error(presignPayload.error ?? `presign_failed:${presignResponse.status}`);
  }

  try {
    await putFileWithProgress(presignPayload.uploadUrl, file, presignPayload.contentType || contentType, onProgress);
  } catch (error) {
    if (
      error instanceof CosUploadError &&
      (error.status === 451 || error.status === 0 || error.status === 403 || error.status >= 500)
    ) {
      if (canFallbackToProxy) {
        return uploadViaProxy(file, {
          title,
          folder,
          durationSec: resolvedDurationSec,
          language,
          onProgress,
        });
      }
      throw new Error(`cos_upload_failed:${error.status}:over_4mb`);
    }
    throw error;
  }

  const documentResponse = await fetch("/api/import/document", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      title: title?.trim() || file.name.replace(/\.[^.]+$/, ""),
      kind,
      ossKey: presignPayload.ossKey,
      sizeBytes: file.size,
      folder: folder?.trim() || undefined,
      mimeType: presignPayload.contentType || contentType,
      durationSec: resolvedDurationSec,
      language,
    }),
  });
  const documentPayload = (await documentResponse.json().catch(() => ({}))) as DocumentResponse;
  if (!documentResponse.ok || !documentPayload.document) {
    throw new Error(documentPayload.error ?? `document_create_failed:${documentResponse.status}`);
  }

  return documentPayload.document;
}
