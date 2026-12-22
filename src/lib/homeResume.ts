// Timestamp: 2026-12-21 14:55
import type { LecturaContinueItem } from "@/api/lectura";
import type { WatchHistoryItem } from "@/api/stats";
import type { ActivePodcastTrack, ActiveVideoTrack } from "@/context/BackgroundMediaContext";
import type { LearningLanguage } from "@/lib/preferences";
import { formatPosition, shouldResume, type WatchProgress } from "@/lib/watchProgress";

export type AndroidHomePrimaryAction =
  | {
      kind: "live-video";
      eyebrow: string;
      title: string;
      subtitle: string;
      ctaLabel: string;
      video: ActiveVideoTrack;
      videoId: string;
    }
  | {
      kind: "live-podcast";
      eyebrow: string;
      title: string;
      subtitle: string;
      ctaLabel: string;
      podcast: ActivePodcastTrack;
    }
  | {
      kind: "video";
      eyebrow: string;
      title: string;
      subtitle: string;
      ctaLabel: string;
      video: WatchHistoryItem;
      videoId: string;
      positionSec: number;
    }
  | {
      kind: "lectura";
      eyebrow: string;
      title: string;
      subtitle: string;
      ctaLabel: string;
      story: LecturaContinueItem;
    }
  | {
      kind: "quick5";
      eyebrow: string;
      title: string;
      subtitle: string;
      ctaLabel: string;
      count: number;
    }
  | {
      kind: "starter-story";
      eyebrow: string;
      title: string;
      subtitle: string;
      ctaLabel: string;
      slug: string;
      lang: LearningLanguage;
      paragraphIndex: number;
    }
  | {
      kind: "browse";
      eyebrow: string;
      title: string;
      subtitle: string;
      ctaLabel: string;
      href: "/lectura" | "/watch";
    };

function parseTimestampMs(iso: string | null | undefined): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * 纯函数：为安卓首页选择唯一一张「下一步继续学习」主卡。
 * 规则严格对齐 docs/linguamind-ui/03-flows.md（P2）：
 * 1. 若当前已有存活播放中的视频或播客，优先「回到正在播放」而不重开实例；
 * 2. 在当前账号 + 当前语种内，比较合法可续播的视频（>=8s 且 <92%）与未读完短文（0 <= p < total），
 *    按真实最近更新时间优先；
 * 3. 无合格续学记录时，若 quick5 > 0 则原位展示「复习 N 张」；
 * 4. 两者皆空时，为西语提供真实入门有声短文《龟兔赛跑》第 1 段，其他语种给可直达的阅读浏览入口。
 */
