// Timestamp: 2026-12-02 04:55
import { useCallback, useEffect, useMemo, useState } from "react";
import * as DocumentPicker from "expo-document-picker";
import {
  ActivityIndicator,
  Alert,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  Pressable,
  View
} from "react-native";
import { useRouter } from "expo-router";

import { apiFetch, tokenStore } from "@/api/client";
import {
  downloadCloudFileToTemp,
  fetchAudioDetail,
  uploadLocalItemToCloud,
  type StorageQuotaSummary
} from "@/api/importAudio";
import { useAuth } from "@/auth/AuthProvider";
import { AppIcon } from "@/components/AppIcon";
import { usePreferences } from "@/hooks/usePreferences";
import {
  deleteLocalLibraryItem,
  importSingleLevelFolderToLocalLibrary,
  inferLocalImportKind,
  listLocalLibraryItems,
  savePickedFileToLocalLibrary,
  type LocalLibraryItem
} from "@/lib/localLibrary";
import { getPreferences } from "@/lib/preferences";
import { colors, radius, spacing } from "@/theme";

const FOLDER_PAGE_SIZE = 24;
const ROOT_FOLDER_KEY = "__root__";

export type ImportedDoc = {
  id: string;
  language?: string;
  title: string;
  kind: "pdf" | "epub" | "audio";
  status: string;
  failReason?: string | null;
  sizeBytes?: number;
  unitCount: number;
  lastPosition: string;
  folder?: string | null;
  mimeType?: string | null;
  durationSec?: number | null;
  updatedAt?: string;
};

type UnifiedEntry =
  | { source: "cloud"; doc: ImportedDoc }
  | { source: "local"; item: LocalLibraryItem };

type FolderGroup = {
  key: string;
  folderName: string | null;
  displayName: string;
  items: UnifiedEntry[];
  docCount: number;
  audioCount: number;
  localCount: number;
  cloudCount: number;
  totalBytes: number;
};

