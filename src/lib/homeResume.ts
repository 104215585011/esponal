// Timestamp: 2026-12-21 14:56
import type { ContinueCourseEncounter, ContinueVideoEncounter } from "@/lib/continueLearning";
import type { LearningLanguage } from "@/lib/languages";
import type { LecturaContinueItem } from "@/lib/lectura/catalog";

export type WebVideoHistoryCandidate = {
  videoId: string;
  language?: string | null;
  title: string;
  channelTitle: string;
  thumbnail: string | null;
  viewedAt: string;
  position?: number | null;
  duration?: number | null;
};

export type WebHomePrimaryAction =
  | {
      kind: "video";
      eyebrow: string;
      title: string;
      subtitle: string;
      ctaLabel: string;
      href: string;
      thumbnail?: string | null;
    }
  | {
      kind: "lectura";
      eyebrow: string;
      title: string;
      subtitle: string;
      ctaLabel: string;
      href: string;
    }
  | {
      kind: "video-encounter";
      eyebrow: string;
      title: string;
      subtitle: string;
      ctaLabel: string;
      href: string;
      thumbnail?: string | null;
    }
  | {
      kind: "course-encounter";
      eyebrow: string;
      title: string;
      subtitle: string;
      ctaLabel: string;
      href: string;
    }
  | {
      kind: "quick5";
      eyebrow: string;
      title: string;
      subtitle: string;
      ctaLabel: string;
      href: string;
      count: number;
    }
  | {
      kind: "starter";
      eyebrow: string;
      title: string;
      subtitle: string;
      ctaLabel: string;
      href: string;
    };

const MIN_RESUME_SEC = 8;
const DONE_RATIO = 0.92;

