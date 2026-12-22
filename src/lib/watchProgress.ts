// Timestamp: 2026-12-22 09:10
import AsyncStorage from "@react-native-async-storage/async-storage";
import type { LearningLanguage } from "@/lib/preferences";

/**
 * 视频观看进度（本地 · 严格按账号隔离）。
 *
 * A1 修正：
 * 1. 存储键改为 `esponal.watch-progress.v2:${userId}`，不读旧版无主缓存，切账号即切换独立命名空间；
 * 2. 采纳服务端历史进度时保留服务端真实 `viewedAt` 时间戳（严禁用 `new Date().toISOString()` 制造假学习时间）；
 * 3. 两处不续播阈值：小于 8 秒、或进度 >= 92%。
 */

const KEY_PREFIX = "esponal.watch-progress.v2:";

export type WatchProgress = {
  videoId: string;
  /** 秒 */
  position: number;
  /** 视频总长（秒），0 表示还没探测到 */
  duration: number;
  /** 材料自身语种，便于从历史打开时保持原语种隔离 */
  language?: LearningLanguage;
  /** 归属账号 ID，严禁跨账号读写 */
  userId?: string;
  /** 真实观看或服务端历史时间（ISO），空串表示无可靠时间 */
  updatedAt: string;
};

/** 小于这个位置不续播 */
const MIN_RESUME_SEC = 8;
/** 超过这个比例认为看完了 */
const DONE_RATIO = 0.92;

let activeUserId: string | null = null;
let loadedUserId: string | null = null;
let cache: Record<string, WatchProgress> = {};
let inflight: Promise<Record<string, WatchProgress>> | null = null;

function storageKeyFor(userId: string): string {
  return `${KEY_PREFIX}${userId}`;
}

function resolveUserId(explicit?: string | null): string | null {
  const uid = (explicit ?? activeUserId ?? "").trim();
  return uid || null;
}

/** 账号切换时立即清空内存缓存并切换命名空间，防跨账号串进度 */
export function setWatchProgressUser(userId: string | null): void {
  const next = (userId ?? "").trim() || null;
  if (next === activeUserId) return;
  activeUserId = next;
  loadedUserId = null;
  cache = {};
  inflight = null;
}

export async function loadWatchProgress(userId?: string | null): Promise<Record<string, WatchProgress>> {
  const uid = resolveUserId(userId);
  if (!uid) {
    cache = {};
    loadedUserId = null;
    return {};
  }
  if (uid !== activeUserId) {
    setWatchProgressUser(uid);
  }
  if (loadedUserId === uid) return cache;
  if (inflight) return inflight;

  const targetUid = uid;
  inflight = AsyncStorage.getItem(storageKeyFor(targetUid))
    .then((raw) => {
      if (activeUserId !== targetUid) return {};
      const parsed = raw ? (JSON.parse(raw) as Record<string, WatchProgress>) : {};
      const sanitized: Record<string, WatchProgress> = {};
      for (const [vid, item] of Object.entries(parsed)) {
        if (!item || typeof item !== "object") continue;
        // 严格过滤归属：旧数据或异账号数据不进入当前用户缓存
        if (item.userId && item.userId !== targetUid) continue;
        sanitized[vid] = { ...item, userId: targetUid };
      }
      cache = sanitized;
      loadedUserId = targetUid;
      return cache;
    })
    .catch(() => {
      if (activeUserId === targetUid) {
        cache = {};
        loadedUserId = targetUid;
      }
      return {};
    })
    .finally(() => {
      inflight = null;
    });

  return inflight;
}

export function getWatchProgress(videoId: string, userId?: string | null): WatchProgress | undefined {
  const uid = resolveUserId(userId);
  if (!uid || loadedUserId !== uid) return undefined;
  const item = cache[videoId];
  if (!item || item.userId !== uid) return undefined;
  return item;
}

/** 首页「接着看」要一次拿到当前账号的所有进度（只读快照，不改缓存） */
export function getAllWatchProgress(userId?: string | null): Record<string, WatchProgress> {
  const uid = resolveUserId(userId);
  if (!uid || loadedUserId !== uid) return {};
  return { ...cache };
}

