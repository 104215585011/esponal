// Timestamp: 2026-12-21 15:28
/**
 * P8 ·「昨天的词，今天换一句听」真实素材试点（可一键关闭）。
 * 严格遵循 docs/linguamind-ui/03-flows.md & 05-motion.md：
 * - 仅匹配当前账号、西语、设备本地自然日「昨天」在《龟兔赛跑》收词记录里的独立词 despacio；
 * - 次日在首页主行动下方邀请试听第 4 段真实原声 p3.mp3；
 * - 每天最多 1 条、可随时略过、不改 SRS 评分或掌握度、不上传个人原文或路径。
 */

export const REENCOUNTER_PILOT_ENABLED = true;

export type ReencounterPair = {
  id: string;
  language: "es";
  word: string;
  sourceStorySlug: string;
  sourceParagraphIndex: number;
  targetParagraphIndex: number;
  targetParagraphLabel: string;
  targetSentence: string;
  targetTranslationZh: string;
  audioPath: string;
  fallbackYesterdaySentence: string;
};

export const CURATED_REENCOUNTER_PAIRS: ReencounterPair[] = [
  {
    id: "es-la-tortuga-despacio-p3",
    language: "es",
    word: "despacio",
    sourceStorySlug: "la-tortuga-y-la-liebre",
    sourceParagraphIndex: 0,
    targetParagraphIndex: 3,
    targetParagraphLabel: "听第 4 段",
    targetSentence: "La tortuga siguió caminando despacio, paso a paso. No paró nunca.",
    targetTranslationZh: "乌龟继续慢慢地走，一步接着一步，一刻也没有停下。",
    audioPath: "/audio/lectura/la-tortuga-y-la-liebre/p3.mp3",
    fallbackYesterdaySentence:
      "Había una vez una liebre muy rápida. Le gustaba burlarse de la tortuga porque caminaba muy despacio."
  }
];

export type ReencounterCandidateWord = {
  lemma: string;
  language?: string | null;
  encounters?: Array<{
    sourceType?: string | null;
    sourceUrl?: string | null;
    originalSentence?: string | null;
    createdAt?: string | Date | null;
  }>;
};

export type ReencounterMatch = {
  pair: ReencounterPair;
  yesterdaySentence: string;
  matchedDateKey: string;
  todayDateKey: string;
};

/** 设备本地自然日键 YYYY-MM-DD（不依赖 UTC 偏移） */
export function getLocalCalendarDayKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function isLocalYesterday(isoOrDate: string | Date | null | undefined, now: Date): boolean {
  if (!isoOrDate) return false;
  const parsed = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  if (!Number.isFinite(parsed.getTime())) return false;
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  return getLocalCalendarDayKey(parsed) === getLocalCalendarDayKey(yesterday);
}

function containsStandaloneWord(sentence: string, targetWord: string): boolean {
  const escaped = targetWord.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(^|[^\\p{L}])${escaped}([^\\p{L}]|$)`, "iu");
  return re.test(sentence);
}

function extractParagraphIndex(sourceUrl: string): number | null {
  const m = sourceUrl.match(/(?:#p|[?&]p=)(\d+)/i);
  if (!m) return null;
  const n = Number.parseInt(m[1], 10);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function normalizeForMatch(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function isVerifiedSourceParagraph(
  pair: ReencounterPair,
  sourceUrl: string,
  originalSentence: string
): boolean {
  const explicitIdx = extractParagraphIndex(sourceUrl);
  if (explicitIdx !== null) {
    // 明确带段号时：绝不能是目标段（p3），且必须匹配来源段（p0）
    return explicitIdx !== pair.targetParagraphIndex && explicitIdx === pair.sourceParagraphIndex;
  }

  // 旧记录无段号时：必须能凭原句唯一确认来自第 1 段，且不能来自第 4 段
  const norm = normalizeForMatch(originalSentence);
  if (!norm) return false;
  if (norm.includes("siguio caminando") || norm.includes("paso a paso") || norm.includes("no paro nunca")) {
    return false;
  }
  return norm.includes("caminaba muy despacio") || norm.includes("burlarse de la tortuga");
}

/**
 * 纯函数：从最近词库遭遇记录中查找是否命中「昨天收藏的真实语料配对」（B2 严格校验）。
 * 必须同时满足：
 * 1. 保存词条本身（word.lemma）严格等于目标词（如 despacio，排除同段保存的 liebre / tortuga）；
 * 2. 来源为 lectura + 对应故事 + 设备本地自然日昨天；
 * 3. 来源段确认为第 1 段且不同于目标第 4 段。
 */
export function findYesterdayReencounterMatch(input: {
  enabled?: boolean;
  language: string;
  recentWords: ReencounterCandidateWord[];
  now?: Date;
}): ReencounterMatch | null {
  const enabled = input.enabled ?? REENCOUNTER_PILOT_ENABLED;
  if (!enabled) return null;
  if (input.language !== "es") return null;

  const now = input.now ?? new Date();
  const todayDateKey = getLocalCalendarDayKey(now);
  const yesterdayDateKey = getLocalCalendarDayKey(
    new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
  );

  for (const pair of CURATED_REENCOUNTER_PAIRS) {
    if (pair.language !== input.language) continue;
    const targetLemma = pair.word.toLowerCase();

    for (const word of input.recentWords) {
      if (word.language && word.language !== pair.language) continue;
      // 严格校验用户实际收藏的就是目标词条本身，绝不因同段其他词误触发
      if (word.lemma.trim().toLowerCase() !== targetLemma) continue;

      for (const enc of word.encounters ?? []) {
        if (enc.sourceType !== "lectura") continue;
        const src = (enc.sourceUrl ?? "").trim();
        if (!src.toLowerCase().includes(pair.sourceStorySlug)) continue;
        if (!isLocalYesterday(enc.createdAt, now)) continue;

        const sentence = (enc.originalSentence ?? "").trim();
        if (sentence && !containsStandaloneWord(sentence, pair.word)) continue;
        if (!isVerifiedSourceParagraph(pair, src, sentence)) continue;

        return {
          pair,
          yesterdaySentence: sentence || pair.fallbackYesterdaySentence,
          matchedDateKey: yesterdayDateKey,
          todayDateKey
        };
      }
    }
  }

  return null;
}
