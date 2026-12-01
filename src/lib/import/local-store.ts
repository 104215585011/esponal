// Timestamp: 2026-12-01 20:42
"use client";

import type { AudioTranscriptCue } from "./audio-subtitles";
import { inferSupportedImportKind, type LocalImportKind } from "./folder-filter";
import { inferUploadContentType, probeAudioDurationInBrowser } from "./upload-client";

export type LocalImportItem = {
  id: string;
  userId: string;
  title: string;
  filename: string;
  kind: LocalImportKind;
  folder: string | null;
  language: string;
  mimeType: string;
  sizeBytes: number;
  durationSec: number | null;
  unitCount: number;
  lastPosition: string;
  transcript: AudioTranscriptCue[] | null;
  createdAt: string;
  updatedAt: string;
};

type LocalBlobRecord = {
  id: string;
  userId: string;
  blob: Blob;
};

const DB_NAME = "esponal-local-library-v1";
const DB_VERSION = 1;
const STORE_ITEMS = "items";
const STORE_BLOBS = "blobs";

function openLocalDb(): Promise<IDBDatabase> {
  if (typeof window === "undefined" || typeof window.indexedDB === "undefined") {
    return Promise.reject(new Error("当前浏览器不支持本地存储（IndexedDB）"));
  }

  return new Promise((resolve, reject) => {
    const req = window.indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_ITEMS)) {
        const itemStore = db.createObjectStore(STORE_ITEMS, { keyPath: "id" });
        itemStore.createIndex("by_user", "userId", { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_BLOBS)) {
        db.createObjectStore(STORE_BLOBS, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("无法打开本地存储"));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("本地存储写入失败"));
    tx.onabort = () => reject(tx.error ?? new Error("本地存储操作被中止"));
  });
}

function reqResult<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("本地存储读取失败"));
  });
}

