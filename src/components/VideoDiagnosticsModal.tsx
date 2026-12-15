// Timestamp: 2026-12-15 13:55
import { useEffect, useState } from "react";
import {
  Alert,
  Modal,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  View
} from "react-native";

import { formatClock } from "@/api/watch";
import { useBackgroundMedia } from "@/context/BackgroundMediaContext";
import type { VideoUaMode } from "@/lib/preferences";
import {
  clearVideoDiagnostics,
  formatEventLabel,
  formatVideoDiagnosticsReport,
  getVideoDiagnostics,
  loadVideoDiagnostics,
  shortenUserAgent,
  subscribeVideoDiagnostics,
  type VideoDiagnosticEntry
} from "@/lib/videoDiagnostics";
import { colors, radius, spacing } from "@/theme";

interface VideoDiagnosticsModalProps {
  visible: boolean;
  onClose: () => void;
}

const UA_OPTIONS: Array<{ value: VideoUaMode; title: string; desc: string }> = [
  {
    value: "system",
    title: "Android 系统默认 WebView（推荐）",
    desc: "使用手机系统自带的最新 Chrome WebView 身份，减少被 YouTube 判为老旧浏览器"
  },
  {
    value: "chrome77",
    title: "旧版 Chrome 77 模拟（兼容对照）",
    desc: "react-native-youtube-iframe 传统伪装身份，可与默认模式对比稳定性"
  }
];

