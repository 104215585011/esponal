// Timestamp: 2026-11-30 21:29
import { useCallback, useEffect, useMemo, useState } from "react";
import * as DocumentPicker from "expo-document-picker";
import { File } from "expo-file-system";
import {
  ActivityIndicator,
  Alert,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View
} from "react-native";
import { useRouter } from "expo-router";

import { apiFetch } from "@/api/client";
import { isSupportedAudioAsset, uploadAudioFileToCos } from "@/api/importAudio";
import { AppIcon } from "@/components/AppIcon";
import { usePreferences } from "@/hooks/usePreferences";
import { getPreferences, LEARNING_LANGUAGE_OPTIONS } from "@/lib/preferences";
import { colors, radius, spacing } from "@/theme";

const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
const MAX_JSON_FALLBACK_BYTES = Math.floor(2.8 * 1024 * 1024);
const ALBUM_COLLAPSE_THRESHOLD = 6;
const ALBUM_PAGE_SIZE = 18;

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
  durationSec?: number | null;
  updatedAt?: string;
};

type ShelfScope = "all" | "current";

function formatFileSize(bytes?: number) {
  if (!bytes || bytes <= 0) return "";
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function formatClock(seconds?: number | null) {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return "";
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

function getLangLabel(code?: string) {
  const found = LEARNING_LANGUAGE_OPTIONS.find((item) => item.value === code);
  return found?.shortLabel ?? "西语";
}

function formatProgressLabel(doc: ImportedDoc) {
  const pos = doc.lastPosition || "";
  if (doc.kind === "audio") {
    const m = pos.match(/^audio:(\d+(?:\.\d+)?)$/);
    const heard = m ? formatClock(Number(m[1])) : "";
    const subTag = doc.unitCount > 0 ? `字幕 ${doc.unitCount} 句` : "待生成字幕";
    return heard ? `听到 ${heard} · ${subTag}` : `点开精听 · ${subTag}`;
  }
  if (!pos) return doc.unitCount > 0 ? "尚未开始" : "点开阅读";
  if (doc.kind === "epub") {
    const match = pos.match(/^epub:(\d+)/);
    if (match) {
      const chap = Number(match[1]) + 1;
      const pct = doc.unitCount > 0 ? Math.min(100, Math.round((chap / doc.unitCount) * 100)) : 0;
      return doc.unitCount > 0 ? `第 ${chap}/${doc.unitCount} 章 · ${pct}%` : `第 ${chap} 章`;
    }
  }
  if (doc.kind === "pdf") {
    const match = pos.match(/^pdf:(\d+)/);
    if (match) {
      const pg = Number(match[1]);
      const pct = doc.unitCount > 0 ? Math.min(100, Math.round((pg / doc.unitCount) * 100)) : 0;
      return doc.unitCount > 0 ? `第 ${pg}/${doc.unitCount} 页 · ${pct}%` : `第 ${pg} 页`;
    }
  }
  return pos;
}

/**
 * 导入书架与音频精听列表（EPUB / PDF / 本地教材音频）：
 * 与 Web 端实时同步，支持批量直传音频到 COS 并按教材/专辑分组展示。
 */
export function ImportShelfPanel() {
  const router = useRouter();
  const prefs = usePreferences();
  const [scope, setScope] = useState<ShelfScope>("all");
  const [docs, setDocs] = useState<ImportedDoc[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [audioUploadingLabel, setAudioUploadingLabel] = useState("");
  const [albumModalOpen, setAlbumModalOpen] = useState(false);
  const [albumDraft, setAlbumDraft] = useState("");
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [expandedAlbums, setExpandedAlbums] = useState<Record<string, boolean>>({});
  const [albumQueries, setAlbumQueries] = useState<Record<string, string>>({});
  const [albumVisibleCounts, setAlbumVisibleCounts] = useState<Record<string, number>>({});

  const isAlbumExpanded = useCallback(
    (folderName: string, count: number) => {
      if (folderName in expandedAlbums) return expandedAlbums[folderName];
      return count <= ALBUM_COLLAPSE_THRESHOLD;
    },
    [expandedAlbums]
  );

  const toggleAlbumExpanded = useCallback((folderName: string, count: number) => {
    setExpandedAlbums((prev) => {
      const current = folderName in prev ? prev[folderName] : count <= ALBUM_COLLAPSE_THRESHOLD;
      return { ...prev, [folderName]: !current };
    });
  }, []);

  const activeLangLabel = useMemo(
    () => getLangLabel(prefs.learningLang),
    [prefs.learningLang]
  );

  const audioAlbums = useMemo(() => {
    const audios = docs.filter((d) => d.kind === "audio" && d.status === "ready");
    const map = new Map<string, ImportedDoc[]>();
    for (const doc of audios) {
      const key = doc.folder?.trim() || "单条音频";
      const list = map.get(key) ?? [];
      list.push(doc);
      map.set(key, list);
    }
    return Array.from(map.entries()).map(([folderName, items]) => ({
      folderName,
      items: [...items].sort((a, b) => a.title.localeCompare(b.title, "zh-CN", { numeric: true }))
    }));
  }, [docs]);

  const bookDocs = useMemo(
    () => docs.filter((d) => d.kind !== "audio"),
    [docs]
  );

  const load = useCallback(async (isRefresh = false, targetScope: ShelfScope = scope) => {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    setError("");
    try {
      const qs = targetScope === "all" ? "?all=1" : "";
      const res = await apiFetch<{ documents: ImportedDoc[] }>(`/api/import/documents${qs}`);
      setDocs(res.documents ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "加载书架失败");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [scope]);

  useEffect(() => {
    void load(false, scope);
  }, [load, scope, prefs.learningLang]);

  const handleImportBook = useCallback(async () => {
    if (uploading) return;
    try {
      const picked = await DocumentPicker.getDocumentAsync({
        type: ["application/pdf", "application/epub+zip", "*/*"],
        copyToCacheDirectory: true
      });
      if (picked.canceled || !picked.assets?.[0]) return;

      const asset = picked.assets[0];
      const rawName = (asset.name || "").trim();
      const lowerName = rawName.toLowerCase();
      const rawMime = (asset.mimeType || "").toLowerCase();
      const isEpub = lowerName.endsWith(".epub") || rawMime.includes("epub");
      const isPdf = lowerName.endsWith(".pdf") || rawMime.includes("pdf");

      if (!isEpub && !isPdf) {
        Alert.alert("格式不支持", "目前书籍入口支持 .epub 或 .pdf；音频请点下方「导入音频精听」。");
        return;
      }

      if (typeof asset.size === "number" && asset.size > MAX_UPLOAD_BYTES) {
        Alert.alert(
          "文件过大",
          "手机端书籍支持 4MB 以内的 EPUB 或 PDF，更大的书籍可在网页端 www.pcmuz.cn/import 导入。"
        );
        return;
      }

      setUploading(true);
      const mimeType = isEpub ? "application/epub+zip" : "application/pdf";
      const safeAsciiName = isEpub ? "upload.epub" : "upload.pdf";
      const docTitle = rawName.replace(/\.[^.]+$/, "").trim() || "Imported document";
      const language = getPreferences().learningLang;

      const form = new FormData();
      form.append("file", {
        uri: asset.uri,
        name: safeAsciiName,
        type: mimeType
      } as unknown as Blob);
      form.append("title", docTitle);
      form.append("language", language);

      let res: { document?: ImportedDoc };
      try {
        res = await apiFetch<{ document?: ImportedDoc }>("/api/import/upload", {
          method: "POST",
          body: form
        });
      } catch (multipartError) {
        const tooBigForJson =
          typeof asset.size === "number" && asset.size > MAX_JSON_FALLBACK_BYTES;
        if (tooBigForJson) {
          throw multipartError;
        }
        const fileBase64 = await new File(asset.uri).base64();
        res = await apiFetch<{ document?: ImportedDoc }>("/api/import/upload", {
          method: "POST",
          body: JSON.stringify({
            fileBase64,
            filename: safeAsciiName,
            mimeType,
            title: docTitle,
            language
          })
        });
      }

      if (res.document) {
        setDocs((prev) => [res.document!, ...prev]);
      } else {
        await load(true, scope);
      }
    } catch (e) {
      Alert.alert("导入失败", e instanceof Error ? e.message : "请稍后再试");
    } finally {
      setUploading(false);
    }
  }, [uploading, load, scope]);

  const handlePickAndUploadAudio = useCallback(
    async (folderName: string) => {
      if (uploading) return;
      setAlbumModalOpen(false);
      try {
        const picked = await DocumentPicker.getDocumentAsync({
          type: ["audio/*", "*/*"],
          multiple: true,
          copyToCacheDirectory: true
        });
        if (picked.canceled || !picked.assets?.length) return;

        const audioAssets = picked.assets.filter((a) =>
          isSupportedAudioAsset(a.name || "", a.mimeType)
        );
        if (audioAssets.length === 0) {
          Alert.alert("格式不支持", "请选择 MP3 / M4A / WAV / OGG / AAC 音频文件。");
          return;
        }

        setUploading(true);
        const language = getPreferences().learningLang;
        const added: ImportedDoc[] = [];
        let failed = 0;

        for (let i = 0; i < audioAssets.length; i += 1) {
          const asset = audioAssets[i];
          setAudioUploadingLabel(`正在上传音频 ${i + 1}/${audioAssets.length}…`);
          try {
            const created = await uploadAudioFileToCos({
              uri: asset.uri,
              name: asset.name || `audio-${i + 1}.mp3`,
              mimeType: asset.mimeType,
              size: asset.size,
              folder: folderName.trim() || undefined,
              language
            });
            added.push(created as ImportedDoc);
          } catch {
            failed += 1;
          }
        }

        if (added.length > 0) {
          setDocs((prev) => [...added, ...prev]);
          setAlbumDraft("");
        }
        if (failed > 0) {
          Alert.alert(
            "部分上传失败",
            `成功导入 ${added.length} 条音频，${failed} 条失败，请检查网络后重试。`
          );
        }
      } catch (e) {
        Alert.alert("导入失败", e instanceof Error ? e.message : "请稍后再试");
      } finally {
        setUploading(false);
        setAudioUploadingLabel("");
      }
    },
    [uploading]
  );

  const confirmDelete = useCallback((doc: ImportedDoc) => {
    Alert.alert("移除内容", `确定从导入库移除《${doc.title}》吗？`, [
      { text: "取消", style: "cancel" },
      {
        text: "移除",
        style: "destructive",
        onPress: () => {
          void (async () => {
            setDeletingId(doc.id);
            try {
              await apiFetch<{ deleted: boolean }>(
                `/api/import/${encodeURIComponent(doc.id)}`,
                { method: "DELETE" }
              );
              setDocs((prev) => prev.filter((item) => item.id !== doc.id));
            } catch (e) {
              Alert.alert("删除失败", e instanceof Error ? e.message : "请稍后再试");
            } finally {
              setDeletingId(null);
            }
          })();
        }
      }
    ]);
  }, []);

  const handleOpenDoc = useCallback(
    (doc: ImportedDoc) => {
      if (doc.status !== "ready") {
        Alert.alert(
          "文件未就绪",
          doc.failReason || "该文件未上传完成或解析失败，请删除后重新导入。"
        );
        return;
      }
      if (doc.kind === "audio") {
        router.push({
          pathname: "/import/audio",
          params: {
            id: doc.id,
            title: doc.title,
            language: doc.language ?? prefs.learningLang
          }
        } as never);
        return;
      }
      router.push({
        pathname: "/import/[id]",
        params: {
          id: doc.id,
          title: doc.title,
          kind: doc.kind,
          language: doc.language ?? prefs.learningLang,
          lastPosition: doc.lastPosition ?? ""
        }
      } as never);
    },
    [router, prefs.learningLang]
  );

  return (
    <>
      <ScrollView
        contentContainerStyle={styles.scroll}
        refreshControl={
          <RefreshControl
            colors={[colors.brand500]}
            onRefresh={() => void load(true, scope)}
            refreshing={refreshing}
            tintColor={colors.brand500}
          />
        }
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.actionHeader}>
          <View style={styles.actionRow}>
            <Pressable
              disabled={uploading}
              onPress={() => setAlbumModalOpen(true)}
              style={({ pressed }) => [
                styles.importBtn,
                styles.importBtnHalf,
                uploading && styles.btnDisabled,
                pressed && styles.cardPressed
              ]}
            >
              {audioUploadingLabel ? (
                <ActivityIndicator color="#fff" size="small" />
              ) : (
                <AppIcon color="#fff" name="headphones" size={15} />
              )}
              <Text numberOfLines={1} style={styles.importBtnText}>
                {audioUploadingLabel || "+ 导入音频精听"}
              </Text>
            </Pressable>

            <Pressable
              disabled={uploading}
              onPress={() => void handleImportBook()}
              style={({ pressed }) => [
                styles.importBtnSecondary,
                styles.importBtnHalf,
                uploading && styles.btnDisabled,
                pressed && styles.cardPressed
              ]}
            >
              {uploading && !audioUploadingLabel ? (
                <ActivityIndicator color={colors.brand700} size="small" />
              ) : (
                <AppIcon color={colors.brand700} name="shelf" size={15} />
              )}
              <Text numberOfLines={1} style={styles.importBtnSecondaryText}>
                + 导入书籍
              </Text>
            </Pressable>
          </View>

          <View style={styles.scopeRow}>
            <Pressable
              onPress={() => setScope("all")}
              style={[styles.scopeChip, scope === "all" && styles.scopeChipActive]}
            >
              <Text style={[styles.scopeText, scope === "all" && styles.scopeTextActive]}>
                全部语种
              </Text>
            </Pressable>
            <Pressable
              onPress={() => setScope("current")}
              style={[styles.scopeChip, scope === "current" && styles.scopeChipActive]}
            >
              <Text style={[styles.scopeText, scope === "current" && styles.scopeTextActive]}>
                仅看{activeLangLabel}
              </Text>
            </Pressable>
          </View>
        </View>

        {loading ? (
          <View style={styles.center}>
            <ActivityIndicator color={colors.brand500} />
          </View>
        ) : error ? (
          <View style={styles.center}>
            <Text style={styles.errorText}>{error}</Text>
            <Pressable onPress={() => void load(false, scope)} style={styles.retryBtn}>
              <Text style={styles.retryText}>重试</Text>
            </Pressable>
          </View>
        ) : docs.length === 0 ? (
          <View style={styles.emptyCard}>
            <Text style={styles.emptyTitle}>
              {scope === "current" ? `暂无${activeLangLabel}导入内容` : "导入库还是空的"}
            </Text>
            <Text style={styles.emptyHint}>
              支持导入本地教材音频（MP3/M4A/WAV，支持多选直传与 AI 双语字幕精听），以及 EPUB/PDF 电子书，Web 与手机端自动同步。
            </Text>
          </View>
        ) : (
          <View style={styles.sections}>
            {/* 音频精听（按专辑折叠分组） */}
            {audioAlbums.length > 0 ? (
              <View style={styles.sectionBlock}>
                <Text style={styles.sectionTitle}>音频精听</Text>
                {audioAlbums.map((album) => {
                  const expanded = isAlbumExpanded(album.folderName, album.items.length);
                  const query = (albumQueries[album.folderName] ?? "").trim().toLowerCase();
                  const visibleCap = albumVisibleCounts[album.folderName] ?? ALBUM_PAGE_SIZE;
                  const totalSec = album.items.reduce(
                    (sum, item) => sum + (item.durationSec && item.durationSec > 0 ? item.durationSec : 0),
                    0
                  );
                  const subtitledCount = album.items.filter((item) => item.unitCount > 0).length;
                  const resumeDoc =
                    album.items
                      .filter((item) => /^audio:(\d+)/.test(item.lastPosition || "") && Number(item.lastPosition.slice(6)) > 0)
                      .sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""))[0] ??
                    album.items[0];
                  const hasResume = Boolean(
                    resumeDoc && /^audio:(\d+)/.test(resumeDoc.lastPosition || "") && Number(resumeDoc.lastPosition.slice(6)) > 0
                  );
                  const filtered = query
                    ? album.items.filter((item) => item.title.toLowerCase().includes(query))
                    : album.items;
                  const displayed = query ? filtered : filtered.slice(0, visibleCap);
                  const remaining = Math.max(0, filtered.length - displayed.length);
                  const totalMinLabel =
                    totalSec > 0
                      ? totalSec >= 3600
                        ? `约 ${Math.floor(totalSec / 3600)} 小时 ${Math.round((totalSec % 3600) / 60)} 分钟`
                        : `约 ${Math.max(1, Math.round(totalSec / 60))} 分钟`
                      : "";

                  return (
                    <View key={album.folderName} style={styles.albumCard}>
                      <Pressable
                        onPress={() => toggleAlbumExpanded(album.folderName, album.items.length)}
                        style={({ pressed }) => [styles.albumHeaderRow, pressed && styles.cardPressed]}
                      >
                        <View style={styles.albumHeaderLeft}>
                          <View style={styles.albumChevronBox}>
                            <Text style={styles.albumChevronText}>{expanded ? "▾" : "▸"}</Text>
                          </View>
                          <View style={styles.albumHeaderInfo}>
                            <View style={styles.albumTitleRow}>
                              <Text numberOfLines={1} style={styles.albumTitle}>
                                {album.folderName}
                              </Text>
                              <View style={styles.albumCountPill}>
                                <Text style={styles.albumCount}>{album.items.length} 曲</Text>
                              </View>
                            </View>
                            <Text style={styles.albumSubMeta}>
                              {[
                                totalMinLabel,
                                `字幕 ${subtitledCount}/${album.items.length}`,
                                expanded ? "点此收起" : "点此展开"
                              ]
                                .filter(Boolean)
                                .join(" · ")}
                            </Text>
                          </View>
                        </View>
                        {resumeDoc ? (
                          <Pressable
                            hitSlop={6}
                            onPress={(e) => {
                              e.stopPropagation();
                              handleOpenDoc(resumeDoc);
                            }}
                            style={styles.albumQuickPlayBtn}
                          >
                            <Text style={styles.albumQuickPlayText}>
                              {hasResume ? "继续听" : "第 1 曲"}
                            </Text>
                          </Pressable>
                        ) : null}
                      </Pressable>

                      {expanded ? (
                        <View style={styles.albumBody}>
                          {album.items.length > ALBUM_COLLAPSE_THRESHOLD ? (
                            <View style={styles.albumSearchRow}>
                              <TextInput
                                autoCapitalize="none"
                                autoCorrect={false}
                                onChangeText={(text) =>
                                  setAlbumQueries((prev) => ({ ...prev, [album.folderName]: text }))
                                }
                                placeholder="搜索曲目，如 Unidad 2、Actividad 5…"
                                placeholderTextColor={colors.textTertiary}
                                style={styles.albumSearchInput}
                                value={albumQueries[album.folderName] ?? ""}
                              />
                              {query ? (
                                <Pressable
                                  onPress={() =>
                                    setAlbumQueries((prev) => ({ ...prev, [album.folderName]: "" }))
                                  }
                                  style={styles.albumSearchClear}
                                >
                                  <Text style={styles.albumSearchClearText}>清空</Text>
                                </Pressable>
                              ) : null}
                            </View>
                          ) : null}

                          {displayed.length === 0 ? (
                            <Text style={styles.albumEmptyFilter}>没有匹配的曲目</Text>
                          ) : (
                            <View style={styles.list}>
                              {displayed.map((doc) => {
                                const isDeleting = deletingId === doc.id;
                                const durLabel = formatClock(doc.durationSec);
                                const sizeLabel = formatFileSize(doc.sizeBytes);
                                return (
                                  <Pressable
                                    key={doc.id}
                                    onPress={() => handleOpenDoc(doc)}
                                    style={({ pressed }) => [styles.trackCard, pressed && styles.cardPressed]}
                                  >
                                    <View style={styles.cardHead}>
                                      <View style={styles.badgesRow}>
                                        {durLabel ? <Text style={styles.sizeText}>{durLabel}</Text> : null}
                                        {sizeLabel ? <Text style={styles.sizeText}>{sizeLabel}</Text> : null}
                                        <View style={styles.langBadge}>
                                          <Text style={styles.langBadgeText}>{getLangLabel(doc.language)}</Text>
                                        </View>
                                      </View>
                                      <View style={styles.headRight}>
                                        <Text style={styles.statusText}>精听</Text>
                                        <Pressable
                                          disabled={isDeleting}
                                          hitSlop={10}
                                          onPress={(e) => {
                                            e.stopPropagation();
                                            confirmDelete(doc);
                                          }}
                                          style={styles.deleteBtn}
                                        >
                                          <Text style={styles.deleteText}>
                                            {isDeleting ? "删除中…" : "移除"}
                                          </Text>
                                        </Pressable>
                                      </View>
                                    </View>
                                    <Text numberOfLines={2} style={styles.trackTitle}>
                                      {doc.title}
                                    </Text>
                                    <View style={styles.cardFoot}>
                                      <Text style={styles.docMeta}>{formatProgressLabel(doc)}</Text>
                                      <AppIcon color={colors.textTertiary} name="chevron" size={14} />
                                    </View>
                                  </Pressable>
                                );
                              })}
                            </View>
                          )}

                          {remaining > 0 ? (
                            <View style={styles.albumMoreRow}>
                              <Pressable
                                onPress={() =>
                                  setAlbumVisibleCounts((prev) => ({
                                    ...prev,
                                    [album.folderName]: (prev[album.folderName] ?? ALBUM_PAGE_SIZE) + ALBUM_PAGE_SIZE
                                  }))
                                }
                                style={styles.albumMoreBtn}
                              >
                                <Text style={styles.albumMoreText}>
                                  再显示 {Math.min(ALBUM_PAGE_SIZE, remaining)} 曲（剩 {remaining}）
                                </Text>
                              </Pressable>
                              <Pressable
                                onPress={() =>
                                  setAlbumVisibleCounts((prev) => ({
                                    ...prev,
                                    [album.folderName]: filtered.length
                                  }))
                                }
                                style={styles.albumMoreAllBtn}
                              >
                                <Text style={styles.albumMoreAllText}>展开全部</Text>
                              </Pressable>
                            </View>
                          ) : null}
                        </View>
                      ) : null}
                    </View>
                  );
                })}
              </View>
            ) : null}

            {/* 书籍（EPUB / PDF） */}
            {bookDocs.length > 0 ? (
              <View style={styles.sectionBlock}>
                {audioAlbums.length > 0 ? <Text style={styles.sectionTitle}>电子书与 PDF</Text> : null}
                <View style={styles.list}>
                  {bookDocs.map((doc) => {
                    const isEpub = doc.kind === "epub";
                    const isDeleting = deletingId === doc.id;
                    const sizeLabel = formatFileSize(doc.sizeBytes);
                    const ready = doc.status === "ready";
                    return (
                      <Pressable
                        key={doc.id}
                        onPress={() => handleOpenDoc(doc)}
                        style={({ pressed }) => [styles.card, pressed && styles.cardPressed]}
                      >
                        <View style={styles.cardHead}>
                          <View style={styles.badgesRow}>
                            <View style={[styles.kindBadge, !isEpub && styles.kindBadgePdf]}>
                              <Text style={[styles.kindText, !isEpub && styles.kindTextPdf]}>
                                {doc.kind.toUpperCase()}
                              </Text>
                            </View>
                            <View style={styles.langBadge}>
                              <Text style={styles.langBadgeText}>{getLangLabel(doc.language)}</Text>
                            </View>
                            {sizeLabel ? <Text style={styles.sizeText}>{sizeLabel}</Text> : null}
                          </View>

                          <View style={styles.headRight}>
                            <Text style={[styles.statusText, !ready && styles.statusFail]}>
                              {ready ? "精读" : doc.status === "uploading" ? "未传完" : "失败"}
                            </Text>
                            <Pressable
                              disabled={isDeleting}
                              hitSlop={10}
                              onPress={(e) => {
                                e.stopPropagation();
                                confirmDelete(doc);
                              }}
                              style={styles.deleteBtn}
                            >
                              <Text style={styles.deleteText}>{isDeleting ? "删除中…" : "移除"}</Text>
                            </Pressable>
                          </View>
                        </View>

                        <Text numberOfLines={2} style={styles.docTitle}>
                          {doc.title}
                        </Text>

                        <View style={styles.cardFoot}>
                          <Text style={styles.docMeta}>{formatProgressLabel(doc)}</Text>
                          <AppIcon color={colors.textTertiary} name="chevron" size={14} />
                        </View>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            ) : null}
          </View>
        )}
      </ScrollView>

      {/* Album Name Prompt before picking audio files */}
      <Modal
        animationType="fade"
        onRequestClose={() => setAlbumModalOpen(false)}
        transparent
        visible={albumModalOpen}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>导入音频精听</Text>
            <Text style={styles.modalHint}>
              可填写教材 / 专辑名称进行分组（支持一次多选多个 MP3/M4A/WAV 文件直传）。
            </Text>
            <TextInput
              maxLength={80}
              onChangeText={setAlbumDraft}
              placeholder="专辑 / 教材名（选填，如 Aula Internacional 1）"
              placeholderTextColor={colors.textTertiary}
              style={styles.modalInput}
              value={albumDraft}
            />
            <View style={styles.modalBtns}>
              <Pressable onPress={() => setAlbumModalOpen(false)} style={styles.modalCancel}>
                <Text style={styles.modalCancelText}>取消</Text>
              </Pressable>
              <Pressable
                onPress={() => void handlePickAndUploadAudio(albumDraft)}
                style={styles.modalConfirm}
              >
                <Text style={styles.modalConfirmText}>选择音频文件</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  scroll: {
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.md,
    paddingBottom: spacing.xxl,
    gap: spacing.md
  },
  actionHeader: { gap: spacing.sm },
  actionRow: { flexDirection: "row", gap: 10 },
  importBtnHalf: { flex: 1 },
  importBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    height: 44,
    paddingHorizontal: 10,
    borderRadius: radius.md,
    backgroundColor: colors.brand600
  },
  importBtnText: { fontSize: 13, fontWeight: "700", color: "#fff" },
  importBtnSecondary: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    height: 44,
    paddingHorizontal: 10,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.brand500,
    backgroundColor: colors.brand50
  },
  importBtnSecondaryText: { fontSize: 13, fontWeight: "700", color: colors.brand700 },
  scopeRow: { flexDirection: "row", gap: 8 },
  scopeChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.bg
  },
  scopeChipActive: {
    borderColor: colors.brand500,
    backgroundColor: colors.brand50
  },
  scopeText: { fontSize: 12, fontWeight: "600", color: colors.textSecondary },
  scopeTextActive: { color: colors.brand700 },
  btnDisabled: { opacity: 0.6 },
  center: { paddingVertical: 60, alignItems: "center", gap: spacing.md },
  errorText: { fontSize: 13, color: colors.danger, textAlign: "center" },
  retryBtn: {
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.sm,
    borderRadius: radius.pill,
    backgroundColor: colors.brand500
  },
  retryText: { fontSize: 13, fontWeight: "700", color: "#fff" },
  emptyCard: {
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.bg,
    padding: spacing.xl,
    gap: 6
  },
  emptyTitle: { fontSize: 15, fontWeight: "700", color: colors.text },
  emptyHint: { fontSize: 13, lineHeight: 20, color: colors.textSecondary },
  sections: { gap: spacing.lg },
  sectionBlock: { gap: spacing.sm },
  sectionTitle: { fontSize: 14, fontWeight: "700", color: colors.textSecondary, paddingLeft: 2 },
  albumCard: {
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.bg,
    overflow: "hidden"
  },
  albumHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: spacing.md,
    paddingVertical: 12,
    gap: 10
  },
  albumHeaderLeft: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 10
  },
  albumChevronBox: {
    width: 28,
    height: 28,
    borderRadius: 10,
    backgroundColor: colors.brand50,
    alignItems: "center",
    justifyContent: "center"
  },
  albumChevronText: { fontSize: 13, fontWeight: "700", color: colors.brand700 },
  albumHeaderInfo: { flex: 1, gap: 2 },
  albumTitleRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  albumTitle: { fontSize: 14.5, fontWeight: "700", color: colors.text, flexShrink: 1 },
  albumCountPill: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceMuted
  },
  albumCount: { fontSize: 11, fontWeight: "600", color: colors.textSecondary },
  albumSubMeta: { fontSize: 11.5, color: colors.textTertiary },
  albumQuickPlayBtn: {
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: radius.pill,
    backgroundColor: colors.brand600
  },
  albumQuickPlayText: { fontSize: 11.5, fontWeight: "700", color: "#fff" },
  albumBody: {
    borderTopWidth: 1,
    borderTopColor: colors.border,
    backgroundColor: colors.bgSubtle,
    padding: spacing.sm,
    gap: spacing.sm
  },
  albumSearchRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  albumSearchInput: {
    flex: 1,
    height: 36,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.bg,
    paddingHorizontal: 12,
    fontSize: 12.5,
    color: colors.text
  },
  albumSearchClear: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceMuted
  },
  albumSearchClearText: { fontSize: 11.5, fontWeight: "600", color: colors.textSecondary },
  albumEmptyFilter: {
    textAlign: "center",
    paddingVertical: 14,
    fontSize: 12.5,
    color: colors.textTertiary
  },
  trackCard: {
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.bg,
    paddingHorizontal: spacing.md,
    paddingVertical: 11,
    gap: 6
  },
  trackTitle: { fontSize: 14, fontWeight: "700", color: colors.text, lineHeight: 20 },
  albumMoreRow: {
    flexDirection: "row",
    justifyContent: "center",
    gap: 8,
    paddingTop: 4
  },
  albumMoreBtn: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.bg
  },
  albumMoreText: { fontSize: 12, fontWeight: "600", color: colors.text },
  albumMoreAllBtn: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceMuted
  },
  albumMoreAllText: { fontSize: 12, fontWeight: "600", color: colors.textSecondary },
  list: { gap: spacing.sm },
  card: {
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.bg,
    padding: spacing.lg,
    gap: 8
  },
  cardPressed: { opacity: 0.78 },
  cardHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  badgesRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  headRight: { flexDirection: "row", alignItems: "center", gap: 10 },
  kindBadge: {
    backgroundColor: colors.brand50,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radius.pill
  },
  kindBadgePdf: { backgroundColor: colors.amber50 },
  kindText: { fontSize: 10.5, fontWeight: "700", color: colors.brand700 },
  kindTextPdf: { color: colors.amber700 },
  langBadge: {
    backgroundColor: colors.surfaceMuted,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radius.pill
  },
  langBadgeText: { fontSize: 10.5, fontWeight: "600", color: colors.textSecondary },
  sizeText: { fontSize: 11, color: colors.textTertiary },
  statusText: { fontSize: 12, fontWeight: "600", color: colors.brand600 },
  statusFail: { color: colors.danger },
  deleteBtn: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: radius.pill,
    backgroundColor: colors.dangerBg
  },
  deleteText: { fontSize: 11, fontWeight: "600", color: colors.danger },
  docTitle: { fontSize: 15.5, fontWeight: "700", color: colors.text, lineHeight: 22 },
  cardFoot: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between"
  },
  docMeta: { fontSize: 12, color: colors.textSecondary },
  modalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.45)",
    justifyContent: "center",
    paddingHorizontal: spacing.xl
  },
  modalCard: {
    borderRadius: radius.lg,
    backgroundColor: colors.bg,
    padding: spacing.xl,
    gap: 12
  },
  modalTitle: { fontSize: 16, fontWeight: "700", color: colors.text },
  modalHint: { fontSize: 12.5, lineHeight: 19, color: colors.textSecondary },
  modalInput: {
    height: 44,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 12,
    fontSize: 14,
    color: colors.text,
    backgroundColor: colors.bgSubtle
  },
  modalBtns: { flexDirection: "row", justifyContent: "flex-end", gap: 10, marginTop: 4 },
  modalCancel: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceMuted
  },
  modalCancelText: { fontSize: 13, fontWeight: "600", color: colors.textSecondary },
  modalConfirm: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: radius.pill,
    backgroundColor: colors.brand600
  },
  modalConfirmText: { fontSize: 13, fontWeight: "700", color: "#fff" }
});