export function selectAndroidHomePrimaryAction(input: {
  activeLang: LearningLanguage;
  langLabel: string;
  langShortLabel: string;
  userId?: string | null;
  activeVideo?: ActiveVideoTrack | null;
  videoPlaying?: boolean;
  activePodcast?: ActivePodcastTrack | null;
  podcastPlaying?: boolean;
  videoHistory: WatchHistoryItem[];
  localProgress: Record<string, WatchProgress>;
  lecturaContinue: LecturaContinueItem | null;
  quick5Count: number;
}): AndroidHomePrimaryAction {
  const {
    activeLang,
    langLabel,
    langShortLabel,
    userId,
    activeVideo,
    videoPlaying,
    activePodcast,
    podcastPlaying,
    videoHistory,
    localProgress,
    lecturaContinue,
    quick5Count
  } = input;

  // 1. Live active media takes top priority so we return to the same instance
  if (activeVideo && videoPlaying) {
    return {
      kind: "live-video",
      eyebrow: "正在播放 · 视频",
      title: activeVideo.title,
      subtitle: activeVideo.channelTitle ? `${activeVideo.channelTitle} · 后台播放中` : "后台播放中",
      ctaLabel: "回到正在播放",
      video: activeVideo,
      videoId: activeVideo.videoId
    };
  }

  if (activePodcast && podcastPlaying) {
    return {
      kind: "live-podcast",
      eyebrow: "正在播放 · 播客",
      title: activePodcast.title,
      subtitle: `${activePodcast.showTitle} · 后台收听中`,
      ctaLabel: "回到正在播放",
      podcast: activePodcast
    };
  }

  // 2. Find newest valid resumable video in current language
  let videoCandidate: {
    item: WatchHistoryItem;
    positionSec: number;
    timeMs: number;
  } | null = null;

  for (const item of videoHistory) {
    if (!item.videoId) continue;
    if (item.language && item.language !== activeLang) continue;

    const serverPos = typeof item.position === "number" && Number.isFinite(item.position) ? item.position : 0;
    const serverDur = typeof item.duration === "number" && Number.isFinite(item.duration) ? item.duration : 0;
    const local = localProgress[item.videoId];
    // 严格校验归属：存在已登录 userId 时，仅接受显式归属该账号的本地进度（A1）
    const localAttributed = Boolean(
      local &&
        (!local.language || local.language === activeLang) &&
        (userId ? local.userId === userId : !local.userId)
    );

    const useLocalHigher = Boolean(localAttributed && local && local.position > serverPos);
    const bestProgress: WatchProgress | undefined =
      serverPos > 0
        ? {
            videoId: item.videoId,
            position: useLocalHigher && local ? local.position : serverPos,
            duration:
              serverDur > 0 ? serverDur : localAttributed && local ? local.duration : 0,
            language: activeLang,
            userId: userId ?? undefined,
            updatedAt: item.viewedAt
          }
        : localAttributed
          ? local
          : undefined;

    if (!shouldResume(bestProgress) || !bestProgress) continue;

    // 仅当本地进度确实比服务端更新（且真实落盘）时才参与时间比较，避免首次同步旧记录伪造新时间
    const serverMs = parseTimestampMs(item.viewedAt);
    const localMs = useLocalHigher && local ? parseTimestampMs(local.updatedAt) : 0;
    const timeMs = Math.max(serverMs, localMs);

    if (!videoCandidate || timeMs > videoCandidate.timeMs) {
      videoCandidate = {
        item,
        positionSec: bestProgress.position,
        timeMs
      };
    }
  }

  // 3. Validate lectura continueReading in current language
  let lecturaCandidate: {
    story: LecturaContinueItem;
    timeMs: number;
  } | null = null;

  if (
    lecturaContinue &&
    lecturaContinue.slug &&
    lecturaContinue.language === activeLang &&
    lecturaContinue.lastParagraphIndex >= 0 &&
    (lecturaContinue.totalParagraphs <= 0 ||
      lecturaContinue.lastParagraphIndex < lecturaContinue.totalParagraphs)
  ) {
    lecturaCandidate = {
      story: lecturaContinue,
      timeMs: parseTimestampMs(lecturaContinue.updatedAt)
    };
  }

  // Compare timestamps — newest valid learning action wins
  if (videoCandidate && (!lecturaCandidate || videoCandidate.timeMs >= lecturaCandidate.timeMs)) {
    const posStr = formatPosition(videoCandidate.positionSec);
    return {
      kind: "video",
      eyebrow: `接着看 · ${posStr}`,
      title: videoCandidate.item.title,
      subtitle: `${videoCandidate.item.channelTitle} · 上次看到 ${posStr}`,
      ctaLabel: "继续观看",
      video: videoCandidate.item,
      videoId: videoCandidate.item.videoId,
      positionSec: videoCandidate.positionSec
    };
  }

  if (lecturaCandidate) {
    const paraNum = lecturaCandidate.story.lastParagraphIndex + 1;
    return {
      kind: "lectura",
      eyebrow: `接着读 · 第 ${paraNum} 段`,
      title: lecturaCandidate.story.titleZh || lecturaCandidate.story.title,
      subtitle: `${lecturaCandidate.story.sourceLabel} · 共 ${lecturaCandidate.story.totalParagraphs || "?"} 段`,
      ctaLabel: "继续阅读",
      story: lecturaCandidate.story
    };
  }

  // 4. No resumable history -> Quick5 review if available
  const safeQuick5 = Math.max(0, Math.min(5, Math.floor(quick5Count)));
  if (safeQuick5 > 0) {
    return {
      kind: "quick5",
      eyebrow: `快速巩固 · ${langLabel}`,
      title: `先复习 ${safeQuick5} 张最近遇到或到期的词卡`,
      subtitle: "5 分钟短练，点词回看原句，不攒任务压力。",
      ctaLabel: `复习 ${safeQuick5} 张`,
      count: safeQuick5
    };
  }

  // 5. Starter experience for first-time user
  if (activeLang === "es") {
    return {
      kind: "starter-story",
      eyebrow: "今日起步 · 有声短文",
      title: "La tortuga y la liebre（龟兔赛跑）",
      subtitle: "A1 原声朗读 · 逐段中西对照，点任意词查变位",
      ctaLabel: "听第一段",
      slug: "la-tortuga-y-la-liebre",
      lang: "es",
      paragraphIndex: 0
    };
  }

  return {
    kind: "browse",
    eyebrow: `IMMERSION · ${langLabel}`,
    title: `选一篇${langShortLabel}短文，或看一条原声视频`,
    subtitle: "轻触任意单词查释义与原句，进度自动记住。",
    ctaLabel: "去选短文",
    href: "/lectura"
  };
}
