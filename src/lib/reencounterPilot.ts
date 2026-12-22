// Timestamp: 2026-12-21 15:30
import AsyncStorage from "@react-native-async-storage/async-storage";
import type { DueWord } from "@/api/review";

export const REENCOUNTER_PILOT_ENABLED = true;

export type AndroidReencounterPair = {
  id: string;
  language: "es";
  word: string;
  sourceStorySlug: string;
  sourceParagraphIndex: number;
  targetParagraphIndex: number;
  targetParagraphLabel: string;
  targetSentence: string;
  targetTranslationZh: string;
  audioUrl: string;
  fallbackYesterdaySentence: string;
};

export const CURATED_REENCOUNTER_PAIRS: AndroidReencounterPair[] = [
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
    audioUrl: "https://www.pcmuz.cn/audio/lectura/la-tortuga-y-la-liebre/p3.mp3",
    fallbackYesterdaySentence:
      "Había una vez una liebre muy rápida. Le gustaba burlarse de la tortuga porque caminaba muy despacio."
  }
];

export type AndroidReencounterMatch = {
  pair: AndroidReencounterPair;
  yesterdaySentence: string;
  todayDateKey: string;
};

export function getLocalCalendarDayKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function isLocalYesterday(iso: string | null | undefined, now: Date): boolean {
  if (!iso) return false;
  const parsed = new Date(iso);
  if (!Number.isFinite(parsed.getTime())) return false;
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  return getLocalCalendarDayKey(parsed) === getLocalCalendarDayKey(yesterday);
}

function containsStandaloneWord(sentence: string, word: string): boolean {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^\\p{L}])${escaped}([^\\p{L}]|$)`, "iu").test(sentence);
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
  pair: AndroidReencounterPair,
  sourceUrl: string,
  originalSentence: string
): boolean {
  const explicitIdx = extractParagraphIndex(sourceUrl);
  if (explicitIdx !== null) {
    return explicitIdx !== pair.targetParagraphIndex && explicitIdx === pair.sourceParagraphIndex;
  }
  const norm = normalizeForMatch(originalSentence);
  if (!norm) return false;
  if (norm.includes("siguio caminando") || norm.includes("paso a paso") || norm.includes("no paro nunca")) {
    return false;
  }
  return norm.includes("caminaba muy despacio") || norm.includes("burlarse de la tortuga");
}

export function findAndroidYesterdayReencounter(input: {
  enabled?: boolean;
  language: string;
  recentWords: DueWord[];
  now?: Date;
}): AndroidReencounterMatch | null {
  const enabled = input.enabled ?? REENCOUNTER_PILOT_ENABLED;
  if (!enabled || input.language !== "es") return null;

  const now = input.now ?? new Date();
  const todayDateKey = getLocalCalendarDayKey(now);

  for (const pair of CURATED_REENCOUNTER_PAIRS) {
    const targetLemma = pair.word.toLowerCase();
    for (const word of input.recentWords) {
      if (word.language && word.language !== pair.language) continue;
      // 严格校验用户实际收藏的就是目标词本身（B2）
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
          todayDateKey
        };
      }
    }
  }
  return null;
}

export function buildReencounterDoneKey(
  userId: string,
  language: string,
  todayDateKey: string,
  pairId: string
): string {
  return `linguamind.reencounter.done:${userId}:${language}:${todayDateKey}:${pairId}`;
}

export async function isReencounterDone(key: string): Promise<boolean> {
  try {
    return Boolean(await AsyncStorage.getItem(key));
  } catch {
    return false;
  }
}

export async function markReencounterDone(
  key: string,
  outcome: "skipped" | "heard" | "done"
): Promise<void> {
  try {
    await AsyncStorage.setItem(key, outcome);
  } catch {
    // ignore
  }
}

export async function recordReencounterObservation(
  dayKey: string,
  action: "shown" | "played" | "revealed" | "skipped" | "heard"
): Promise<void> {
  const OBS_KEY = "linguamind.reencounter.obs.v1";
  try {
    const raw = await AsyncStorage.getItem(OBS_KEY);
    const data = raw ? (JSON.parse(raw) as Record<string, Record<string, number>>) : {};
    const bucket = `${dayKey}:android`;
    data[bucket] = data[bucket] ?? {};
    data[bucket][action] = (data[bucket][action] ?? 0) + 1;
    await AsyncStorage.setItem(OBS_KEY, JSON.stringify(data));
  } catch {
    // ignore
  }
}