function formatFileSize(bytes?: number | null) {
  if (bytes == null) return "不限";
  if (bytes <= 0) return "0 MB";
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function formatClock(seconds?: number | null) {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return "";
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

function entryId(entry: UnifiedEntry): string {
  return entry.source === "cloud" ? `cloud:${entry.doc.id}` : `local:${entry.item.id}`;
}

function entryKind(entry: UnifiedEntry): "pdf" | "epub" | "audio" {
  return entry.source === "cloud" ? entry.doc.kind : entry.item.kind;
}

function entryTitle(entry: UnifiedEntry): string {
  return entry.source === "cloud" ? entry.doc.title : entry.item.title;
}

function entrySize(entry: UnifiedEntry): number {
  return entry.source === "cloud" ? (entry.doc.sizeBytes ?? 0) : entry.item.sizeBytes;
}

function entryFolder(entry: UnifiedEntry): string | null {
  const f = entry.source === "cloud" ? entry.doc.folder : entry.item.folder;
  return f?.trim() || null;
}

function formatEntryMeta(entry: UnifiedEntry): string {
  const kind = entryKind(entry);
  const size = formatFileSize(entrySize(entry));
  const unitCount = entry.source === "cloud" ? entry.doc.unitCount : entry.item.unitCount;
  const lastPos = entry.source === "cloud" ? entry.doc.lastPosition : entry.item.lastPosition;
  const dur = entry.source === "cloud" ? entry.doc.durationSec : entry.item.durationSec;

  if (kind === "audio") {
    const durStr = formatClock(dur);
    const m = /^audio:(\d+(?:\.\d+)?)$/.exec(lastPos || "");
    const heard = m ? `听到 ${formatClock(Number(m[1]))}` : "";
    const sub = unitCount > 0 ? `${unitCount} 句字幕` : "未生成字幕";
    return [size, durStr, heard || sub].filter(Boolean).join(" · ");
  }

  if (kind === "epub") {
    const m = /^epub:(\d+)/.exec(lastPos || "");
    const pos = m ? `第 ${Number(m[1]) + 1} 章` : "点开阅读";
    return [size, pos].filter(Boolean).join(" · ");
  }

  const m = /^pdf:(\d+)/.exec(lastPos || "");
  const pos = m ? `第 ${Number(m[1])} 页` : "点开阅读";
  return [size, pos].filter(Boolean).join(" · ");
}

/**
 * 统一文件夹书架（本机优先 + 可选云端同步）：
 * - 导入文件与单级文件夹默认保存到手机本机 Paths.document（不占云端空间）
 * - 顶部直观展示云端免费/会员空间（300M / 2G / 5G）与本机存储占用
 * - 文件夹内混合阅览 PDF / EPUB 文档与音频精听
 * - 任意文件/文件夹支持一键「加入云端」或「移出云端（保留本机）」
 */
export function ImportShelfPanel() {
  const router = useRouter();
  const { user } = useAuth();
  const prefs = usePreferences();

  const [resolvedUserId, setResolvedUserId] = useState<string>(user?.id ?? "");
  const [cloudDocs, setCloudDocs] = useState<ImportedDoc[]>([]);
  const [localItems, setLocalItems] = useState<LocalLibraryItem[]>([]);
  const [quota, setQuota] = useState<StorageQuotaSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [importingLabel, setImportingLabel] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [activeFolderKey, setActiveFolderKey] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [visibleCount, setVisibleCount] = useState(FOLDER_PAGE_SIZE);
  const [error, setError] = useState("");

  useEffect(() => {
    if (user?.id) {
      setResolvedUserId(user.id);
      return;
    }
    void tokenStore.getUser<{ id?: string }>().then((cached) => {
      if (cached?.id) setResolvedUserId(cached.id);
    });
  }, [user?.id]);

  const loadAll = useCallback(
    async (isRefresh = false) => {
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      setError("");

      const uid =
        resolvedUserId ||
        user?.id ||
        (await tokenStore.getUser<{ id?: string }>().then((u) => u?.id ?? ""));
      if (uid && uid !== resolvedUserId) setResolvedUserId(uid);

      try {
        const [cloudRes, localList] = await Promise.all([
          apiFetch<{ documents?: ImportedDoc[]; storageQuota?: StorageQuotaSummary }>(
            "/api/import/documents?all=1"
          ).catch((e) => {
            setError(e instanceof Error ? e.message : "加载云端书架失败");
            return null;
          }),
          uid ? listLocalLibraryItems(uid).catch(() => []) : Promise.resolve([])
        ]);

        if (cloudRes) {
          setCloudDocs((cloudRes.documents ?? []).filter((d) => d.status !== "failed"));
          if (cloudRes.storageQuota) setQuota(cloudRes.storageQuota);
        }
        setLocalItems(localList);
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [resolvedUserId, user?.id]
  );

  useEffect(() => {
    void loadAll(false);
  }, [loadAll]);

  const localTotalBytes = useMemo(
    () => localItems.reduce((sum, item) => sum + item.sizeBytes, 0),
    [localItems]
  );

  const folderGroups = useMemo<FolderGroup[]>(() => {
    const unified: UnifiedEntry[] = [
      ...cloudDocs.map((doc) => ({ source: "cloud" as const, doc })),
      ...localItems.map((item) => ({ source: "local" as const, item }))
    ];

    const map = new Map<string, UnifiedEntry[]>();
    for (const entry of unified) {
      const folder = entryFolder(entry);
      const key = folder || ROOT_FOLDER_KEY;
      const list = map.get(key) ?? [];
      list.push(entry);
      map.set(key, list);
    }

    const groups: FolderGroup[] = [];
    for (const [key, list] of map.entries()) {
      const sorted = [...list].sort((a, b) =>
        entryTitle(a).localeCompare(entryTitle(b), "zh-CN", { numeric: true })
      );
      const folderName = key === ROOT_FOLDER_KEY ? null : key;
      groups.push({
        key,
        folderName,
        displayName: folderName || "未分类文件",
        items: sorted,
        docCount: sorted.filter((e) => entryKind(e) !== "audio").length,
        audioCount: sorted.filter((e) => entryKind(e) === "audio").length,
        localCount: sorted.filter((e) => e.source === "local").length,
        cloudCount: sorted.filter((e) => e.source === "cloud").length,
        totalBytes: sorted.reduce((sum, e) => sum + entrySize(e), 0)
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

  const filteredItems = useMemo(() => {
    if (!activeGroup) return [];
    const q = searchQuery.trim().toLowerCase();
    if (!q) return activeGroup.items;
    return activeGroup.items.filter((e) => entryTitle(e).toLowerCase().includes(q));
  }, [activeGroup, searchQuery]);

  const activeDocs = useMemo(
    () => filteredItems.filter((e) => entryKind(e) !== "audio"),
    [filteredItems]
  );
  const activeAudios = useMemo(
    () => filteredItems.filter((e) => entryKind(e) === "audio"),
    [filteredItems]
  );

  const handleImportLocalFiles = useCallback(async () => {
    if (!resolvedUserId || importingLabel) return;
    try {
      const picked = await DocumentPicker.getDocumentAsync({
        type: ["application/pdf", "application/epub+zip", "audio/*", "*/*"],
        multiple: true,
        copyToCacheDirectory: true
      });
      if (picked.canceled || !picked.assets?.length) return;

      const lang = getPreferences().learningLang;
      const targetFolder = activeGroup?.folderName ?? null;
      let savedCount = 0;
      let skipped = 0;

      for (let i = 0; i < picked.assets.length; i += 1) {
        const asset = picked.assets[i];
        const kind = inferLocalImportKind(asset.name, asset.mimeType);
        if (!kind) {
          skipped += 1;
          continue;
        }
        setImportingLabel(`正在保存到本机 ${i + 1}/${picked.assets.length} · ${asset.name}`);
        await savePickedFileToLocalLibrary({
          userId: resolvedUserId,
          sourceUri: asset.uri,
          filename: asset.name,
          mimeType: asset.mimeType,
          sizeBytes: asset.size,
          kind,
          folder: targetFolder,
          language: lang
        });
        savedCount += 1;
      }

      await loadAll(true);
      if (savedCount === 0) {
        Alert.alert("未找到支持的文件", "仅支持 PDF、EPUB 与常见音频（MP3/M4A/WAV/OGG）。");
      } else {
        Alert.alert(
          "已保存到本机",
          `成功导入 ${savedCount} 个文件到本机书架（不占云端空间）${skipped > 0 ? `，已跳过 ${skipped} 个不支持格式` : ""}。需要跨设备同步时可随时点「加入云端」。`
        );
      }
    } catch (e) {
      Alert.alert("导入失败", e instanceof Error ? e.message : "请重试");
    } finally {
      setImportingLabel("");
    }
  }, [activeGroup?.folderName, importingLabel, loadAll, resolvedUserId]);

  const handleImportSingleLevelFolder = useCallback(async () => {
    if (!resolvedUserId || importingLabel) return;
    setImportingLabel("请选择文件夹…");
    try {
      const res = await importSingleLevelFolderToLocalLibrary({
        userId: resolvedUserId,
        language: getPreferences().learningLang,
        onProgress: (label) => setImportingLabel(label)
      });
      if (res.canceled) return;

      await loadAll(true);
      if (res.imported.length === 0) {
        Alert.alert(
          "文件夹内无可导入文件",
          `未发现 PDF / EPUB / 音频文件${res.skippedSubDirs > 0 ? `（已按规则忽略 ${res.skippedSubDirs} 个内部子文件夹）` : ""}。`
        );
        return;
      }

      if (res.folderName) {
        setActiveFolderKey(res.folderName);
      }
      const hints: string[] = [];
      if (res.skippedSubDirs > 0) hints.push(`已忽略 ${res.skippedSubDirs} 个子文件夹`);
      if (res.skippedUnsupported > 0) hints.push(`已跳过 ${res.skippedUnsupported} 个其他格式`);

      Alert.alert(
        "文件夹导入成功",
        `已将「${res.folderName}」中 ${res.imported.length} 个文件保存到本机（不占云端空间）${hints.length ? `。${hints.join("，")}` : ""}。`
      );
    } catch (e) {
      Alert.alert("导入文件夹失败", e instanceof Error ? e.message : "请重试");
    } finally {
      setImportingLabel("");
    }
  }, [importingLabel, loadAll, resolvedUserId]);

  const handleSyncLocalToCloud = useCallback(
    async (item: LocalLibraryItem) => {
      if (!resolvedUserId || busyId) return;
      setBusyId(`local:${item.id}`);
      try {
        await uploadLocalItemToCloud(item);
        await deleteLocalLibraryItem(resolvedUserId, item.id);
        await loadAll(true);
        Alert.alert("已加入云端", `「${item.title}」已上传到云端，可在多设备同步。`);
      } catch (e) {
        Alert.alert("上传云端失败", e instanceof Error ? e.message : "请检查网络或云端剩余空间");
      } finally {
        setBusyId(null);
      }
    },
    [busyId, loadAll, resolvedUserId]
  );

  const handleMoveCloudToLocal = useCallback(
    async (doc: ImportedDoc) => {
      if (!resolvedUserId || busyId) return;
      setBusyId(`cloud:${doc.id}`);
      try {
        const tempUri = await downloadCloudFileToTemp(doc.id, doc.kind, doc.mimeType);
        let transcript: LocalLibraryItem["transcript"] = null;
        if (doc.kind === "audio") {
          const detail = await fetchAudioDetail(doc.id).catch(() => null);
          if (Array.isArray(detail?.document?.transcript)) {
            transcript = detail.document.transcript;
          }
        }
        const ext = doc.kind === "pdf" ? ".pdf" : doc.kind === "epub" ? ".epub" : ".mp3";
        await savePickedFileToLocalLibrary({
          userId: resolvedUserId,
          sourceUri: tempUri,
          filename: `${doc.title}${ext}`,
          title: doc.title,
          kind: doc.kind,
          folder: doc.folder ?? null,
          language: (doc.language as LocalLibraryItem["language"]) || prefs.learningLang,
          sizeBytes: doc.sizeBytes,
          durationSec: doc.durationSec,
          unitCount: doc.unitCount,
          lastPosition: doc.lastPosition,
          transcript
        });
        await apiFetch(`/api/import/${encodeURIComponent(doc.id)}`, { method: "DELETE" });
        await loadAll(true);
        Alert.alert(
          "已移出云端",
          `「${doc.title}」已保存到本机并释放 ${formatFileSize(doc.sizeBytes)} 云端空间。`
        );
      } catch (e) {
        Alert.alert("移出云端失败", e instanceof Error ? e.message : "请稍后重试");
      } finally {
        setBusyId(null);
      }
    },
    [busyId, loadAll, prefs.learningLang, resolvedUserId]
  );

  const handleDeleteEntry = useCallback(
    (entry: UnifiedEntry) => {
      if (!resolvedUserId || busyId) return;
      const label = entryTitle(entry);
      Alert.alert(
        entry.source === "cloud" ? "删除云端文件" : "删除本机文件",
        entry.source === "cloud"
          ? `确定删除云端文件「${label}」吗？删除后将释放云端空间。`
          : `确定删除本机文件「${label}」吗？`,
        [
          { text: "取消", style: "cancel" },
          {
            text: "删除",
            style: "destructive",
            onPress: () => {
              setBusyId(entryId(entry));
              void (async () => {
                try {
                  if (entry.source === "local") {
                    await deleteLocalLibraryItem(resolvedUserId, entry.item.id);
                  } else {
                    await apiFetch(`/api/import/${encodeURIComponent(entry.doc.id)}`, {
                      method: "DELETE"
                    });
                  }
                  await loadAll(true);
                } catch (e) {
                  Alert.alert("删除失败", e instanceof Error ? e.message : "请重试");
                } finally {
                  setBusyId(null);
                }
              })();
            }
          }
        ]
      );
    },
    [busyId, loadAll, resolvedUserId]
  );

  const handleSyncFolderToCloud = useCallback(
    async (group: FolderGroup) => {
      if (!resolvedUserId || busyId) return;
      const locals = group.items.filter(
        (e): e is { source: "local"; item: LocalLibraryItem } => e.source === "local"
      );
      if (locals.length === 0) return;

      setBusyId(`folder:${group.key}`);
      let synced = 0;
      try {
        for (let i = 0; i < locals.length; i += 1) {
          const item = locals[i].item;
          setImportingLabel(`正在加入云端 ${i + 1}/${locals.length} · ${item.title}`);
          await uploadLocalItemToCloud(item);
          await deleteLocalLibraryItem(resolvedUserId, item.id);
          synced += 1;
        }
        await loadAll(true);
        Alert.alert("同步完成", `已将 ${synced} 个文件加入云端。`);
      } catch (e) {
        await loadAll(true);
        Alert.alert(
          "部分上传中止",
          `已同步 ${synced} 个文件，后续失败：${e instanceof Error ? e.message : "空间不足或网络错误"}`
        );
      } finally {
        setImportingLabel("");
        setBusyId(null);
      }
    },
    [busyId, loadAll, resolvedUserId]
  );

  const openEntry = useCallback(
    (entry: UnifiedEntry) => {
      const kind = entryKind(entry);
      const id = entry.source === "cloud" ? entry.doc.id : entry.item.id;
      const title = entryTitle(entry);
      const lang = entry.source === "cloud" ? (entry.doc.language ?? prefs.learningLang) : entry.item.language;
      const lastPosition = entry.source === "cloud" ? entry.doc.lastPosition : entry.item.lastPosition;

      if (kind === "audio") {
        router.push({
          pathname: "/import/audio",
          params: { id, title, language: lang }
        } as never);
      } else {
        router.push({
          pathname: "/import/[id]",
          params: { id, title, kind, language: lang, lastPosition }
        } as never);
      }
    },
    [prefs.learningLang, router]
  );

  const quotaPct = useMemo(() => {
    if (!quota || quota.unlimited || !quota.maxBytes || quota.maxBytes <= 0) return 0;
    return Math.min(100, Math.round((quota.usedBytes / quota.maxBytes) * 100));
  }, [quota]);

  return (
    <ScrollView
      contentContainerStyle={styles.container}
      refreshControl={
        <RefreshControl
          onRefresh={() => void loadAll(true)}
          refreshing={refreshing}
          tintColor={colors.brand500}
        />
      }
    >
      {/* 顶部空间概览卡 + 本地/文件夹导入入口 */}
      <View style={styles.quotaCard}>
        <View style={styles.quotaHeader}>
          <Text style={styles.quotaTitle}>
            云端同步空间{quota ? `（${quota.tierLabel}）` : ""}
          </Text>
          <Text style={styles.quotaValue}>
            {quota
              ? `${formatFileSize(quota.usedBytes)} / ${quota.unlimited || quota.maxBytes === null ? "不限" : formatFileSize(quota.maxBytes)}`
              : "加载中…"}
          </Text>
        </View>

        {quota && !quota.unlimited && quota.maxBytes !== null ? (
          <View style={styles.progressTrack}>
            <View
              style={[
                styles.progressFill,
                {
                  width: `${Math.max(quota.usedBytes > 0 ? 3 : 0, quotaPct)}%`,
                  backgroundColor: quotaPct >= 90 ? colors.danger : colors.brand500
                }
              ]}
            />
          </View>
        ) : null}

        <Text style={styles.quotaSub}>
          {quota
            ? `云端文件 ${quota.usedFiles}${quota.maxFiles ? `/${quota.maxFiles}` : ""} · `
            : ""}
          本机存储 {formatFileSize(localTotalBytes)}（{localItems.length} 个文件，不占云端空间）
        </Text>

        <View style={styles.importRow}>
          <Pressable
            disabled={Boolean(importingLabel || busyId)}
            onPress={() => void handleImportLocalFiles()}
            style={({ pressed }) => [
              styles.importBtnSecondary,
              pressed && styles.pressed,
              Boolean(importingLabel || busyId) && styles.disabled
            ]}
          >
            <AppIcon color={colors.brand700} name="book" size={16} />
            <Text style={styles.importBtnSecondaryText}>导入本地文件</Text>
          </Pressable>

          <Pressable
            disabled={Boolean(importingLabel || busyId)}
            onPress={() => void handleImportSingleLevelFolder()}
            style={({ pressed }) => [
              styles.importBtnPrimary,
              pressed && styles.pressed,
              Boolean(importingLabel || busyId) && styles.disabled
            ]}
          >
            <AppIcon color="#FFFFFF" name="shelf" size={16} />
            <Text style={styles.importBtnPrimaryText}>导入文件夹（单级）</Text>
          </Pressable>
        </View>

        {importingLabel ? (
          <View style={styles.progressRow}>
            <ActivityIndicator color={colors.brand600} size="small" />
            <Text numberOfLines={1} style={styles.progressLabel}>
              {importingLabel}
            </Text>
          </View>
        ) : null}
      </View>

      {error ? <Text style={styles.errorText}>{error}</Text> : null}

      {loading ? (
        <View style={styles.centerBox}>
          <ActivityIndicator color={colors.brand500} />
          <Text style={styles.hintText}>正在加载书架…</Text>
        </View>
      ) : activeGroup ? (
        /* 文件夹内部视图（混合展示文档 + 音频） */
        <View style={styles.folderDetailWrap}>
          <View style={styles.folderBar}>
            <Pressable
              onPress={() => {
                setActiveFolderKey(null);
                setSearchQuery("");
                setVisibleCount(FOLDER_PAGE_SIZE);
              }}
              style={styles.backFolderBtn}
            >
              <Text style={styles.backFolderText}>‹ 全部文件夹</Text>
            </Pressable>

            {activeGroup.localCount > 0 ? (
              <Pressable
                disabled={Boolean(busyId || importingLabel)}
                onPress={() => void handleSyncFolderToCloud(activeGroup)}
                style={[styles.syncAllBtn, Boolean(busyId || importingLabel) && styles.disabled]}
              >
                <Text style={styles.syncAllBtnText}>
                  本机 {activeGroup.localCount} 项加入云端
                </Text>
              </Pressable>
            ) : null}
          </View>

          <View style={styles.folderHeading}>
            <Text style={styles.folderTitle}>{activeGroup.displayName}</Text>
            <Text style={styles.folderSub}>
              {[
                activeGroup.docCount > 0 ? `${activeGroup.docCount} 本文档` : "",
                activeGroup.audioCount > 0 ? `${activeGroup.audioCount} 条音频` : "",
                formatFileSize(activeGroup.totalBytes)
              ]
                .filter(Boolean)
                .join(" · ")}
            </Text>
          </View>

          {activeGroup.items.length > 6 ? (
            <View style={styles.searchBox}>
              <AppIcon color={colors.textTertiary} name="search" size={15} />
              <TextInput
                onChangeText={setSearchQuery}
                placeholder="搜索文件夹内音频或文档…"
                placeholderTextColor={colors.textTertiary}
                style={styles.searchInput}
                value={searchQuery}
              />
            </View>
          ) : null}

          {activeDocs.length > 0 ? (
            <View style={styles.sectionBlock}>
              <Text style={styles.sectionHeading}>可阅览文档（{activeDocs.length}）</Text>
              {activeDocs.map((entry) => {
                const id = entryId(entry);
                const isBusy = busyId === id;
                return (
                  <View key={id} style={styles.itemCard}>
                    <Pressable onPress={() => openEntry(entry)} style={styles.itemMain}>
                      <View style={styles.badgeRow}>
                        <Text style={styles.kindTag}>{entryKind(entry).toUpperCase()}</Text>
                        <Text
                          style={[
                            styles.storageTag,
                            entry.source === "cloud" ? styles.storageTagCloud : styles.storageTagLocal
                          ]}
                        >
                          {entry.source === "cloud" ? "云端" : "本机"}
                        </Text>
                      </View>
                      <Text numberOfLines={2} style={styles.itemTitle}>
                        {entryTitle(entry)}
                      </Text>
                      <Text style={styles.itemMeta}>{formatEntryMeta(entry)}</Text>
                    </Pressable>

                    <View style={styles.itemActions}>
                      {entry.source === "local" ? (
                        <Pressable
                          disabled={Boolean(busyId)}
                          onPress={() => void handleSyncLocalToCloud(entry.item)}
                          style={styles.actionCloudBtn}
                        >
                          {isBusy ? (
                            <ActivityIndicator color={colors.brand700} size="small" />
                          ) : (
                            <Text style={styles.actionCloudText}>加入云端</Text>
                          )}
                        </Pressable>
                      ) : (
                        <Pressable
                          disabled={Boolean(busyId)}
                          onPress={() => void handleMoveCloudToLocal(entry.doc)}
                          style={styles.actionLocalBtn}
                        >
                          {isBusy ? (
                            <ActivityIndicator color={colors.text} size="small" />
                          ) : (
                            <Text style={styles.actionLocalText}>移出云端</Text>
                          )}
                        </Pressable>
                      )}
                      <Pressable
                        disabled={Boolean(busyId)}
                        onPress={() => handleDeleteEntry(entry)}
                        style={styles.actionDeleteBtn}
                      >
                        <Text style={styles.actionDeleteText}>删除</Text>
                      </Pressable>
                    </View>
                  </View>
                );
              })}
            </View>
          ) : null}

          {activeAudios.length > 0 ? (
            <View style={styles.sectionBlock}>
              <Text style={styles.sectionHeading}>可精听音频（{activeAudios.length}）</Text>
              {activeAudios.slice(0, visibleCount).map((entry, idx) => {
                const id = entryId(entry);
                const isBusy = busyId === id;
                return (
                  <View key={id} style={styles.itemCard}>
                    <Pressable onPress={() => openEntry(entry)} style={styles.itemMain}>
                      <View style={styles.badgeRow}>
                        <Text style={styles.indexTag}>#{idx + 1}</Text>
                        <Text
                          style={[
                            styles.storageTag,
                            entry.source === "cloud" ? styles.storageTagCloud : styles.storageTagLocal
                          ]}
                        >
                          {entry.source === "cloud" ? "云端" : "本机"}
                        </Text>
                      </View>
                      <Text numberOfLines={2} style={styles.itemTitle}>
                        {entryTitle(entry)}
                      </Text>
                      <Text style={styles.itemMeta}>{formatEntryMeta(entry)}</Text>
                    </Pressable>

                    <View style={styles.itemActions}>
                      {entry.source === "local" ? (
                        <Pressable
                          disabled={Boolean(busyId)}
                          onPress={() => void handleSyncLocalToCloud(entry.item)}
                          style={styles.actionCloudBtn}
                        >
                          {isBusy ? (
                            <ActivityIndicator color={colors.brand700} size="small" />
                          ) : (
                            <Text style={styles.actionCloudText}>加入云端</Text>
                          )}
                        </Pressable>
                      ) : (
                        <Pressable
                          disabled={Boolean(busyId)}
                          onPress={() => void handleMoveCloudToLocal(entry.doc)}
                          style={styles.actionLocalBtn}
                        >
                          {isBusy ? (
                            <ActivityIndicator color={colors.text} size="small" />
                          ) : (
                            <Text style={styles.actionLocalText}>移出云端</Text>
                          )}
                        </Pressable>
                      )}
                      <Pressable
                        disabled={Boolean(busyId)}
                        onPress={() => handleDeleteEntry(entry)}
                        style={styles.actionDeleteBtn}
                      >
                        <Text style={styles.actionDeleteText}>删除</Text>
                      </Pressable>
                    </View>
                  </View>
                );
              })}

              {activeAudios.length > visibleCount ? (
                <Pressable
                  onPress={() => setVisibleCount((c) => c + FOLDER_PAGE_SIZE)}
                  style={styles.loadMoreBtn}
                >
                  <Text style={styles.loadMoreText}>
                    展开更多音频（还有 {activeAudios.length - visibleCount} 条）
                  </Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}
        </View>
      ) : folderGroups.length === 0 ? (
        <View style={styles.emptyCard}>
          <AppIcon color={colors.brand500} name="shelf" size={28} />
          <Text style={styles.emptyTitle}>书架还是空的</Text>
          <Text style={styles.emptySub}>
            导入 PDF、EPUB 或音频文件夹，默认保存在手机本机（不占云端免费空间），需要跨设备同步时可一键加入云端。
          </Text>
        </View>
      ) : (
        /* 文件夹卡片总览 */
        <View style={styles.folderGrid}>
          {folderGroups.map((group) => {
            const storageBadge =
              group.cloudCount > 0 && group.localCount > 0
                ? "本机+云端"
                : group.cloudCount > 0
                  ? "云端同步"
                  : "仅本机";
            return (
              <Pressable
                key={group.key}
                onPress={() => {
                  setActiveFolderKey(group.key);
                  setSearchQuery("");
                  setVisibleCount(FOLDER_PAGE_SIZE);
                }}
                style={({ pressed }) => [styles.folderCard, pressed && styles.pressed]}
              >
                <View style={styles.folderCardTop}>
                  <View style={styles.folderIconBox}>
                    <AppIcon color={colors.brand600} name="shelf" size={20} />
                  </View>
                  <Text
                    style={[
                      styles.storageTag,
                      group.cloudCount > 0 ? styles.storageTagCloud : styles.storageTagLocal
                    ]}
                  >
                    {storageBadge}
                  </Text>
                </View>

                <Text numberOfLines={2} style={styles.folderCardTitle}>
                  {group.displayName}
                </Text>
                <Text style={styles.folderCardMeta}>
                  {[
                    group.docCount > 0 ? `${group.docCount} 文档` : "",
                    group.audioCount > 0 ? `${group.audioCount} 音频` : "",
                    formatFileSize(group.totalBytes)
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </Text>

                <View style={styles.folderCardFooter}>
                  <Text style={styles.folderOpenLink}>点开文件夹阅览</Text>
                  <Text style={styles.folderCountText}>共 {group.items.length} 项 ›</Text>
                </View>
              </Pressable>
            );
          })}
        </View>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    padding: spacing.md,
    paddingBottom: 96,
    gap: spacing.md
  },
  quotaCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    gap: 10
  },
  quotaHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8
  },
  quotaTitle: {
    fontSize: 13,
    fontWeight: "700",
    color: colors.text
  },
  quotaValue: {
    fontSize: 12,
    fontWeight: "700",
    color: colors.brand700
  },
  progressTrack: {
    height: 7,
    borderRadius: 999,
    backgroundColor: colors.surfaceMuted,
    overflow: "hidden"
  },
  progressFill: {
    height: "100%",
    borderRadius: 999
  },
  quotaSub: {
    fontSize: 11,
    color: colors.textSecondary,
    lineHeight: 16
  },
  importRow: {
    flexDirection: "row",
    gap: 10,
    marginTop: 4
  },
  importBtnPrimary: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    height: 40,
    borderRadius: radius.md,
    backgroundColor: colors.brand600
  },
  importBtnPrimaryText: {
    color: "#FFFFFF",
    fontSize: 13,
    fontWeight: "700"
  },
  importBtnSecondary: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    height: 40,
    borderRadius: radius.md,
    backgroundColor: colors.brand50,
    borderWidth: 1,
    borderColor: colors.brand100
  },
  importBtnSecondaryText: {
    color: colors.brand700,
    fontSize: 13,
    fontWeight: "700"
  },
  progressRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingTop: 4
  },
  progressLabel: {
    flex: 1,
    fontSize: 12,
    color: colors.brand700,
    fontWeight: "600"
  },
  errorText: {
    fontSize: 12,
    color: colors.danger,
    backgroundColor: "#FEF2F2",
    padding: 10,
    borderRadius: radius.md
  },
  centerBox: {
    paddingVertical: 48,
    alignItems: "center",
    gap: 10
  },
  hintText: {
    fontSize: 13,
    color: colors.textSecondary
  },
  emptyCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: colors.border,
    padding: 28,
    alignItems: "center",
    gap: 10
  },
  emptyTitle: {
    fontSize: 16,
    fontWeight: "700",
    color: colors.text
  },
  emptySub: {
    fontSize: 13,
    lineHeight: 20,
    textAlign: "center",
    color: colors.textSecondary
  },
  folderGrid: {
    gap: 12
  },
  folderCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    gap: 8
  },
  folderCardTop: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between"
  },
  folderIconBox: {
    width: 38,
    height: 38,
    borderRadius: 12,
    backgroundColor: colors.brand50,
    alignItems: "center",
    justifyContent: "center"
  },
  folderCardTitle: {
    fontSize: 16,
    fontWeight: "700",
    color: colors.text
  },
  folderCardMeta: {
    fontSize: 12,
    color: colors.textSecondary
  },
  folderCardFooter: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderTopWidth: 1,
    borderTopColor: colors.surfaceMuted,
    paddingTop: 10,
    marginTop: 2
  },
  folderOpenLink: {
    fontSize: 12,
    fontWeight: "700",
    color: colors.brand600
  },
  folderCountText: {
    fontSize: 12,
    color: colors.textTertiary
  },
  folderDetailWrap: {
    gap: 12
  },
  folderBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8
  },
  backFolderBtn: {
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: radius.sm,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border
  },
  backFolderText: {
    fontSize: 13,
    fontWeight: "700",
    color: colors.text
  },
  syncAllBtn: {
    paddingVertical: 7,
    paddingHorizontal: 12,
    borderRadius: radius.sm,
    backgroundColor: colors.brand600
  },
  syncAllBtnText: {
    color: "#FFFFFF",
    fontSize: 12,
    fontWeight: "700"
  },
  folderHeading: {
    gap: 2
  },
  folderTitle: {
    fontSize: 18,
    fontWeight: "800",
    color: colors.text
  },
  folderSub: {
    fontSize: 12,
    color: colors.textSecondary
  },
  searchBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 12,
    height: 40
  },
  searchInput: {
    flex: 1,
    fontSize: 13,
    color: colors.text
  },
  sectionBlock: {
    gap: 8
  },
  sectionHeading: {
    fontSize: 13,
    fontWeight: "700",
    color: colors.text,
    marginTop: 4
  },
  itemCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 12,
    gap: 10
  },
  itemMain: {
    gap: 4
  },
  badgeRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6
  },
  kindTag: {
    fontSize: 10,
    fontWeight: "700",
    color: colors.text,
    backgroundColor: colors.surfaceMuted,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999
  },
  indexTag: {
    fontSize: 11,
    fontWeight: "700",
    color: colors.brand700,
    backgroundColor: colors.brand50,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999
  },
  storageTag: {
    fontSize: 10,
    fontWeight: "700",
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
    overflow: "hidden"
  },
  storageTagCloud: {
    color: colors.brand700,
    backgroundColor: colors.brand50
  },
  storageTagLocal: {
    color: colors.textSecondary,
    backgroundColor: colors.surfaceMuted
  },
  itemTitle: {
    fontSize: 14,
    fontWeight: "700",
    color: colors.text
  },
  itemMeta: {
    fontSize: 11,
    color: colors.textSecondary
  },
  itemActions: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 8,
    borderTopWidth: 1,
    borderTopColor: colors.surfaceMuted,
    paddingTop: 8
  },
  actionCloudBtn: {
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: radius.sm,
    backgroundColor: colors.brand50
  },
  actionCloudText: {
    fontSize: 11,
    fontWeight: "700",
    color: colors.brand700
  },
  actionLocalBtn: {
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: radius.sm,
    backgroundColor: colors.surfaceMuted
  },
  actionLocalText: {
    fontSize: 11,
    fontWeight: "700",
    color: colors.text
  },
  actionDeleteBtn: {
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: radius.sm
  },
  actionDeleteText: {
    fontSize: 11,
    fontWeight: "600",
    color: colors.danger
  },
  loadMoreBtn: {
    paddingVertical: 12,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: "center"
  },
  loadMoreText: {
    fontSize: 12,
    fontWeight: "700",
    color: colors.brand600
  },
  pressed: {
    opacity: 0.85
  },
  disabled: {
    opacity: 0.5
  }
});