export function shouldResume(progress: WatchProgress | undefined): boolean {
  if (!progress) return false;
  if (progress.position < MIN_RESUME_SEC) return false;
  if (progress.duration > 0 && progress.position >= progress.duration * DONE_RATIO) return false;
  return true;
}

function persist(uid: string, snapshot: Record<string, WatchProgress>): Promise<void> {
  return AsyncStorage.setItem(storageKeyFor(uid), JSON.stringify(snapshot)).catch(() => undefined);
}

/**
 * 采纳服务端那份进度。
 *
 * A1 修正：
 * - 严格按账号隔离，未传有效 userId 时不写入缓存；
 * - 保留 `serverUpdatedAtIso`（如服务端 viewedAt），严禁用当前时间 `new Date()` 伪造「刚看过」导致旧视频挤掉最新阅读。
 */
export function adoptServerProgress(
  videoId: string,
  position: number,
  duration: number,
  language?: LearningLanguage,
  userId?: string | null,
  serverUpdatedAtIso?: string | null
): boolean {
  const uid = resolveUserId(userId);
  if (!uid || !videoId || !Number.isFinite(position) || position <= 0) return false;
  if (activeUserId !== uid) return false;

  const local = loadedUserId === uid ? cache[videoId] : undefined;
  const sameOwner = Boolean(local && local.userId === uid);
  if (sameOwner && local && local.position >= position) return false;

  const nextSnapshot: Record<string, WatchProgress> = {
    ...(loadedUserId === uid ? cache : {}),
    [videoId]: {
      videoId,
      position: Math.floor(position),
      duration: Number.isFinite(duration) && duration > 0 ? Math.floor(duration) : 0,
      language: language ?? (sameOwner ? local?.language : undefined),
      userId: uid,
      updatedAt:
        typeof serverUpdatedAtIso === "string" && serverUpdatedAtIso.trim()
          ? serverUpdatedAtIso.trim()
          : sameOwner && local?.updatedAt
            ? local.updatedAt
            : ""
    }
  };
  cache = nextSnapshot;
  loadedUserId = uid;

  void persist(uid, nextSnapshot);
  return true;
}

export async function saveWatchProgress(
  videoId: string,
  position: number,
  duration: number,
  language?: LearningLanguage,
  userId?: string | null
): Promise<void> {
  const uid = resolveUserId(userId);
  if (!uid || !videoId) return;
  if (!Number.isFinite(position) || position < 0) return;
  if (activeUserId !== uid) return;

  const prev = loadedUserId === uid ? cache[videoId] : undefined;
  const nextSnapshot: Record<string, WatchProgress> = {
    ...(loadedUserId === uid ? cache : {}),
    [videoId]: {
      videoId,
      position: Math.floor(position),
      duration: Number.isFinite(duration) && duration > 0 ? Math.floor(duration) : 0,
      language: language ?? (prev?.userId === uid ? prev.language : undefined),
      userId: uid,
      updatedAt: new Date().toISOString()
    }
  };
  cache = nextSnapshot;
  loadedUserId = uid;

  try {
    await AsyncStorage.setItem(storageKeyFor(uid), JSON.stringify(nextSnapshot));
  } catch {
    // 存不下不影响播放
  }
}

export async function clearWatchProgress(videoId: string, userId?: string | null): Promise<void> {
  const uid = resolveUserId(userId);
  if (!uid || activeUserId !== uid) return;
  const { [videoId]: _removed, ...rest } = cache;
  cache = rest;
  try {
    await AsyncStorage.setItem(storageKeyFor(uid), JSON.stringify(cache));
  } catch {
    // ignore
  }
}

export async function clearAllWatchProgress(userId?: string | null): Promise<void> {
  const uid = resolveUserId(userId);
  cache = {};
  loadedUserId = null;
  if (!uid) return;
  try {
    await AsyncStorage.removeItem(storageKeyFor(uid));
  } catch {
    // ignore
  }
}

/** 首页「接着看」用：把秒数写成 1:23 这种 */
export function formatPosition(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${m}:${String(s).padStart(2, "0")}`;
}
