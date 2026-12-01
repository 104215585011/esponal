// Timestamp: 2026-12-01 20:42

/**
 * Pure single-level folder filtering helpers (zero external imports for direct node:test compatibility).
 */

export type LocalImportKind = "pdf" | "epub" | "audio";

const AUDIO_EXTENSIONS = [".mp3", ".m4a", ".wav", ".ogg", ".aac", ".webm"];

export function inferSupportedImportKind(name: string, mimeType = ""): LocalImportKind | null {
  const lower = (name || "").trim().toLowerCase();
  const type = (mimeType || "").trim().toLowerCase();
  if (!lower || lower.startsWith(".")) return null;
  if (lower.endsWith(".epub") || type === "application/epub+zip") return "epub";
  if (lower.endsWith(".pdf") || type === "application/pdf") return "pdf";
  if (type.startsWith("audio/") || AUDIO_EXTENSIONS.some((ext) => lower.endsWith(ext))) {
    return "audio";
  }
  return null;
}

export type FileLikeForFolderFilter = {
  name: string;
  type?: string;
  webkitRelativePath?: string;
};

export type FilteredFolderResult<T extends FileLikeForFolderFilter> = {
  folderName: string | null;
  accepted: Array<{ file: T; kind: LocalImportKind }>;
  skippedNested: number;
  skippedUnsupported: number;
};

/**
 * Enforces single-level folder import:
 * - For folder picks (`webkitRelativePath` present): ONLY direct children (`<folder>/<file>`, 2 segments) are accepted.
 *   Any file inside nested sub-folders (`segments.length > 2`) is ignored and counted in `skippedNested`.
 * - For direct file picks (no `webkitRelativePath`): all supported PDF/EPUB/audio files are accepted.
 */
export function filterSingleLevelFolderFiles<T extends FileLikeForFolderFilter>(
  files: T[],
  fallbackFolder: string | null = null
): FilteredFolderResult<T> {
  const accepted: Array<{ file: T; kind: LocalImportKind }> = [];
  let folderName: string | null = fallbackFolder?.trim() || null;
  let skippedNested = 0;
  let skippedUnsupported = 0;

  for (const file of files) {
    const rel = (file.webkitRelativePath || "").replace(/\\/g, "/").trim();
    if (rel) {
      const segments = rel.split("/").filter(Boolean);
      if (!folderName && segments.length >= 2) {
        folderName = segments[0];
      }
      // Strictly reject files inside nested sub-folders
      if (segments.length !== 2) {
        skippedNested += 1;
        continue;
      }
    }

    const kind = inferSupportedImportKind(file.name, file.type || "");
    if (!kind) {
      skippedUnsupported += 1;
      continue;
    }

    accepted.push({ file, kind });
  }

  return {
    folderName: folderName?.trim().slice(0, 80) || null,
    accepted,
    skippedNested,
    skippedUnsupported,
  };
}
