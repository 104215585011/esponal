// Timestamp: 2026-12-02 04:48
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Directory, File, Paths } from "expo-file-system";

import type { AudioCue } from "@/api/importAudio";
import type { LearningLanguage } from "@/lib/preferences";

export type LocalLibraryKind = "pdf" | "epub" | "audio";

export type LocalLibraryItem = {
  id: string;
  userId: string;
  title: string;
  filename: string;
  kind: LocalLibraryKind;
  folder: string | null;
  language: LearningLanguage;
  mimeType: string;
  sizeBytes: number;
  localUri: string;
  durationSec: number | null;
  unitCount: number;
  lastPosition: string;
  transcript: AudioCue[] | null;
  createdAt: string;
  updatedAt: string;
};

const AUDIO_EXTENSIONS = [".mp3", ".m4a", ".wav", ".ogg", ".aac", ".webm"];
const INDEX_PREFIX = "esponal.localLibrary.v1.";

function safePathSegment(raw: string): string {
  return (raw || "user").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 48) || "user";
}

function indexKeyForUser(userId: string): string {
  return `${INDEX_PREFIX}${userId}`;
}

export function isLocalImportId(id?: string | null): boolean {
  return typeof id === "string" && id.startsWith("loc_");
}

export function inferLocalImportKind(name: string, mimeType?: string | null): LocalLibraryKind | null {
  const lower = (name || "").trim().toLowerCase();
  const mime = (mimeType || "").trim().toLowerCase();
  if (!lower || lower.startsWith(".")) return null;
  if (lower.endsWith(".epub") || mime === "application/epub+zip") return "epub";
  if (lower.endsWith(".pdf") || mime === "application/pdf") return "pdf";
  if (mime.startsWith("audio/") || AUDIO_EXTENSIONS.some((ext) => lower.endsWith(ext))) {
    return "audio";
  }
  return null;
}

export function inferLocalMimeType(name: string, kind: LocalLibraryKind, mimeType?: string | null): string {
  const mime = (mimeType || "").trim().toLowerCase();
  if (kind === "pdf") return "application/pdf";
  if (kind === "epub") return "application/epub+zip";
  if (mime.startsWith("audio/")) {
    if (mime === "audio/x-m4a") return "audio/mp4";
    if (mime === "audio/mp3") return "audio/mpeg";
    return mime;
  }
  const lower = (name || "").trim().toLowerCase();
  if (lower.endsWith(".m4a") || lower.endsWith(".mp4")) return "audio/mp4";
  if (lower.endsWith(".wav")) return "audio/wav";
  if (lower.endsWith(".ogg")) return "audio/ogg";
  if (lower.endsWith(".aac")) return "audio/aac";
  if (lower.endsWith(".webm")) return "audio/webm";
  return "audio/mpeg";
}

function extensionForFile(name: string, kind: LocalLibraryKind): string {
  const match = /\.[a-zA-Z0-9]{2,5}$/.exec((name || "").trim());
  if (match) return match[0].toLowerCase();
  if (kind === "pdf") return ".pdf";
  if (kind === "epub") return ".epub";
  return ".mp3";
}

