// Timestamp: 2026-12-02 08:42
"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  BookOpen,
  Check,
  CheckSquare,
  Cloud,
  CloudOff,
  CloudUpload,
  FileText,
  Folder,
  FolderPlus,
  HardDrive,
  Headphones,
  Loader2,
  Search,
  Trash2,
  Upload,
  X
} from "lucide-react";
import { filterSingleLevelFolderFiles } from "@/lib/import/folder-filter";
import {
  deleteLocalImportItem,
  getLocalImportBlob,
  listLocalImportItems,
  saveLocalImportFile,
  type LocalImportItem
} from "@/lib/import/local-store";
import type { StorageQuotaSummary } from "@/lib/import/quota";
import { uploadImportedDocument } from "@/lib/import/upload-client";

export type CloudShelfDocument = {
  id: string;
  title: string;
  kind: "pdf" | "epub" | "audio";
  status: string;
  failReason: string | null;
  sizeBytes: number;
  unitCount: number;
  lastPosition: string;
  folder: string | null;
  mimeType: string | null;
  durationSec: number | null;
  language: string;
  updatedAtIso: string;
};

type UnifiedItem =
  | { source: "cloud"; doc: CloudShelfDocument }
  | { source: "local"; item: LocalImportItem };

type FolderGroup = {
  key: string;
  folderName: string | null;
  displayName: string;
  items: UnifiedItem[];
  docCount: number;
  audioCount: number;
  localCount: number;
  cloudCount: number;
  totalBytes: number;
};

