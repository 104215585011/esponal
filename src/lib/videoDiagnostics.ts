// Timestamp: 2026-12-15 13:45
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Platform } from "react-native";

import type { VideoUaMode } from "@/lib/preferences";

const STORAGE_KEY = "esponal.videoDiagnostics.v1";
const MAX_ENTRIES = 60;

export type VideoDiagnosticEventType =
  | "player_error"
  | "webview_error"
  | "webview_http_error"
  | "render_process_gone"
  | "stall_buffering"
  | "recovery_attempt"
  | "recovery_succeeded"
  | "recovery_exhausted"
  | "manual_reload"
  | "ua_mode_switched";

export interface VideoDiagnosticEntry {
  id: string;
  at: string;
  event: VideoDiagnosticEventType;
  videoId: string;
  title?: string;
  errorCode?: string | null;
  detail?: string | null;
  positionSec: number;
  durationSec: number;
  playbackRate: number;
  playerState: string;
  bufferedFraction: number | null;
  uaMode: VideoUaMode;
  actualUserAgent?: string | null;
  appState: string;
  fullscreen: boolean;
  bgEnabled: boolean;
  attempt?: number;
  recoveryResult?: string | null;
}

let entriesCache: VideoDiagnosticEntry[] = [];
let loaded = false;
const listeners = new Set<(entries: VideoDiagnosticEntry[]) => void>();

function notify() {
  const snapshot = [...entriesCache];
  listeners.forEach((fn) => fn(snapshot));
}

export async function loadVideoDiagnostics(): Promise<VideoDiagnosticEntry[]> {
  if (loaded) return [...entriesCache];
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        entriesCache = parsed.slice(0, MAX_ENTRIES) as VideoDiagnosticEntry[];
      }
    }
  } catch {
    entriesCache = [];
  }
  loaded = true;
  notify();
  return [...entriesCache];
}

export function getVideoDiagnostics(): VideoDiagnosticEntry[] {
  return [...entriesCache];
}

export function subscribeVideoDiagnostics(listener: (entries: VideoDiagnosticEntry[]) => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export async function logVideoDiagnostic(
  input: Omit<VideoDiagnosticEntry, "id" | "at">
): Promise<VideoDiagnosticEntry> {
  if (!loaded) {
    await loadVideoDiagnostics();
  }
  const entry: VideoDiagnosticEntry = {
    ...input,
    id: `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    at: new Date().toISOString()
  };
  entriesCache = [entry, ...entriesCache].slice(0, MAX_ENTRIES);
  notify();
  try {
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(entriesCache));
  } catch {
    // 忽略本地写入异常，避免影响播放主流程
  }
  return entry;
}

export async function clearVideoDiagnostics(): Promise<void> {
  entriesCache = [];
  loaded = true;
  notify();
  try {
    await AsyncStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}

export function shortenUserAgent(ua?: string | null): string {
  if (!ua) return "未采样";
  const chrome = /Chrome\/[\d.]+/i.exec(ua)?.[0];
  const android = /Android\s[\d.]+/i.exec(ua)?.[0];
  const mac = /Mac OS X [\d_]+/i.exec(ua)?.[0];
  const wv = /; wv\)/i.test(ua) ? "WebView" : "";
  const parts = [android || mac, chrome, wv].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : ua.slice(0, 64);
}

export function describeVideoError(code?: string | null): {
  title: string;
  recoverable: boolean;
} {
  const normalized = (code ?? "").trim();
  if (!normalized) {
    return { title: "视频播放意外中断", recoverable: true };
  }
  switch (normalized) {
    case "HTML5_error":
    case "error_5":
      return { title: "HTML5 播放器解码/网络错误", recoverable: true };
    case "video_not_found":
    case "error_100":
      return { title: "视频不存在或已被设为私密", recoverable: false };
    case "embed_not_allowed":
    case "error_101":
    case "error_150":
      return { title: "视频作者禁止外部嵌入播放", recoverable: false };
    case "invalid_parameter":
    case "error_2":
      return { title: "视频参数无效", recoverable: false };
    case "error_153":
      return { title: "YouTube 嵌入配置/身份校验异常 (153)", recoverable: true };
    case "render_process_gone":
      return { title: "WebView 渲染进程被系统回收", recoverable: true };
    case "stall_buffering":
      return { title: "视频长时间缓冲卡死", recoverable: true };
    case "webview_error":
    case "webview_http_error":
      return { title: "页面加载异常", recoverable: true };
    default:
      return { title: `播放器异常 (${normalized})`, recoverable: true };
  }
}

export function formatEventLabel(event: VideoDiagnosticEventType): string {
  switch (event) {
    case "player_error":
      return "播放器报错";
    case "webview_error":
      return "WebView错误";
    case "webview_http_error":
      return "HTTP异常";
    case "render_process_gone":
      return "渲染进程中断";
    case "stall_buffering":
      return "缓冲超时卡死";
    case "recovery_attempt":
      return "自动断点恢复";
    case "recovery_succeeded":
      return "恢复成功";
    case "recovery_exhausted":
      return "自动恢复耗尽";
    case "manual_reload":
      return "手动重载";
    case "ua_mode_switched":
      return "切换浏览器身份";
    default:
      return event;
  }
}

function fmtTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function formatVideoDiagnosticsReport(
  entries: VideoDiagnosticEntry[],
  currentUaMode: VideoUaMode,
  lastKnownUa?: string | null
): string {
  const header = [
    `=== LinguaMind 视频播放器诊断日志 ===`,
    `平台: ${Platform.OS} ${String(Platform.Version)}`,
    `当前 UA 模式: ${currentUaMode === "system" ? "Android 系统默认 WebView" : "旧版 Chrome 77 模拟"}`,
    `最近采样 UA: ${lastKnownUa || "暂无"}`,
    `记录条数: ${entries.length}`,
    ""
  ];

  const rows = entries.slice(0, 30).map((item, idx) => {
    const timeStr = new Date(item.at).toLocaleString("zh-CN", { hour12: false });
    const bufStr =
      typeof item.bufferedFraction === "number"
        ? `${Math.round(item.bufferedFraction * 100)}%`
        : "N/A";
    return [
      `#${idx + 1} [${timeStr}] ${formatEventLabel(item.event)}${item.errorCode ? ` (${item.errorCode})` : ""}`,
      `  视频: ${item.videoId}${item.title ? ` | ${item.title}` : ""}`,
      `  进度: ${fmtTime(item.positionSec)} / ${fmtTime(item.durationSec)} | 倍速: ${item.playbackRate}x | 状态: ${item.playerState} | 缓冲: ${bufStr}`,
      `  身份: ${item.uaMode}${item.actualUserAgent ? ` (${shortenUserAgent(item.actualUserAgent)})` : ""} | 前后台: ${item.appState} | 全屏: ${item.fullscreen ? "是" : "否"}`,
      ...(item.attempt ? [`  重试次序: 第 ${item.attempt} 次`] : []),
      ...(item.recoveryResult ? [`  恢复结果: ${item.recoveryResult}`] : []),
      ...(item.detail ? [`  详情: ${item.detail}`] : [])
    ].join("\n");
  });

  return [...header, ...(rows.length > 0 ? rows : ["暂无故障记录。"])].join("\n");
}