function generateLocalId(): string {
  return `loc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function ensureUserFilesDir(userId: string): Directory {
  const dir = new Directory(Paths.document, "local-library", safePathSegment(userId), "files");
  if (!dir.exists) {
    dir.create({ intermediates: true });
  }
  return dir;
}

function ensureUserParsedDir(userId: string): Directory {
  const dir = new Directory(Paths.document, "local-library", safePathSegment(userId), "parsed");
  if (!dir.exists) {
    dir.create({ intermediates: true });
  }
  return dir;
}

async function readIndex(userId: string): Promise<LocalLibraryItem[]> {
  if (!userId) return [];
  try {
    const raw = await AsyncStorage.getItem(indexKeyForUser(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as LocalLibraryItem[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function writeIndex(userId: string, items: LocalLibraryItem[]): Promise<void> {
  if (!userId) return;
  await AsyncStorage.setItem(indexKeyForUser(userId), JSON.stringify(items));
}

function extractReadableFolderName(dir: Directory): string {
  const rawName = (dir.name || "").trim();
  if (rawName && !rawName.includes(":")) {
    return rawName.slice(0, 80);
  }
  try {
    const decoded = decodeURIComponent(dir.uri || rawName);
    const cleaned = decoded.replace(/\/+$/, "");
    const parts = cleaned.split(/[/:]/).filter(Boolean);
    const last = parts[parts.length - 1]?.trim();
    if (last) return last.slice(0, 80);
  } catch {
    // ignore decode failure
  }
  return rawName.slice(0, 80) || "导入文件夹";
}

function extractReadableFileName(file: File): string {
  const rawName = (file.name || "").trim();
  if (rawName) {
    try {
      return decodeURIComponent(rawName);
    } catch {
      return rawName;
    }
  }
  try {
    const decoded = decodeURIComponent(file.uri || "");
    const seg = decoded.split(/[/:]/).filter(Boolean).pop();
    if (seg) return seg;
  } catch {
    // ignore
  }
  return "imported-file";
}

async function copyFileIntoDestination(source: File, dest: File): Promise<number> {
  if (dest.exists) {
    try {
      dest.delete();
    } catch {
      // ignore
    }
  }
  try {
    await source.copy(dest);
  } catch {
    const bytes = await source.bytes();
    dest.create({ overwrite: true });
    dest.write(bytes);
  }
  const size = typeof dest.size === "number" && dest.size > 0 ? dest.size : 0;
  return size;
}

export async function listLocalLibraryItems(userId: string): Promise<LocalLibraryItem[]> {
  const items = await readIndex(userId);
  return items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function getLocalLibraryItem(
  userId: string,
  localId: string
): Promise<LocalLibraryItem | null> {
  const items = await readIndex(userId);
  return items.find((item) => item.id === localId) ?? null;
}

export async function savePickedFileToLocalLibrary(input: {
  userId: string;
  sourceUri: string;
  filename: string;
  mimeType?: string | null;
  sizeBytes?: number;
  title?: string;
  kind?: LocalLibraryKind;
  folder?: string | null;
  language: LearningLanguage;
  durationSec?: number | null;
  unitCount?: number;
  lastPosition?: string;
  transcript?: AudioCue[] | null;
}): Promise<LocalLibraryItem> {
  const kind = input.kind ?? inferLocalImportKind(input.filename, input.mimeType);
  if (!kind) {
    throw new Error("不支持的文件格式（仅支持 PDF / EPUB / 常见音频）");
  }

  const id = generateLocalId();
  const ext = extensionForFile(input.filename, kind);
  const filesDir = ensureUserFilesDir(input.userId);
  const destFile = new File(filesDir, `${id}${ext}`);
  const srcFile = new File(input.sourceUri);

  const copiedBytes = await copyFileIntoDestination(srcFile, destFile);
  const sizeBytes = copiedBytes > 0 ? copiedBytes : (input.sizeBytes ?? 0);
  const mimeType = inferLocalMimeType(input.filename, kind, input.mimeType);
  const title =
    input.title?.trim() || input.filename.replace(/\.[^.]+$/, "").trim() || "未命名文件";
  const folder = input.folder?.trim().slice(0, 80) || null;
  const transcript =
    Array.isArray(input.transcript) && input.transcript.length > 0 ? input.transcript : null;
  const nowIso = new Date().toISOString();

  const item: LocalLibraryItem = {
    id,
    userId: input.userId,
    title,
    filename: input.filename,
    kind,
    folder,
    language: input.language,
    mimeType,
    sizeBytes,
    localUri: destFile.uri,
    durationSec:
      typeof input.durationSec === "number" && Number.isFinite(input.durationSec) && input.durationSec > 0
        ? Math.round(input.durationSec)
        : null,
    unitCount: transcript ? transcript.length : (input.unitCount ?? 0),
    lastPosition: input.lastPosition ?? "",
    transcript,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const existing = await readIndex(input.userId);
  await writeIndex(input.userId, [item, ...existing]);
  return item;
}

/**
 * 单级文件夹导入（Android SAF / Directory.pickDirectoryAsync）：
 * - 仅识别所选文件夹顶层直接包含的 PDF / EPUB / 音频文件；
 * - 内部嵌套子文件夹直接忽略，不递归扫描。
 */
export async function importSingleLevelFolderToLocalLibrary(input: {
  userId: string;
  language: LearningLanguage;
  onProgress?: (label: string) => void;
}): Promise<{
  canceled: boolean;
  folderName: string | null;
  imported: LocalLibraryItem[];
  skippedSubDirs: number;
  skippedUnsupported: number;
}> {
  let pickedDir: Directory;
  try {
    pickedDir = await Directory.pickDirectoryAsync();
  } catch {
    return {
      canceled: true,
      folderName: null,
      imported: [],
      skippedSubDirs: 0,
      skippedUnsupported: 0,
    };
  }

  const folderName = extractReadableFolderName(pickedDir);
  const entries = pickedDir.list();

  let skippedSubDirs = 0;
  let skippedUnsupported = 0;
  const acceptedFiles: Array<{ file: File; filename: string; kind: LocalLibraryKind }> = [];

  for (const entry of entries) {
    if (entry instanceof Directory) {
      skippedSubDirs += 1;
      continue;
    }
    const filename = extractReadableFileName(entry);
    const kind = inferLocalImportKind(filename, entry.type);
    if (!kind) {
      skippedUnsupported += 1;
      continue;
    }
    acceptedFiles.push({ file: entry, filename, kind });
  }

  const imported: LocalLibraryItem[] = [];
  for (let i = 0; i < acceptedFiles.length; i += 1) {
    const target = acceptedFiles[i];
    input.onProgress?.(`正在导入本机 ${i + 1}/${acceptedFiles.length} · ${target.filename}`);
    const saved = await savePickedFileToLocalLibrary({
      userId: input.userId,
      sourceUri: target.file.uri,
      filename: target.filename,
      mimeType: target.file.type,
      sizeBytes: typeof target.file.size === "number" ? target.file.size : undefined,
      kind: target.kind,
      folder: folderName,
      language: input.language,
    });
    imported.push(saved);
  }

  return {
    canceled: false,
    folderName,
    imported,
    skippedSubDirs,
    skippedUnsupported,
  };
}

export async function updateLocalLibraryItem(
  userId: string,
  localId: string,
  patch: Partial<Pick<LocalLibraryItem, "lastPosition" | "unitCount" | "durationSec" | "transcript" | "title" | "folder">>
): Promise<LocalLibraryItem | null> {
  const items = await readIndex(userId);
  let updatedItem: LocalLibraryItem | null = null;
  const next = items.map((item) => {
    if (item.id !== localId) return item;
    updatedItem = {
      ...item,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    return updatedItem;
  });
  if (updatedItem) {
    await writeIndex(userId, next);
  }
  return updatedItem;
}

export async function deleteLocalLibraryItem(userId: string, localId: string): Promise<void> {
  const items = await readIndex(userId);
  const target = items.find((item) => item.id === localId);
  const next = items.filter((item) => item.id !== localId);
  await writeIndex(userId, next);

  if (target?.localUri) {
    try {
      const f = new File(target.localUri);
      if (f.exists) f.delete();
    } catch {
      // ignore cleanup error
    }
  }
  try {
    const parsedFile = new File(ensureUserParsedDir(userId), `${localId}.json`);
    if (parsedFile.exists) parsedFile.delete();
  } catch {
    // ignore cleanup error
  }
}

export async function listLocalAudioSiblings(
  userId: string,
  folder: string | null
): Promise<LocalLibraryItem[]> {
  const items = await readIndex(userId);
  return items
    .filter((item) => item.kind === "audio" && (item.folder ?? null) === (folder ?? null))
    .sort((a, b) => a.title.localeCompare(b.title, "zh-CN", { numeric: true }));
}

export async function readCachedParsedLocalDoc<T>(
  userId: string,
  localId: string
): Promise<T | null> {
  try {
    const parsedFile = new File(ensureUserParsedDir(userId), `${localId}.json`);
    if (!parsedFile.exists) return null;
    const raw = await parsedFile.text();
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export async function writeCachedParsedLocalDoc(
  userId: string,
  localId: string,
  payload: unknown
): Promise<void> {
  try {
    const parsedFile = new File(ensureUserParsedDir(userId), `${localId}.json`);
    parsedFile.create({ overwrite: true });
    parsedFile.write(JSON.stringify(payload));
  } catch {
    // ignore cache write failure
  }
}