function formatClock(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function parseMs(iso: string | null | undefined): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * 纯函数：为 Web 首页选择唯一一张优先行动卡（docs/linguamind-ui/03-flows.md & 04-web.md P2）。
 */
export function selectWebHomePrimaryAction(input: {
  isLoggedIn: boolean;
  language: LearningLanguage;
  videoHistory: WebVideoHistoryCandidate[];
  lecturaContinue: LecturaContinueItem | null;
  videoEncounter: ContinueVideoEncounter | null;
  courseEncounter: ContinueCourseEncounter | null;
  quick5Count: number;
}): WebHomePrimaryAction {
  const {
    isLoggedIn,
    language,
    videoHistory,
    lecturaContinue,
    videoEncounter,
    courseEncounter,
    quick5Count
  } = input;

  if (!isLoggedIn) {
    return {
      kind: "starter",
      eyebrow: "公开起步课",
      title: "7 天骨架词汇 · 第 1 天",
      subtitle: "零门槛进入第一课，登录后同步阅读、视频与词库进度。",
      ctaLabel: "开始第 1 课",
      href: "/learn/foundation/day-1"
    };
  }

  // 1. Valid resumable video (>=8s and <92%)
  let videoCandidate: {
    item: WebVideoHistoryCandidate;
    position: number;
    timeMs: number;
  } | null = null;

  for (const item of videoHistory) {
    if (!item.videoId) continue;
    if (item.language && item.language !== language) continue;
    const pos = typeof item.position === "number" && Number.isFinite(item.position) ? item.position : 0;
    const dur = typeof item.duration === "number" && Number.isFinite(item.duration) ? item.duration : 0;
    if (pos < MIN_RESUME_SEC) continue;
    if (dur > 0 && pos >= dur * DONE_RATIO) continue;
    const timeMs = parseMs(item.viewedAt);
    if (!videoCandidate || timeMs > videoCandidate.timeMs) {
      videoCandidate = { item, position: Math.floor(pos), timeMs };
    }
  }

  // 2. Valid unfinished lectura story
  let lecturaCandidate: {
    story: LecturaContinueItem;
    timeMs: number;
  } | null = null;

  if (
    lecturaContinue &&
    lecturaContinue.slug &&
    lecturaContinue.language === language &&
    lecturaContinue.lastParagraphIndex >= 0 &&
    (lecturaContinue.totalParagraphs <= 0 ||
      lecturaContinue.lastParagraphIndex < lecturaContinue.totalParagraphs)
  ) {
    lecturaCandidate = {
      story: lecturaContinue,
      timeMs: parseMs(lecturaContinue.updatedAt)
    };
  }

  if (videoCandidate && (!lecturaCandidate || videoCandidate.timeMs >= lecturaCandidate.timeMs)) {
    const posText = formatClock(videoCandidate.position);
    return {
      kind: "video",
      eyebrow: `接着看 · ${posText}`,
      title: videoCandidate.item.title,
      subtitle: `${videoCandidate.item.channelTitle} · 上次看到 ${posText}`,
      ctaLabel: "继续观看",
      href: `/watch?v=${encodeURIComponent(videoCandidate.item.videoId)}&t=${videoCandidate.position}&lang=${encodeURIComponent(language)}`,
      thumbnail: videoCandidate.item.thumbnail
    };
  }

  if (lecturaCandidate) {
    const pIdx = lecturaCandidate.story.lastParagraphIndex;
    return {
      kind: "lectura",
      eyebrow: `接着读 · 第 ${pIdx + 1} 段`,
      title: lecturaCandidate.story.titleZh || lecturaCandidate.story.title,
      subtitle: `${lecturaCandidate.story.sourceLabel} · 共 ${lecturaCandidate.story.totalParagraphs || "?"} 段`,
      ctaLabel: "继续阅读",
      href: `/lectura/${encodeURIComponent(lecturaCandidate.story.slug)}?p=${pIdx}`
    };
  }

  // 3. Saved encounter fallback (explicitly labeled as saved quote/course)
  if (videoEncounter && videoEncounter.videoId) {
    const hasValidTime = Number.isFinite(videoEncounter.timestampSec) && videoEncounter.timestampSec > 0;
    const tQuery = hasValidTime ? `&t=${Math.floor(videoEncounter.timestampSec)}` : "";
    return {
      kind: "video-encounter",
      eyebrow: `收藏原句 · ${videoEncounter.relativeTime}`,
      title: videoEncounter.title,
      subtitle: videoEncounter.originalSentence,
      ctaLabel: hasValidTime ? "重听收藏的这句" : "打开这条视频",
      href: `/watch?v=${encodeURIComponent(videoEncounter.videoId)}${tQuery}`,
      thumbnail: videoEncounter.thumbnail
    };
  }

  if (courseEncounter && courseEncounter.slug) {
    return {
      kind: "course-encounter",
      eyebrow: `上次课程 · ${courseEncounter.relativeTime}`,
      title: courseEncounter.title,
      subtitle: courseEncounter.originalSentence,
      ctaLabel: "回到这节课",
      href: `/learn/${encodeURIComponent(courseEncounter.slug)}`
    };
  }

  // 4. Quick5 review when no resume history
  const safeQuick5 = Math.max(0, Math.min(5, Math.floor(quick5Count)));
  if (safeQuick5 > 0) {
    return {
      kind: "quick5",
      eyebrow: "快速巩固",
      title: `先复习 ${safeQuick5} 张词卡`,
      subtitle: "一次只看一个问题，点词可回看收藏原句。",
      ctaLabel: `复习 ${safeQuick5} 张`,
      href: "/vocab/review?start=quick5",
      count: safeQuick5
    };
  }

  // 5. Starter material for current language
  if (language === "es") {
    return {
      kind: "starter",
      eyebrow: "起步阅读",
      title: "La tortuga y la liebre（龟兔赛跑）",
      subtitle: "A1 原声短文 · 边听边读，轻触任意单词即可查词收藏。",
      ctaLabel: "听第一段",
      href: "/lectura/la-tortuga-y-la-liebre?p=0"
    };
  }

  return {
    kind: "starter",
    eyebrow: "起步阅读",
    title: "选一篇短文或原声视频开始",
    subtitle: "阅读与字幕支持随手查词与自动进度保存。",
    ctaLabel: "去选短文",
    href: "/lectura"
  };
}