const ROOT_FOLDER_KEY = "__root__";
const LONG_PRESS_MS = 420;

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
  }
  if (bytes >= 1024 * 1024) {
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function formatDuration(sec?: number | null): string {
  if (!sec || sec <= 0) return "";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

function itemKind(entry: UnifiedItem): "pdf" | "epub" | "audio" {
  return entry.source === "cloud" ? entry.doc.kind : entry.item.kind;
}

function itemTitle(entry: UnifiedItem): string {
  return entry.source === "cloud" ? entry.doc.title : entry.item.title;
}

function itemSize(entry: UnifiedItem): number {
  return entry.source === "cloud" ? entry.doc.sizeBytes : entry.item.sizeBytes;
}

function itemFolder(entry: UnifiedItem): string | null {
  return entry.source === "cloud" ? entry.doc.folder : entry.item.folder;
}

function itemId(entry: UnifiedItem): string {
  return entry.source === "cloud" ? `cloud:${entry.doc.id}` : `local:${entry.item.id}`;
}

function itemHref(entry: UnifiedItem): string {
  return entry.source === "cloud" ? `/import/${entry.doc.id}` : `/import/local/${entry.item.id}`;
}

export function UnifiedFolderBookshelf({
  userId,
  initialCloudDocuments,
  initialQuota,
}: {
  userId: string;
  initialCloudDocuments: CloudShelfDocument[];
  initialQuota: StorageQuotaSummary;
}) {
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressFiredRef = useRef(false);

  const [cloudDocs, setCloudDocs] = useState<CloudShelfDocument[]>(initialCloudDocuments);
  const [localItems, setLocalItems] = useState<LocalImportItem[]>([]);
  const [localLoaded, setLocalLoaded] = useState(false);
  const [quota, setQuota] = useState<StorageQuotaSummary>(initialQuota);
  const [activeFolderKey, setActiveFolderKey] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchStatusLabel, setBatchStatusLabel] = useState("");
  const [importing, setImporting] = useState(false);
  const [notice, setNotice] = useState<{ tone: "neutral" | "error"; text: string } | null>(null);

  useEffect(() => {
    setCloudDocs(initialCloudDocuments);
  }, [initialCloudDocuments]);

  useEffect(() => {
    setQuota(initialQuota);
  }, [initialQuota]);

  const reloadLocal = useCallback(async () => {
    try {
      const items = await listLocalImportItems(userId);
      setLocalItems(items);
    } catch {
      setLocalItems([]);
    } finally {
      setLocalLoaded(true);
    }
  }, [userId]);

  const reloadCloud = useCallback(async () => {
    try {
      const res = await fetch("/api/import/documents?all=1", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as {
        documents?: Array<{
          id: string;
          title: string;
          kind: "pdf" | "epub" | "audio";
          status: string;
          failReason: string | null;
          sizeBytes: number;
          unitCount: number;
          lastPosition: string;
          folder: string | null;
          mimeType: string | null;
          durationSec: number | null;
          language: string;
          updatedAt: string;
        }>;
        storageQuota?: StorageQuotaSummary;
      };
      if (Array.isArray(data.documents)) {
        setCloudDocs(
          data.documents
            .filter((d) => d.status !== "failed")
            .map((d) => ({
              id: d.id,
              title: d.title,
              kind: d.kind,
              status: d.status,
              failReason: d.failReason,
              sizeBytes: d.sizeBytes,
              unitCount: d.unitCount,
              lastPosition: d.lastPosition,
              folder: d.folder,
              mimeType: d.mimeType,
              durationSec: d.durationSec,
              language: d.language,
              updatedAtIso: d.updatedAt,
            }))
        );
      }
      if (data.storageQuota) {
        setQuota(data.storageQuota);
      }
    } catch {
      // ignore refresh error
    }
  }, []);

  useEffect(() => {
    void reloadLocal();
  }, [reloadLocal]);

  const exitSelectMode = useCallback(() => {
    setSelectMode(false);
    setSelectedIds(new Set());
  }, []);

  const toggleSelected = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const enterSelectWith = useCallback((id: string) => {
    setSelectMode(true);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      next.add(id);
      return next;
    });
  }, []);

  const clearLongPress = useCallback(() => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  }, []);

  const startLongPress = useCallback(
    (id: string) => {
      if (selectMode) return;
      clearLongPress();
      longPressFiredRef.current = false;
      longPressTimerRef.current = setTimeout(() => {
        longPressFiredRef.current = true;
        enterSelectWith(id);
      }, LONG_PRESS_MS);
    },
    [clearLongPress, enterSelectWith, selectMode]
  );

  const handleEntryClick = useCallback(
    (entry: UnifiedItem) => {
      const id = itemId(entry);
      if (longPressFiredRef.current) {
        longPressFiredRef.current = false;
        return;
      }
      if (selectMode) {
        toggleSelected(id);
        return;
      }
      router.push(itemHref(entry));
    },
    [router, selectMode, toggleSelected]
  );

  const localTotalBytes = useMemo(
    () => localItems.reduce((sum, item) => sum + item.sizeBytes, 0),
    [localItems]
  );

  const folderGroups = useMemo<FolderGroup[]>(() => {
    const unified: UnifiedItem[] = [
      ...cloudDocs.filter((doc) => doc.status !== "failed").map((doc) => ({ source: "cloud" as const, doc })),
      ...localItems.map((item) => ({ source: "local" as const, item })),
    ];

    const map = new Map<string, UnifiedItem[]>();
    for (const entry of unified) {
      const folder = itemFolder(entry)?.trim() || null;
      const key = folder || ROOT_FOLDER_KEY;
      const list = map.get(key) ?? [];
      list.push(entry);
      map.set(key, list);
    }

    const groups: FolderGroup[] = [];
    for (const [key, entries] of map.entries()) {
      const sorted = [...entries].sort((a, b) =>
        itemTitle(a).localeCompare(itemTitle(b), "zh-CN", { numeric: true })
      );
      const folderName = key === ROOT_FOLDER_KEY ? null : key;
      groups.push({
        key,
        folderName,
        displayName: folderName || "未分类文件",
        items: sorted,
        docCount: sorted.filter((e) => itemKind(e) !== "audio").length,
        audioCount: sorted.filter((e) => itemKind(e) === "audio").length,
        localCount: sorted.filter((e) => e.source === "local").length,
        cloudCount: sorted.filter((e) => e.source === "cloud").length,
        totalBytes: sorted.reduce((sum, e) => sum + itemSize(e), 0),
      });
    }

    return groups.sort((a, b) => {
      if (a.key === ROOT_FOLDER_KEY && b.key !== ROOT_FOLDER_KEY) return 1;
      if (b.key === ROOT_FOLDER_KEY && a.key !== ROOT_FOLDER_KEY) return -1;
      return a.displayName.localeCompare(b.displayName, "zh-CN", { numeric: true });
    });
  }, [cloudDocs, localItems]);

  const activeGroup = useMemo(
    () => folderGroups.find((g) => g.key === activeFolderKey) ?? null,
    [folderGroups, activeFolderKey]
  );

  const filteredActiveItems = useMemo(() => {
    if (!activeGroup) return [];
    const q = searchQuery.trim().toLowerCase();
    if (!q) return activeGroup.items;
    return activeGroup.items.filter((entry) => itemTitle(entry).toLowerCase().includes(q));
  }, [activeGroup, searchQuery]);

  const activeDocs = useMemo(
    () => filteredActiveItems.filter((e) => itemKind(e) !== "audio"),
    [filteredActiveItems]
  );
  const activeAudios = useMemo(
    () => filteredActiveItems.filter((e) => itemKind(e) === "audio"),
    [filteredActiveItems]
  );

  const selectedEntries = useMemo(() => {
    if (!activeGroup) return [];
    return activeGroup.items.filter((entry) => selectedIds.has(itemId(entry)));
  }, [activeGroup, selectedIds]);

  const selectedLocalEntries = useMemo(
    () =>
      selectedEntries.filter(
        (entry): entry is { source: "local"; item: LocalImportItem } => entry.source === "local"
      ),
    [selectedEntries]
  );

  const selectedCloudEntries = useMemo(
    () =>
      selectedEntries.filter(
        (entry): entry is { source: "cloud"; doc: CloudShelfDocument } => entry.source === "cloud"
      ),
    [selectedEntries]
  );

  const allFilteredSelected =
    filteredActiveItems.length > 0 &&
    filteredActiveItems.every((entry) => selectedIds.has(itemId(entry)));

  const handleToggleSelectAll = () => {
    if (allFilteredSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(filteredActiveItems.map((entry) => itemId(entry))));
    }
  };

  const handleLocalImport = async (rawFiles: FileList | null, isFolderPick: boolean) => {
    if (!rawFiles || rawFiles.length === 0) return;
    setImporting(true);
    setNotice(null);

    try {
      const fileArray = Array.from(rawFiles);
      const filtered = filterSingleLevelFolderFiles(
        fileArray,
        !isFolderPick && activeGroup?.folderName ? activeGroup.folderName : null
      );

      if (filtered.accepted.length === 0) {
        const extra =
          filtered.skippedNested > 0
            ? `（已忽略 ${filtered.skippedNested} 个子文件夹内的文件，仅支持单级文件夹）`
            : "";
        setNotice({
          tone: "error",
          text: `未找到可导入的 PDF / EPUB / 音频文件${extra}`,
        });
        return;
      }

      let savedCount = 0;
      for (const entry of filtered.accepted) {
        await saveLocalImportFile({
          userId,
          file: entry.file,
          kind: entry.kind,
          folder: filtered.folderName,
        });
        savedCount += 1;
      }

      await reloadLocal();
      if (filtered.folderName) {
        setActiveFolderKey(filtered.folderName);
      }

      const skipParts: string[] = [];
      if (filtered.skippedNested > 0) {
        skipParts.push(`已跳过 ${filtered.skippedNested} 个子文件夹内文件`);
      }
      if (filtered.skippedUnsupported > 0) {
        skipParts.push(`已跳过 ${filtered.skippedUnsupported} 个不支持格式`);
      }

      setNotice({
        tone: "neutral",
        text: `已将 ${savedCount} 个文件保存到本机${filtered.folderName ? `「${filtered.folderName}」` : ""}（不占云端空间）${skipParts.length ? ` · ${skipParts.join("，")}` : ""}`,
      });
    } catch (err) {
      setNotice({
        tone: "error",
        text: err instanceof Error ? err.message : "保存到本机失败，请重试",
      });
    } finally {
      setImporting(false);
    }
  };

  const handleBatchAddToCloud = async () => {
    if (selectedLocalEntries.length === 0 || batchBusy) return;
    setBatchBusy(true);
    setNotice(null);
    let synced = 0;
    try {
      for (let i = 0; i < selectedLocalEntries.length; i += 1) {
        const { item } = selectedLocalEntries[i];
        setBatchStatusLabel(`正在加入云端 ${i + 1}/${selectedLocalEntries.length} · ${item.title}`);
        const blob = await getLocalImportBlob(userId, item.id);
        if (!blob) throw new Error(`「${item.title}」本机原件缺失`);
        const file = new File([blob], item.filename, { type: item.mimeType });
        await uploadImportedDocument({
          file,
          title: item.title,
          folder: item.folder ?? undefined,
          durationSec: item.durationSec ?? undefined,
          language: item.language,
          lastPosition: item.lastPosition || undefined,
          transcript: item.transcript ?? undefined,
        });
        await deleteLocalImportItem(userId, item.id);
        synced += 1;
      }
      await Promise.all([reloadLocal(), reloadCloud()]);
      router.refresh();
      exitSelectMode();
      setNotice({ tone: "neutral", text: `已将 ${synced} 个文件加入云端（跨设备可见）` });
    } catch (err) {
      await Promise.all([reloadLocal(), reloadCloud()]);
      setNotice({
        tone: "error",
        text:
          synced > 0
            ? `已加入云端 ${synced} 个，后续中止：${err instanceof Error ? err.message : "空间不足或网络异常"}`
            : err instanceof Error
              ? err.message
              : "加入云端失败，请检查网络或剩余空间",
      });
    } finally {
      setBatchBusy(false);
      setBatchStatusLabel("");
    }
  };

  const handleBatchMoveToLocal = async () => {
    if (selectedCloudEntries.length === 0 || batchBusy) return;
    setBatchBusy(true);
    setNotice(null);
    let moved = 0;
    let freedBytes = 0;
    try {
      for (let i = 0; i < selectedCloudEntries.length; i += 1) {
        const { doc } = selectedCloudEntries[i];
        setBatchStatusLabel(`正在移出云端 ${i + 1}/${selectedCloudEntries.length} · ${doc.title}`);
        const fileRes = await fetch(`/api/import/${doc.id}/file`, { cache: "no-store" });
        if (!fileRes.ok) throw new Error(`无法下载「${doc.title}」原件 (${fileRes.status})`);
        const blob = await fileRes.blob();

        let transcript: LocalImportItem["transcript"] = null;
        if (doc.kind === "audio") {
          const detailRes = await fetch(`/api/import/${doc.id}`, { cache: "no-store" }).catch(() => null);
          if (detailRes?.ok) {
            const detail = (await detailRes.json().catch(() => null)) as {
              document?: { transcript?: LocalImportItem["transcript"] };
            } | null;
            if (Array.isArray(detail?.document?.transcript)) {
              transcript = detail.document.transcript;
            }
          }
        }

        const ext = doc.kind === "pdf" ? ".pdf" : doc.kind === "epub" ? ".epub" : ".mp3";
        await saveLocalImportFile({
          userId,
          file: blob,
          filename: `${doc.title}${ext}`,
          title: doc.title,
          kind: doc.kind,
          folder: doc.folder,
          language: doc.language,
          durationSec: doc.durationSec,
          unitCount: doc.unitCount,
          lastPosition: doc.lastPosition,
          transcript,
        });

        const delRes = await fetch(`/api/import/${doc.id}`, { method: "DELETE" });
        if (!delRes.ok) throw new Error(`「${doc.title}」已存回本机，但云端删除失败`);
        moved += 1;
        freedBytes += doc.sizeBytes;
      }
      await Promise.all([reloadLocal(), reloadCloud()]);
      router.refresh();
      exitSelectMode();
      setNotice({
        tone: "neutral",
        text: `已将 ${moved} 个文件移出云端并保留在本机，释放 ${formatSize(freedBytes)} 云端空间`,
      });
    } catch (err) {
      await Promise.all([reloadLocal(), reloadCloud()]);
      setNotice({
        tone: "error",
        text: err instanceof Error ? err.message : "移出云端失败，请稍后重试",
      });
    } finally {
      setBatchBusy(false);
      setBatchStatusLabel("");
    }
  };

  const handleBatchDelete = async () => {
    if (selectedEntries.length === 0 || batchBusy) return;
    const confirmed = window.confirm(
      `确定删除选中的 ${selectedEntries.length} 个文件吗？其中云端文件删除后将释放云端空间。`
    );
    if (!confirmed) return;

    setBatchBusy(true);
    setNotice(null);
    let deleted = 0;
    try {
      for (let i = 0; i < selectedEntries.length; i += 1) {
        const entry = selectedEntries[i];
        setBatchStatusLabel(`正在删除 ${i + 1}/${selectedEntries.length} · ${itemTitle(entry)}`);
        if (entry.source === "local") {
          await deleteLocalImportItem(userId, entry.item.id);
        } else {
          const res = await fetch(`/api/import/${entry.doc.id}`, { method: "DELETE" });
          if (!res.ok) throw new Error(`删除「${entry.doc.title}」失败`);
        }
        deleted += 1;
      }
      await Promise.all([reloadLocal(), reloadCloud()]);
      router.refresh();
      exitSelectMode();
      setNotice({ tone: "neutral", text: `已删除 ${deleted} 个文件` });
    } catch (err) {
      await Promise.all([reloadLocal(), reloadCloud()]);
      setNotice({
        tone: "error",
        text: err instanceof Error ? err.message : "部分文件删除失败，请重试",
      });
    } finally {
      setBatchBusy(false);
      setBatchStatusLabel("");
    }
  };

  const quotaPct = useMemo(() => {
    if (quota.unlimited || !quota.maxBytes || quota.maxBytes <= 0) return 0;
    return Math.min(100, Math.round((quota.usedBytes / quota.maxBytes) * 100));
  }, [quota]);

  return (
    <div className="space-y-6 pb-20">
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".pdf,.epub,.mp3,.m4a,.wav,.ogg,.aac,.webm,audio/*,application/pdf,application/epub+zip"
        className="sr-only"
        onChange={(e) => {
          void handleLocalImport(e.target.files, false);
          e.target.value = "";
        }}
      />
      <input
        ref={folderInputRef}
        type="file"
        multiple
        // @ts-expect-error webkitdirectory is standard across desktop browsers for single-level folder picks
        webkitdirectory=""
        directory=""
        className="sr-only"
        onChange={(e) => {
          void handleLocalImport(e.target.files, true);
          e.target.value = "";
        }}
      />

      {/* Storage Quota & Local Import Bar */}
      <section className="rounded-2xl border border-zinc-200 bg-white p-4 shadow-card md:p-5">
        <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-zinc-700">
              <Cloud className="h-4 w-4 text-brand-600" aria-hidden />
              <span>云端同步空间（{quota.tierLabel}）</span>
              <span className="font-medium text-zinc-500">
                {formatSize(quota.usedBytes)} / {quota.unlimited || quota.maxBytes === null ? "不限" : formatSize(quota.maxBytes)}
                {" · "}
                {quota.usedFiles}{quota.maxFiles ? ` / ${quota.maxFiles}` : ""} 个云端文件
              </span>
            </div>
            {!quota.unlimited && quota.maxBytes !== null ? (
              <div className="h-2 w-full max-w-md overflow-hidden rounded-full bg-zinc-100">
                <div
                  className={`h-full rounded-full transition-all ${quotaPct >= 90 ? "bg-red-500" : "bg-brand-500"}`}
                  style={{ width: `${Math.max(quota.usedBytes > 0 ? 2 : 0, quotaPct)}%` }}
                />
              </div>
            ) : null}
            <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-500">
              <HardDrive className="h-3.5 w-3.5 text-zinc-400" aria-hidden />
              <span>
                本机存储：{localLoaded ? `${formatSize(localTotalBytes)} · ${localItems.length} 个文件` : "读取中…"}
                （默认存本机，不占云端额度；换设备仅显示已加入云端的文件）
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={importing || batchBusy}
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-zinc-200 bg-zinc-50 px-3.5 text-xs font-semibold text-zinc-800 transition hover:bg-zinc-100 disabled:opacity-50"
            >
              {importing ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <Upload className="h-3.5 w-3.5" aria-hidden />}
              导入本地文件
            </button>
            <button
              type="button"
              disabled={importing || batchBusy}
              onClick={() => folderInputRef.current?.click()}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-brand-600 px-3.5 text-xs font-semibold text-white transition hover:bg-brand-700 disabled:opacity-50"
            >
              {importing ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <FolderPlus className="h-3.5 w-3.5" aria-hidden />}
              导入文件夹（单级）
            </button>
          </div>
        </div>

        {notice ? (
          <p
            role="status"
            className={`mt-3 rounded-xl px-3.5 py-2 text-xs font-medium ${
              notice.tone === "error"
                ? "bg-red-50 text-red-700"
                : "bg-brand-50 text-brand-700"
            }`}
          >
            {notice.text}
          </p>
        ) : null}
      </section>

      {/* Folder Detail View vs Root Folder Grid */}
      {activeGroup ? (
        <section className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-zinc-200 bg-white px-4 py-3.5 shadow-card">
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={() => {
                  exitSelectMode();
                  setActiveFolderKey(null);
                  setSearchQuery("");
                }}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-zinc-200 px-2.5 text-xs font-semibold text-zinc-700 hover:bg-zinc-50"
              >
                <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
                全部文件夹
              </button>
              <Folder className="h-4 w-4 text-brand-600" aria-hidden />
              <h2 className="text-base font-bold text-zinc-900">{activeGroup.displayName}</h2>
              <span className="text-xs text-zinc-500">
                {activeGroup.docCount > 0 ? `${activeGroup.docCount} 文档` : ""}
                {activeGroup.docCount > 0 && activeGroup.audioCount > 0 ? " · " : ""}
                {activeGroup.audioCount > 0 ? `${activeGroup.audioCount} 音频` : ""}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {!selectMode ? (
                <>
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" aria-hidden />
                    <input
                      type="search"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="筛选文件名…"
                      className="h-9 rounded-lg border border-zinc-200 bg-zinc-50 pl-8 pr-3 text-xs text-zinc-800 outline-none focus:border-brand-500"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelectMode(true)}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-zinc-200 bg-zinc-50 px-3 text-xs font-semibold text-zinc-700 hover:bg-zinc-100"
                  >
                    <CheckSquare className="h-3.5 w-3.5 text-brand-600" aria-hidden />
                    多选
                  </button>
                </>
              ) : (
                <>
                  <span className="text-xs font-semibold text-brand-700">
                    已选 {selectedEntries.length} 项
                  </span>
                  <button
                    type="button"
                    onClick={handleToggleSelectAll}
                    className="inline-flex h-9 items-center rounded-lg border border-zinc-200 bg-zinc-50 px-3 text-xs font-semibold text-zinc-700 hover:bg-zinc-100"
                  >
                    {allFilteredSelected ? "取消全选" : "全选"}
                  </button>
                  <button
                    type="button"
                    disabled={batchBusy}
                    onClick={exitSelectMode}
                    className="inline-flex h-9 items-center gap-1 rounded-lg bg-zinc-900 px-3 text-xs font-semibold text-white hover:bg-zinc-800 disabled:opacity-50"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden />
                    完成
                  </button>
                </>
              )}
            </div>
          </div>

          {!selectMode ? (
            <p className="px-1 text-xs text-zinc-400">
              长按任意文件或音频（或点右上角「多选」）即可多选批量加入云端、移出云端或删除。
            </p>
          ) : null}

          {activeDocs.length > 0 ? (
            <div className="space-y-3">
              <h3 className="flex items-center gap-1.5 text-sm font-bold text-zinc-900">
                <BookOpen className="h-4 w-4 text-brand-600" aria-hidden />
                可阅览文档（{activeDocs.length}）
              </h3>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
                {activeDocs.map((entry) => {
                  const id = itemId(entry);
                  const checked = selectedIds.has(id);
                  return (
                    <button
                      key={id}
                      type="button"
                      onPointerDown={() => startLongPress(id)}
                      onPointerUp={clearLongPress}
                      onPointerLeave={clearLongPress}
                      onPointerCancel={clearLongPress}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        enterSelectWith(id);
                      }}
                      onClick={() => handleEntryClick(entry)}
                      className={`flex select-none flex-col justify-between gap-2.5 rounded-2xl border p-4 text-left shadow-card transition ${
                        checked
                          ? "border-brand-500 bg-brand-50/40 ring-2 ring-brand-500/20"
                          : "border-zinc-200 bg-white hover:border-brand-300"
                      }`}
                    >
                      <div className="flex w-full items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          {selectMode ? (
                            <span
                              className={`flex h-5 w-5 items-center justify-center rounded-full border ${
                                checked
                                  ? "border-brand-600 bg-brand-600 text-white"
                                  : "border-zinc-300 bg-white"
                              }`}
                            >
                              {checked ? <Check className="h-3 w-3" aria-hidden /> : null}
                            </span>
                          ) : null}
                          <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] font-semibold uppercase text-zinc-600">
                            {itemKind(entry)}
                          </span>
                        </div>
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                            entry.source === "cloud"
                              ? "bg-brand-50 text-brand-700"
                              : "bg-zinc-100 text-zinc-600"
                          }`}
                        >
                          {entry.source === "cloud" ? (
                            <>
                              <Cloud className="h-3 w-3" aria-hidden /> 云端
                            </>
                          ) : (
                            <>
                              <HardDrive className="h-3 w-3" aria-hidden /> 本机
                            </>
                          )}
                        </span>
                      </div>
                      <h4 className="line-clamp-2 text-sm font-bold text-zinc-900">
                        {itemTitle(entry)}
                      </h4>
                      <p className="text-[11px] text-zinc-500">
                        {formatSize(itemSize(entry))}
                        {entry.source === "cloud" && entry.doc.lastPosition ? " · 已保存阅读进度" : ""}
                        {entry.source === "local" && entry.item.lastPosition ? " · 已保存本机进度" : ""}
                      </p>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}

          {activeAudios.length > 0 ? (
            <div className="space-y-3">
              <h3 className="flex items-center gap-1.5 text-sm font-bold text-zinc-900">
                <Headphones className="h-4 w-4 text-brand-600" aria-hidden />
                可精听音频（{activeAudios.length}）
              </h3>
              <div className="divide-y divide-zinc-100 overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-card">
                {activeAudios.map((entry, idx) => {
                  const id = itemId(entry);
                  const checked = selectedIds.has(id);
                  const dur = entry.source === "cloud" ? entry.doc.durationSec : entry.item.durationSec;
                  const cueCount = entry.source === "cloud" ? entry.doc.unitCount : entry.item.unitCount;
                  return (
                    <button
                      key={id}
                      type="button"
                      onPointerDown={() => startLongPress(id)}
                      onPointerUp={clearLongPress}
                      onPointerLeave={clearLongPress}
                      onPointerCancel={clearLongPress}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        enterSelectWith(id);
                      }}
                      onClick={() => handleEntryClick(entry)}
                      className={`flex w-full select-none items-center justify-between gap-3 px-4 py-3 text-left transition ${
                        checked ? "bg-brand-50/50" : "hover:bg-zinc-50/70"
                      }`}
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-3">
                        {selectMode ? (
                          <span
                            className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border ${
                              checked
                                ? "border-brand-600 bg-brand-600 text-white"
                                : "border-zinc-300 bg-white"
                            }`}
                          >
                            {checked ? <Check className="h-3 w-3" aria-hidden /> : null}
                          </span>
                        ) : (
                          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-brand-50 text-xs font-bold text-brand-700">
                            {idx + 1}
                          </span>
                        )}
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-semibold text-zinc-900">
                            {itemTitle(entry)}
                          </p>
                          <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-zinc-500">
                            <span>{formatSize(itemSize(entry))}</span>
                            {dur ? <span>{formatDuration(dur)}</span> : null}
                            {cueCount > 0 ? (
                              <span className="font-medium text-brand-600">{cueCount} 句字幕</span>
                            ) : (
                              <span>未生成字幕</span>
                            )}
                          </div>
                        </div>
                      </div>
                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          entry.source === "cloud"
                            ? "bg-brand-50 text-brand-700"
                            : "bg-zinc-100 text-zinc-600"
                        }`}
                      >
                        {entry.source === "cloud" ? "云端" : "本机"}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}

          {activeDocs.length === 0 && activeAudios.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-zinc-200 bg-white p-8 text-center text-sm text-zinc-500">
              当前筛选下没有匹配文件。
            </div>
          ) : null}

          {/* Sticky Bottom Batch Action Bar in Multi-Select Mode */}
          {selectMode ? (
            <div className="fixed inset-x-0 bottom-4 z-40 mx-auto flex max-w-xl flex-col gap-2 rounded-2xl border border-zinc-200 bg-white/95 px-4 py-3 shadow-elevated backdrop-blur-md">
              {batchStatusLabel ? (
                <div className="flex items-center gap-2 text-xs font-medium text-brand-700">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                  <span className="truncate">{batchStatusLabel}</span>
                </div>
              ) : null}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-zinc-600">
                  已选 {selectedEntries.length} 项
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  {selectedLocalEntries.length > 0 ? (
                    <button
                      type="button"
                      disabled={batchBusy}
                      onClick={() => void handleBatchAddToCloud()}
                      className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-brand-600 px-3.5 text-xs font-semibold text-white hover:bg-brand-700 disabled:opacity-50"
                    >
                      <CloudUpload className="h-3.5 w-3.5" aria-hidden />
                      加入云端 ({selectedLocalEntries.length})
                    </button>
                  ) : null}
                  {selectedCloudEntries.length > 0 ? (
                    <button
                      type="button"
                      disabled={batchBusy}
                      onClick={() => void handleBatchMoveToLocal()}
                      className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-zinc-200 bg-zinc-50 px-3.5 text-xs font-semibold text-zinc-700 hover:bg-zinc-100 disabled:opacity-50"
                    >
                      <CloudOff className="h-3.5 w-3.5" aria-hidden />
                      移出云端 ({selectedCloudEntries.length})
                    </button>
                  ) : null}
                  <button
                    type="button"
                    disabled={batchBusy || selectedEntries.length === 0}
                    onClick={() => void handleBatchDelete()}
                    className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-red-50 px-3.5 text-xs font-semibold text-red-600 hover:bg-red-100 disabled:opacity-40"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden />
                    删除 ({selectedEntries.length})
                  </button>
                </div>
              </div>
            </div>
          ) : null}
        </section>
      ) : folderGroups.length === 0 && localLoaded ? (
        <div className="rounded-2xl border border-dashed border-zinc-200 bg-white p-8 text-center shadow-card">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-brand-50 text-brand-600">
            <FileText className="h-6 w-6" aria-hidden />
          </div>
          <h2 className="mt-4 text-base font-semibold text-zinc-900">书架还是空的</h2>
          <p className="mt-1 text-sm text-zinc-500">
            点上方「导入本地文件」或「导入文件夹（单级）」，默认存入本机（不占云端空间），需要多端同步时再长按多选加入云端。
          </p>
        </div>
      ) : (
        <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {folderGroups.map((group) => {
            const storageBadge =
              group.cloudCount > 0 && group.localCount > 0
                ? "本机 + 云端"
                : group.cloudCount > 0
                  ? "云端同步"
                  : "仅本机";
            return (
              <button
                key={group.key}
                type="button"
                onClick={() => {
                  exitSelectMode();
                  setActiveFolderKey(group.key);
                }}
                className="group flex flex-col justify-between gap-4 rounded-2xl border border-zinc-200 bg-white p-5 text-left shadow-card transition hover:-translate-y-[2px] hover:border-brand-300 hover:shadow-elevated"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-brand-50 text-brand-600 transition group-hover:bg-brand-100">
                    <Folder className="h-5 w-5" aria-hidden />
                  </div>
                  <span
                    className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ${
                      group.cloudCount > 0
                        ? "bg-brand-50 text-brand-700"
                        : "bg-zinc-100 text-zinc-600"
                    }`}
                  >
                    {storageBadge}
                  </span>
                </div>

                <div>
                  <h3 className="line-clamp-2 text-base font-bold text-zinc-900">
                    {group.displayName}
                  </h3>
                  <p className="mt-1 text-xs text-zinc-500">
                    {group.docCount > 0 ? `${group.docCount} 本文档` : ""}
                    {group.docCount > 0 && group.audioCount > 0 ? " · " : ""}
                    {group.audioCount > 0 ? `${group.audioCount} 条音频` : ""}
                    {" · "}
                    {formatSize(group.totalBytes)}
                  </p>
                </div>

                <div className="flex items-center justify-between border-t border-zinc-100 pt-3 text-xs font-semibold text-brand-600">
                  <span>打开文件夹阅览</span>
                  <span className="text-zinc-400">共 {group.items.length} 项 →</span>
                </div>
              </button>
            );
          })}
        </section>
      )}
    </div>
  );
}