function generateLocalId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `loc_${crypto.randomUUID().replace(/-/g, "")}`;
  }
  return `loc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export async function saveLocalImportFile(input: {
  userId: string;
  file: File | Blob;
  filename?: string;
  title?: string;
  kind?: LocalImportKind;
  folder?: string | null;
  language?: string;
  durationSec?: number | null;
  unitCount?: number;
  lastPosition?: string;
  transcript?: AudioTranscriptCue[] | null;
}): Promise<LocalImportItem> {
  const filename =
    input.filename ||
    ("name" in input.file && typeof input.file.name === "string" ? input.file.name : "imported-file");
  const kind = input.kind ?? inferSupportedImportKind(filename, input.file.type || "");
  if (!kind) {
    throw new Error("不支持的文件格式（仅支持 PDF / EPUB / 常见音频）");
  }

  const fileForProbe =
    input.file instanceof File
      ? input.file
      : new File([input.file], filename, { type: input.file.type || "application/octet-stream" });

  let durationSec =
    typeof input.durationSec === "number" && Number.isFinite(input.durationSec) && input.durationSec > 0
      ? Math.round(input.durationSec)
      : null;
  if (kind === "audio" && !durationSec) {
    const probed = await probeAudioDurationInBrowser(fileForProbe).catch(() => undefined);
    if (probed && probed > 0) durationSec = probed;
  }

  const mimeType = inferUploadContentType(fileForProbe, kind);
  const title =
    input.title?.trim() || filename.replace(/\.[^.]+$/, "").trim() || "未命名文件";
  const folder = input.folder?.trim().slice(0, 80) || null;
  const nowIso = new Date().toISOString();
  const id = generateLocalId();
  const transcript =
    Array.isArray(input.transcript) && input.transcript.length > 0 ? input.transcript : null;

  const item: LocalImportItem = {
    id,
    userId: input.userId,
    title,
    filename,
    kind,
    folder,
    language: input.language || "es",
    mimeType,
    sizeBytes: input.file.size,
    durationSec,
    unitCount: transcript ? transcript.length : (input.unitCount ?? 0),
    lastPosition: input.lastPosition ?? "",
    transcript,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const db = await openLocalDb();
  try {
    const tx = db.transaction([STORE_ITEMS, STORE_BLOBS], "readwrite");
    tx.objectStore(STORE_ITEMS).put(item);
    tx.objectStore(STORE_BLOBS).put({
      id,
      userId: input.userId,
      blob: input.file,
    } satisfies LocalBlobRecord);
    await txDone(tx);
    return item;
  } finally {
    db.close();
  }
}

export async function listLocalImportItems(userId: string): Promise<LocalImportItem[]> {
  if (!userId) return [];
  const db = await openLocalDb();
  try {
    const tx = db.transaction(STORE_ITEMS, "readonly");
    const index = tx.objectStore(STORE_ITEMS).index("by_user");
    const rows = await reqResult(index.getAll(userId));
    return (rows as LocalImportItem[]).sort((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt)
    );
  } finally {
    db.close();
  }
}

export async function getLocalImportItem(
  userId: string,
  localId: string
): Promise<LocalImportItem | null> {
  if (!userId || !localId) return null;
  const db = await openLocalDb();
  try {
    const tx = db.transaction(STORE_ITEMS, "readonly");
    const row = (await reqResult(tx.objectStore(STORE_ITEMS).get(localId))) as
      | LocalImportItem
      | undefined;
    if (!row || row.userId !== userId) return null;
    return row;
  } finally {
    db.close();
  }
}

export async function getLocalImportBlob(
  userId: string,
  localId: string
): Promise<Blob | null> {
  if (!userId || !localId) return null;
  const db = await openLocalDb();
  try {
    const tx = db.transaction(STORE_BLOBS, "readonly");
    const row = (await reqResult(tx.objectStore(STORE_BLOBS).get(localId))) as
      | LocalBlobRecord
      | undefined;
    if (!row || row.userId !== userId) return null;
    return row.blob;
  } finally {
    db.close();
  }
}

export async function updateLocalImportProgress(
  userId: string,
  localId: string,
  patch: { lastPosition?: string; unitCount?: number; durationSec?: number }
): Promise<void> {
  const db = await openLocalDb();
  try {
    const tx = db.transaction(STORE_ITEMS, "readwrite");
    const store = tx.objectStore(STORE_ITEMS);
    const existing = (await reqResult(store.get(localId))) as LocalImportItem | undefined;
    if (!existing || existing.userId !== userId) return;
    const updated: LocalImportItem = {
      ...existing,
      ...(patch.lastPosition !== undefined ? { lastPosition: patch.lastPosition } : {}),
      ...(typeof patch.unitCount === "number" && patch.unitCount > 0 ? { unitCount: patch.unitCount } : {}),
      ...(typeof patch.durationSec === "number" && patch.durationSec > 0 ? { durationSec: Math.round(patch.durationSec) } : {}),
      updatedAt: new Date().toISOString(),
    };
    store.put(updated);
    await txDone(tx);
  } finally {
    db.close();
  }
}

export async function updateLocalImportTranscript(
  userId: string,
  localId: string,
  transcript: AudioTranscriptCue[],
  durationSec?: number
): Promise<void> {
  const db = await openLocalDb();
  try {
    const tx = db.transaction(STORE_ITEMS, "readwrite");
    const store = tx.objectStore(STORE_ITEMS);
    const existing = (await reqResult(store.get(localId))) as LocalImportItem | undefined;
    if (!existing || existing.userId !== userId) return;
    const updated: LocalImportItem = {
      ...existing,
      transcript,
      unitCount: transcript.length,
      ...(typeof durationSec === "number" && durationSec > 0 ? { durationSec: Math.round(durationSec) } : {}),
      updatedAt: new Date().toISOString(),
    };
    store.put(updated);
    await txDone(tx);
  } finally {
    db.close();
  }
}

export async function deleteLocalImportItem(userId: string, localId: string): Promise<void> {
  const db = await openLocalDb();
  try {
    const tx = db.transaction([STORE_ITEMS, STORE_BLOBS], "readwrite");
    const itemStore = tx.objectStore(STORE_ITEMS);
    const existing = (await reqResult(itemStore.get(localId))) as LocalImportItem | undefined;
    if (existing && existing.userId === userId) {
      itemStore.delete(localId);
      tx.objectStore(STORE_BLOBS).delete(localId);
    }
    await txDone(tx);
  } finally {
    db.close();
  }
}

export async function listLocalAudioSiblings(
  userId: string,
  folder: string | null
): Promise<LocalImportItem[]> {
  const all = await listLocalImportItems(userId);
  return all
    .filter((item) => item.kind === "audio" && (item.folder ?? null) === (folder ?? null))
    .sort((a, b) => a.title.localeCompare(b.title, "zh-CN", { numeric: true }));
}