export function VideoDiagnosticsModal({ visible, onClose }: VideoDiagnosticsModalProps) {
  const {
    activeVideo,
    videoPlaying,
    videoPlayerState,
    videoCurrentTime,
    videoDuration,
    videoRate,
    videoBufferedFraction,
    videoError,
    videoUaMode,
    videoActiveUaMode,
    videoLastUserAgent,
    switchVideoUaMode,
    reloadVideo
  } = useBackgroundMedia();

  const [entries, setEntries] = useState<VideoDiagnosticEntry[]>(() => getVideoDiagnostics());

  useEffect(() => {
    if (!visible) return;
    void loadVideoDiagnostics().then(setEntries);
    return subscribeVideoDiagnostics(setEntries);
  }, [visible]);

  const handleShareLogs = async () => {
    const report = formatVideoDiagnosticsReport(entries, videoUaMode, videoLastUserAgent);
    try {
      await Share.share({
        title: "LinguaMind 视频播放器诊断日志",
        message: report
      });
    } catch {
      Alert.alert("导出失败", "无法调用系统分享面板，请稍后重试。");
    }
  };

  const handleClearLogs = () => {
    Alert.alert("清空故障日志", "将清除本机保存的视频播放故障与恢复记录。", [
      { text: "取消", style: "cancel" },
      {
        text: "清空",
        style: "destructive",
        onPress: () => {
          void clearVideoDiagnostics();
        }
      }
    ]);
  };

  return (
    <Modal animationType="slide" onRequestClose={onClose} transparent visible={visible}>
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <View style={styles.header}>
            <View style={{ flex: 1 }}>
              <Text style={styles.eyebrow}>PLAYER DIAGNOSTICS</Text>
              <Text style={styles.title}>播放器兼容模式与故障日志</Text>
            </View>
            <Pressable hitSlop={10} onPress={onClose} style={styles.closeBtn}>
              <Text style={styles.closeText}>✕</Text>
            </Pressable>
          </View>

          <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.body}>
            {/* 1. 浏览器身份（UA）A/B 切换 */}
            <Text style={styles.sectionTitle}>WebView 浏览器身份（即时生效）</Text>
            <View style={styles.card}>
              {UA_OPTIONS.map((opt, idx) => {
                const selected = videoUaMode === opt.value;
                return (
                  <Pressable
                    key={opt.value}
                    onPress={() => switchVideoUaMode(opt.value)}
                    style={[
                      styles.uaRow,
                      idx > 0 && styles.uaRowBorder,
                      selected && styles.uaRowSelected
                    ]}
                  >
                    <View style={[styles.radio, selected && styles.radioSelected]}>
                      {selected ? <View style={styles.radioDot} /> : null}
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.uaTitle, selected && styles.uaTitleSelected]}>
                        {opt.title}
                      </Text>
                      <Text style={styles.uaDesc}>{opt.desc}</Text>
                    </View>
                  </Pressable>
                );
              })}

              <View style={styles.uaMetaBox}>
                <Text style={styles.uaMetaText}>
                  当前生效身份：{videoActiveUaMode === "system" ? "系统默认 WebView" : "Chrome 77 模拟"}
                  {videoActiveUaMode !== videoUaMode ? "（自动容灾临时切换）" : ""}
                </Text>
                <Text numberOfLines={2} style={styles.uaMetaSub}>
                  最近采样 UA：{shortenUserAgent(videoLastUserAgent)}
                </Text>
              </View>
            </View>

            {/* 2. 当前播放实例实时遥测 */}
            {activeVideo ? (
              <>
                <Text style={styles.sectionTitle}>当前播放状态</Text>
                <View style={styles.card}>
                  <Text numberOfLines={1} style={styles.telemetryTitle}>
                    {activeVideo.title} ({activeVideo.videoId})
                  </Text>
                  <Text style={styles.telemetryLine}>
                    状态：{videoPlayerState}（按钮：{videoPlaying ? "播放中" : "已暂停"}）· 倍速：{videoRate}x
                  </Text>
                  <Text style={styles.telemetryLine}>
                    进度：{formatClock(videoCurrentTime)} / {formatClock(videoDuration)} · 已缓冲：
                    {typeof videoBufferedFraction === "number"
                      ? `${Math.round(videoBufferedFraction * 100)}%`
                      : "采样中"}
                  </Text>
                  {videoError ? (
                    <Text style={styles.telemetryErr}>当前报错：{videoError}</Text>
                  ) : null}
                  <Pressable
                    onPress={() => {
                      reloadVideo({ autoPlay: true, reason: "diagnostics_manual_reload" });
                      onClose();
                    }}
                    style={styles.reloadBtn}
                  >
                    <Text style={styles.reloadBtnText}>
                      从当前进度（{formatClock(videoCurrentTime)}）重载播放器
                    </Text>
                  </Pressable>
                </View>
              </>
            ) : null}

            {/* 3. 故障与恢复日志列表 */}
            <View style={styles.logHeader}>
              <Text style={styles.sectionTitle}>故障与恢复日志（{entries.length}）</Text>
              <View style={styles.logActions}>
                <Pressable onPress={handleShareLogs} style={styles.actionPill}>
                  <Text style={styles.actionPillText}>导出/分享</Text>
                </Pressable>
                {entries.length > 0 ? (
                  <Pressable onPress={handleClearLogs} style={styles.actionPillMuted}>
                    <Text style={styles.actionPillMutedText}>清空</Text>
                  </Pressable>
                ) : null}
              </View>
            </View>

            {entries.length === 0 ? (
              <View style={styles.emptyBox}>
                <Text style={styles.emptyText}>
                  暂无播放故障记录。播放中如遇报错、卡死或自动恢复，都会自动记录进度、倍速、缓冲率、UA 与恢复结果。
                </Text>
              </View>
            ) : (
              <View style={styles.logList}>
                {entries.slice(0, 25).map((item) => {
                  const isSuccess = item.event === "recovery_succeeded";
                  const isError =
                    item.event === "player_error" ||
                    item.event === "webview_error" ||
                    item.event === "webview_http_error" ||
                    item.event === "render_process_gone" ||
                    item.event === "stall_buffering" ||
                    item.event === "recovery_exhausted";
                  const timeLabel = new Date(item.at).toLocaleTimeString("zh-CN", {
                    hour12: false
                  });
                  const bufPct =
                    typeof item.bufferedFraction === "number"
                      ? `${Math.round(item.bufferedFraction * 100)}%`
                      : "N/A";

                  return (
                    <View key={item.id} style={styles.logItem}>
                      <View style={styles.logTopRow}>
                        <View
                          style={[
                            styles.badge,
                            isError
                              ? styles.badgeErr
                              : isSuccess
                                ? styles.badgeOk
                                : styles.badgeInfo
                          ]}
                        >
                          <Text
                            style={[
                              styles.badgeText,
                              isError
                                ? styles.badgeTextErr
                                : isSuccess
                                  ? styles.badgeTextOk
                                  : styles.badgeTextInfo
                            ]}
                          >
                            {formatEventLabel(item.event)}
                            {item.errorCode ? ` · ${item.errorCode}` : ""}
                          </Text>
                        </View>
                        <Text style={styles.logTime}>{timeLabel}</Text>
                      </View>

                      <Text numberOfLines={1} style={styles.logMeta}>
                        {item.videoId} · 进度 {formatClock(item.positionSec)}/{formatClock(item.durationSec)} ·{" "}
                        {item.playbackRate}x · 状态 {item.playerState} · 缓冲 {bufPct}
                      </Text>
                      <Text numberOfLines={1} style={styles.logMetaSub}>
                        UA: {item.uaMode === "system" ? "系统默认" : "Chrome77"}
                        {item.actualUserAgent ? ` (${shortenUserAgent(item.actualUserAgent)})` : ""} ·{" "}
                        {item.appState}
                        {item.attempt ? ` · 第${item.attempt}次` : ""}
                      </Text>
                      {item.recoveryResult ? (
                        <Text style={styles.logResult}>结果：{item.recoveryResult}</Text>
                      ) : null}
                      {item.detail ? (
                        <Text numberOfLines={2} style={styles.logDetail}>
                          详情：{item.detail}
                        </Text>
                      ) : null}
                    </View>
                  );
                })}
              </View>
            )}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.45)",
    justifyContent: "flex-end"
  },
  sheet: {
    maxHeight: "86%",
    backgroundColor: colors.bgSubtle,
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    paddingBottom: spacing.lg
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.lg,
    paddingBottom: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
    backgroundColor: colors.bg,
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl
  },
  eyebrow: {
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 1.3,
    color: colors.brand600
  },
  title: {
    marginTop: 2,
    fontSize: 17,
    fontWeight: "800",
    color: colors.text
  },
  closeBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: colors.surfaceMuted,
    alignItems: "center",
    justifyContent: "center"
  },
  closeText: { fontSize: 14, fontWeight: "700", color: colors.textSecondary },
  body: {
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.md,
    paddingBottom: spacing.xxl,
    gap: spacing.sm
  },
  sectionTitle: {
    marginTop: spacing.xs,
    fontSize: 12,
    fontWeight: "700",
    color: colors.textSecondary
  },
  card: {
    backgroundColor: colors.bg,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    overflow: "hidden"
  },
  uaRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
    paddingHorizontal: spacing.md,
    paddingVertical: 12
  },
  uaRowBorder: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border
  },
  uaRowSelected: {
    backgroundColor: colors.brand50
  },
  radio: {
    marginTop: 2,
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 1.5,
    borderColor: colors.textTertiary,
    alignItems: "center",
    justifyContent: "center"
  },
  radioSelected: {
    borderColor: colors.brand600
  },
  radioDot: {
    width: 9,
    height: 9,
    borderRadius: 4.5,
    backgroundColor: colors.brand600
  },
  uaTitle: { fontSize: 13.5, fontWeight: "700", color: colors.text },
  uaTitleSelected: { color: colors.brand700 },
  uaDesc: { marginTop: 2, fontSize: 11.5, lineHeight: 17, color: colors.textSecondary },
  uaMetaBox: {
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
    backgroundColor: colors.surfaceMuted,
    gap: 2
  },
  uaMetaText: { fontSize: 11.5, fontWeight: "600", color: colors.textSecondary },
  uaMetaSub: { fontSize: 11, color: colors.textTertiary },
  telemetryTitle: {
    paddingHorizontal: spacing.md,
    paddingTop: 10,
    fontSize: 13,
    fontWeight: "700",
    color: colors.text
  },
  telemetryLine: {
    paddingHorizontal: spacing.md,
    marginTop: 4,
    fontSize: 12,
    color: colors.textSecondary
  },
  telemetryErr: {
    paddingHorizontal: spacing.md,
    marginTop: 4,
    fontSize: 12,
    fontWeight: "600",
    color: colors.danger
  },
  reloadBtn: {
    margin: spacing.md,
    height: 38,
    borderRadius: radius.md,
    backgroundColor: colors.brand500,
    alignItems: "center",
    justifyContent: "center"
  },
  reloadBtnText: { fontSize: 12.5, fontWeight: "700", color: "#FFFFFF" },
  logHeader: {
    marginTop: spacing.xs,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between"
  },
  logActions: { flexDirection: "row", gap: 8 },
  actionPill: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radius.pill,
    backgroundColor: colors.brand50
  },
  actionPillText: { fontSize: 11.5, fontWeight: "700", color: colors.brand700 },
  actionPillMuted: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceMuted
  },
  actionPillMutedText: { fontSize: 11.5, fontWeight: "600", color: colors.textSecondary },
  emptyBox: {
    backgroundColor: colors.bg,
    borderRadius: radius.lg,
    padding: spacing.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border
  },
  emptyText: { fontSize: 12, lineHeight: 19, color: colors.textTertiary },
  logList: { gap: 8 },
  logItem: {
    backgroundColor: colors.bg,
    borderRadius: radius.md,
    padding: spacing.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    gap: 3
  },
  logTopRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8
  },
  badge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: radius.pill
  },
  badgeErr: { backgroundColor: colors.dangerBg },
  badgeOk: { backgroundColor: colors.brand50 },
  badgeInfo: { backgroundColor: colors.surfaceMuted },
  badgeText: { fontSize: 11, fontWeight: "700" },
  badgeTextErr: { color: colors.danger },
  badgeTextOk: { color: colors.brand700 },
  badgeTextInfo: { color: colors.textSecondary },
  logTime: { fontSize: 11, color: colors.textTertiary, fontVariant: ["tabular-nums"] },
  logMeta: { fontSize: 11.5, fontWeight: "600", color: colors.text },
  logMetaSub: { fontSize: 11, color: colors.textSecondary },
  logResult: { fontSize: 11.5, fontWeight: "600", color: colors.brand700 },
  logDetail: { fontSize: 11, color: colors.textTertiary }
});
