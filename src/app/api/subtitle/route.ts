// Timestamp: 2026-12-01 15:35
import { meteredFetch, recordApiUsage, withApiUsage } from "@/lib/api-usage";
import { checkAdminFeature } from "@/lib/admin-policy";
import { NextResponse } from "next/server";
import { getAuthedUserId } from "@/lib/api-auth";
import { ACTION_COST_MINOR } from "@/lib/credits/config";
import { requireCredits } from "@/lib/credits/runtime";
import { spendCredits } from "@/lib/credits/service";
import { getLocalWhisperSubtitles } from "@/lib/localWhisper";
import { reportSubtitleFailure } from "@/lib/monitor";
import { aiHeavyLimiter, checkRateLimit, getRetryAfterSec } from "@/lib/ratelimit";
import { redis } from "@/lib/redis";
import { aiBudgetExceededResponse, checkGlobalAiBudget } from "@/lib/security/ai-guard";
import { fetchYouTubeJson, getCachedJson } from "@/lib/youtube";
import { fetchYouTubeInnerTubeSubtitles } from "@/lib/youtube-subtitles";
import {
  buildSubtitleFingerprint,
  segmentSubtitleCuesToSentences
} from "@/lib/subtitle-sentences";
import { recordCatalogSubtitleVerification } from "@/lib/video-catalog";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

const APIFY_ACTOR_URL =
  "https://api.apify.com/v2/acts/streamers~youtube-scraper/run-sync-get-dataset-items";
const SUPADATA_TRANSCRIPT_URL = "https://api.supadata.ai/v1/youtube/transcript";
const SUBTITLE_CACHE_TTL = 2592000; // 30 days — subtitles are generic (not user-bound), so cache long to avoid re-billing Supadata/Apify/Whisper
const MIN_REASONABLE_CUE_COUNT = 6;
const MAX_REASONABLE_CUE_GAP_SEC = 25;
// Set APIFY_ENABLED="1" to enable the hybrid (manual + ASR) fallback.
const APIFY_ENABLED = process.env.APIFY_ENABLED === "1";

type SubtitleCue = {
  start: number;
  dur: number;
  text: string;
};

type SubtitleHintReason = "no_subtitle" | "provider_unavailable" | "quota_exceeded";

type SubtitleHint = {
  reason: SubtitleHintReason;
};

// Provenance of the returned subtitle cues, exposed via the `source` field
// and the `X-Subtitle-Source` response header so it's easy to tell whether
// the displayed subtitles came from the browser-extension / mobile-client capture
// (accurate YouTube native captions) vs the Supadata/Apify/Whisper server fallbacks.
type SubtitleSource =
  | "extension"
  | "client_youtube"
  | "supadata"
  | "apify"
  | "whisper"
  | "youtube"
  | "cache"
  | "none";

type SubtitleResponse = {
  cues: SubtitleCue[];
  hint?: SubtitleHint;
  source?: SubtitleSource;
};

// Envelope stored in Redis so cached entries carry their provenance. Older
// entries are bare cue arrays (no source) — treated as "cache".
type CachedSubtitlePayload = {
  cues: SubtitleCue[];
  source: SubtitleSource;
  at?: number;
};

type ApifySubtitleTrack = {
  srtUrl?: string | null;
  type?: string;
  language?: string;
  srt?: string | null;
};

type ApifyVideoItem = {
  subtitles?: ApifySubtitleTrack[] | null;
};

type SupadataCueItem = {
  text?: string | null;
  offset?: number | null;
  duration?: number | null;
};

type SupadataResponse = {
  content?: SupadataCueItem[] | null;
};

type YouTubeVideoDetailsResponse = {
  items?: Array<{
    contentDetails?: {
      duration?: string;
    };
  }>;
};

/**
 * YouTube auto-caption (ASR) tracks use a rolling format where each cue's
 * duration overlaps the next cue (so lines "scroll" on screen). With
 * overlapping cues, time-based active-cue lookup picks the wrong (earlier)
 * line and the subtitle appears out of sync. Clamp each cue's end to the
 * next cue's start so cues are sequential and non-overlapping, while
 * preserving genuine gaps (silence/music).
 */
function clampOverlappingCues(cues: SubtitleCue[]): SubtitleCue[] {
  const sorted = [...cues]
    .filter((cue) => Number.isFinite(cue?.start) && Number.isFinite(cue?.dur))
    .sort((a, b) => a.start - b.start);

  for (let i = 0; i < sorted.length - 1; i += 1) {
    const nextStart = sorted[i + 1].start;
    const end = sorted[i].start + sorted[i].dur;
    if (end > nextStart) {
      sorted[i] = { ...sorted[i], dur: Math.max(0, nextStart - sorted[i].start) };
    }
  }

  return sorted;
}

function creditsErrorMessage(code: "UNAUTHORIZED" | "INSUFFICIENT_CREDITS" | "PLAN_UPGRADE_REQUIRED") {
  if (code === "UNAUTHORIZED") return "请先登录后再使用该功能";
  if (code === "PLAN_UPGRADE_REQUIRED") return "当前方案暂不支持该功能";
  return "积分不足，请先充值或等待下月刷新";
}

function parseIsoDurationToSeconds(duration: string) {
  const hours = Number.parseInt(duration.match(/(\d+)H/)?.[1] ?? "0", 10);
  const minutes = Number.parseInt(duration.match(/(\d+)M/)?.[1] ?? "0", 10);
  const seconds = Number.parseInt(duration.match(/(\d+)S/)?.[1] ?? "0", 10);
  return hours * 3600 + minutes * 60 + seconds;
}

async function fetchSubtitleDurationSec(videoId: string) {
  const payload = await getCachedJson(
    "youtube:subtitle-duration:v1",
    videoId,
    60 * 60 * 24,
    () =>
      fetchYouTubeJson<YouTubeVideoDetailsResponse>("videos", {
        id: videoId,
        part: "contentDetails"
      })
  );

  const duration = payload.items?.[0]?.contentDetails?.duration ?? "";
  return parseIsoDurationToSeconds(duration);
}

function resolveSubtitleUnlockCost(durationSec: number) {
  if (durationSec > 20 * 60) {
    return ACTION_COST_MINOR.video_unlock_long;
  }

  if (durationSec > 8 * 60) {
    return ACTION_COST_MINOR.video_unlock_mid;
  }

  return ACTION_COST_MINOR.video_unlock_short;
}

function parseSrtTime(timeStr: string): number {
  const [timePart, msPart] = timeStr.split(",");
  const [h, m, s] = timePart.split(":").map(Number);
  return h * 3600 + m * 60 + s + Number(msPart) / 1000;
}

function parseSrt(srt: string): SubtitleCue[] {
  const blocks = srt.trim().split(/\n\n+/);
  const cues: SubtitleCue[] = [];

  for (const block of blocks) {
    const lines = block.trim().split("\n");
    const timingLineIndex = lines.findIndex((l) =>
      /\d{2}:\d{2}:\d{2},\d{3}\s*-->\s*\d{2}:\d{2}:\d{2},\d{3}/.test(l)
    );

    if (timingLineIndex === -1) {
      continue;
    }

    const timingMatch = lines[timingLineIndex].match(
      /(\d{2}:\d{2}:\d{2},\d{3})\s*-->\s*(\d{2}:\d{2}:\d{2},\d{3})/
    );

    if (!timingMatch) {
      continue;
    }

    const start = parseSrtTime(timingMatch[1]);
    const end = parseSrtTime(timingMatch[2]);
    const dur = end - start;
    const text = lines
      .slice(timingLineIndex + 1)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();

    if (text && Number.isFinite(start) && Number.isFinite(dur) && dur > 0) {
      cues.push({ start, dur, text });
    }
  }

  return cues;
}

function normalizeCueList(items: SupadataCueItem[]): SubtitleCue[] {
  return items
    .map((item) => {
      const text = item.text?.replace(/\s+/g, " ").trim() ?? "";
      const start = Number(item.offset ?? 0) / 1000;
      const dur = Number(item.duration ?? 0) / 1000;

      if (!text || !Number.isFinite(start) || !Number.isFinite(dur) || dur <= 0) {
        return null;
      }

      return { start, dur, text };
    })
    .filter((cue): cue is SubtitleCue => Boolean(cue));
}

type SubtitleFetchDiagnostics = {
  failureReason?: Exclude<SubtitleHintReason, "no_subtitle">;
};

async function fetchSupadataSubtitles(
  videoId: string,
  lang: string,
  diagnostics?: SubtitleFetchDiagnostics
): Promise<SubtitleCue[]> {
  const apiKey = process.env.SUPADATA_API_KEY?.trim();

  if (!apiKey) {
    if (diagnostics) diagnostics.failureReason = "provider_unavailable";
    return [];
  }

  const requestedLang = lang.startsWith("es") ? "es" : lang;
  const url = new URL(SUPADATA_TRANSCRIPT_URL);
  url.searchParams.set("videoId", videoId);
  url.searchParams.set("lang", requestedLang);

  try {
    const response = await meteredFetch({ provider: "supadata", feature: "video_subtitles", unit: "credits", units: 1 }, url, {
      headers: {
        "x-api-key": apiKey,
        Accept: "application/json"
      },
      cache: "no-store",
      signal: AbortSignal.timeout(15000)
    });

    if (!response.ok) {
      console.warn("[subtitle] Supadata request failed:", response.status);
      if (diagnostics) {
        if (response.status === 402) {
          diagnostics.failureReason = "quota_exceeded";
        } else if (response.status === 429 || response.status >= 500) {
          diagnostics.failureReason = "provider_unavailable";
        }
      }
      return [];
    }

    const payload = (await response.json()) as SupadataResponse | SupadataCueItem[];
    const content = Array.isArray(payload) ? payload : payload.content ?? [];

    if (!Array.isArray(content) || content.length === 0) {
      return [];
    }

    const cues = normalizeCueList(content);

    console.log("[subtitle] Supadata fetched", cues.length, "cues for", videoId, requestedLang);

    return cues;
  } catch (error) {
    console.warn("[subtitle] Supadata fetch failed:", error);
    if (diagnostics) diagnostics.failureReason = "provider_unavailable";
    return [];
  }
}

async function callApify(
  videoId: string,
  lang: string,
  preferAuto: boolean
): Promise<SubtitleCue[]> {
  const token = process.env.APIFY_API_TOKEN;

  if (!token) {
    console.error("[subtitle] APIFY_API_TOKEN not set");
    return [];
  }

  const url = `${APIFY_ACTOR_URL}?token=${token}&timeout=55&memory=256`;
  const response = await meteredFetch({ provider: "apify", feature: "video_subtitles", unit: "calls", units: 1 }, url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      startUrls: [{ url: `https://www.youtube.com/watch?v=${videoId}` }],
      downloadSubtitles: true,
      subtitlesLanguage: lang,
      subtitlesFormat: "srt",
      preferAutoGeneratedSubtitles: preferAuto,
      maxResults: 1
    }),
    signal: AbortSignal.timeout(60000)
  });

  if (!response.ok) {
    console.error(
      "[subtitle] Apify request failed:",
      response.status,
      preferAuto ? "asr" : "manual"
    );
    return [];
  }

  const items = (await response.json()) as ApifyVideoItem[];
  const firstItem = items[0];

  if (!firstItem?.subtitles?.length) {
    return [];
  }

  const langPrefix = lang.split("-")[0];
  const track =
    firstItem.subtitles.find((t) => t.language === lang) ??
    firstItem.subtitles.find((t) => t.language?.startsWith(langPrefix)) ??
    firstItem.subtitles[0];

  if (!track?.srt) {
    return [];
  }

  return parseSrt(track.srt);
}

/**
 * Merge manual cues with ASR cues so the final track has no gaps.
 *
 * Strategy:
 *   - Manual cues take absolute priority (higher quality).
 *   - For each ASR cue, keep it only if its center timestamp does NOT
 *     fall inside any manual cue's [start, start+dur] range.
 *   - Sort the union by start time.
 *
 * This handles the common "manual subs only cover intro" pattern: we keep
 * the curated intro intact and let ASR fill the rest of the video.
 */
function mergeManualWithAsr(
  manualCues: SubtitleCue[],
  asrCues: SubtitleCue[]
): SubtitleCue[] {
  if (manualCues.length === 0) return asrCues;
  if (asrCues.length === 0) return manualCues;

  const manualRanges = manualCues
    .map((cue) => [cue.start, cue.start + cue.dur] as const)
    .sort((a, b) => a[0] - b[0]);

  const isCovered = (timestamp: number) => {
    // Binary-search-friendly linear scan; manualRanges is usually < 1k entries.
    for (const [rangeStart, rangeEnd] of manualRanges) {
      if (timestamp < rangeStart) return false;
      if (timestamp <= rangeEnd) return true;
    }
    return false;
  };

  const asrFill = asrCues.filter((cue) => {
    const center = cue.start + cue.dur / 2;
    return !isCovered(center);
  });

  return [...manualCues, ...asrFill].sort((a, b) => a.start - b.start);
}

async function fetchHybridSubtitles(
  videoId: string,
  lang: string
): Promise<SubtitleCue[]> {
  // Pull both manual and ASR tracks in parallel. preferAutoGeneratedSubtitles
  // is the only knob Apify gives us to disambiguate between them when both
  // exist on a video; flip it twice to get each.
  const [manualCues, asrCues] = await Promise.all([
    callApify(videoId, lang, false).catch((error) => {
      console.warn("[subtitle] manual fetch failed:", error);
      return [] as SubtitleCue[];
    }),
    callApify(videoId, lang, true).catch((error) => {
      console.warn("[subtitle] asr fetch failed:", error);
      return [] as SubtitleCue[];
    })
  ]);

  const merged = mergeManualWithAsr(manualCues, asrCues);

  console.log(
    "[subtitle] Apify fetched",
    merged.length,
    "cues for",
    videoId,
    lang,
    `(manual=${manualCues.length}, asr=${asrCues.length})`
  );

  return merged;
}

function getMaxCueGap(cues: SubtitleCue[]): number {
  const sorted = [...cues].sort((a, b) => a.start - b.start);
  let maxGap = 0;

  for (let i = 1; i < sorted.length; i += 1) {
    const previousEnd = sorted[i - 1].start + sorted[i - 1].dur;
    maxGap = Math.max(maxGap, sorted[i].start - previousEnd);
  }

  return maxGap;
}

function shouldUseWhisperFallback(
  cues: SubtitleCue[],
  forceWhisper: boolean
): boolean {
  if (forceWhisper) return true;
  if (cues.length === 0) return true;
  if (cues.length < MIN_REASONABLE_CUE_COUNT) return true;

  return getMaxCueGap(cues) > MAX_REASONABLE_CUE_GAP_SEC;
}

async function fetchSubtitlesWithFallback(
  videoId: string,
  lang: string,
  forceWhisper: boolean
): Promise<{ cues: SubtitleCue[]; source: SubtitleSource; failureReason?: SubtitleHintReason }> {
  if (forceWhisper) {
    try {
      const whisperCues = await getLocalWhisperSubtitles(videoId, lang);

      if (whisperCues.length > 0) {
        console.log(
          "[subtitle] Whisper fetched",
          whisperCues.length,
          "cues for",
          videoId,
          lang
        );
        return { cues: whisperCues, source: "whisper" };
      }
    } catch (error) {
      console.warn("[subtitle] Whisper fallback failed:", error);
    }

    return { cues: [], source: "none", failureReason: "provider_unavailable" };
  }

  const youtubeCues = await fetchYouTubeInnerTubeSubtitles(videoId, lang);

  if (!shouldUseWhisperFallback(youtubeCues, false)) {
    return { cues: youtubeCues, source: "youtube" };
  }

  const diagnostics: SubtitleFetchDiagnostics = {};
  const supadataCues = await fetchSupadataSubtitles(videoId, lang, diagnostics);

  if (!shouldUseWhisperFallback(supadataCues, false)) {
    return { cues: supadataCues, source: "supadata" };
  }

  // Apify is gated behind APIFY_ENABLED (default off) to avoid burning quota.
  // When disabled we skip straight to the Whisper fallback. The Apify code is
  // intentionally retained so it can be re-enabled via env without a code change.
  let apifyCues: SubtitleCue[] = [];

  if (APIFY_ENABLED) {
    apifyCues = await fetchHybridSubtitles(videoId, lang);

    if (!shouldUseWhisperFallback(apifyCues, false)) {
      return { cues: apifyCues, source: "apify" };
    }
  }

  try {
    const whisperCues = await getLocalWhisperSubtitles(videoId, lang);

    if (whisperCues.length > 0) {
      console.log(
        "[subtitle] Whisper fetched",
        whisperCues.length,
        "cues for",
        videoId,
        lang
      );
      return { cues: whisperCues, source: "whisper" };
    }
  } catch (error) {
    console.warn("[subtitle] Whisper fallback failed:", error);
  }

  if (youtubeCues.length > 0) {
    return { cues: youtubeCues, source: "youtube" };
  }

  if (apifyCues.length > 0) {
    return { cues: apifyCues, source: "apify" };
  }

  if (supadataCues.length > 0) {
    return { cues: supadataCues, source: "supadata" };
  }

  return {
    cues: [],
    source: "none",
    failureReason: diagnostics.failureReason ?? "no_subtitle"
  };
}

async function resolveSentenceSegmentedCues(
  videoId: string,
  lang: string,
  rawCues: SubtitleCue[],
  rawOnly: boolean
): Promise<{ cues: SubtitleCue[]; mode: "punctuation" | "ai" | "raw" }> {
  const clamped = clampOverlappingCues(rawCues);
  if (rawOnly || clamped.length === 0) {
    return { cues: clamped, mode: "raw" };
  }

  const fingerprint = buildSubtitleFingerprint(clamped);
  const sentCacheKey = `subtitle:sent:v1:${videoId}:${lang}:${fingerprint}`;

  try {
    const cachedSent = await redis.get(sentCacheKey);
    if (cachedSent) {
      const parsed = JSON.parse(cachedSent) as {
        cues?: SubtitleCue[];
        mode?: "punctuation" | "ai" | "raw";
      };
      if (Array.isArray(parsed?.cues) && parsed.cues.length > 0) {
        return { cues: parsed.cues, mode: parsed.mode ?? "punctuation" };
      }
    }
  } catch {
    // Redis unavailable, compute sentence segmentation on the fly
  }

  let segmented: { cues: SubtitleCue[]; mode: "punctuation" | "ai" | "raw" };
  try {
    segmented = await segmentSubtitleCuesToSentences(clamped, lang);
  } catch (error) {
    console.warn("[subtitle] sentence segmentation failed, returning clamped raw cues:", error);
    return { cues: clamped, mode: "raw" };
  }
  const finalCues = segmented.cues.length > 0 ? segmented.cues : clamped;

  try {
    await redis.set(
      sentCacheKey,
      JSON.stringify({ cues: finalCues, mode: segmented.mode, at: Date.now() }),
      "EX",
      SUBTITLE_CACHE_TTL
    );
  } catch {
    // Redis write failed, still return segmented cues
  }

  return { cues: finalCues, mode: segmented.mode };
}

export async function GET(request: Request) {
  const userId = await getAuthedUserId(request);
  if (!userId) {
    return NextResponse.json(
      { error: { code: "UNAUTHORIZED", message: creditsErrorMessage("UNAUTHORIZED") } },
      { status: 401, headers: { "Cache-Control": "no-store", "X-Subtitle-Source": "none" } }
    );
  }
  const { searchParams } = new URL(request.url);
  const videoId = searchParams.get("v")?.trim() ?? "";
  const lang = searchParams.get("lang")?.trim() || "es";
  const forceWhisper = searchParams.get("forceWhisper") === "1";
  const rawOnly = searchParams.get("raw") === "1";
  const cacheOnly = searchParams.get("cacheOnly") === "1";

  if (!videoId) {
    return NextResponse.json({ cues: [] satisfies SubtitleCue[] }, { status: 200 });
  }

  // v3: hybrid manual + ASR merge. Bump key so v2 (manual-only) caches
  // are not reused — those entries may have gaps where manual stopped.
  const cacheKey = `subtitle:v4:${videoId}:${lang}:${forceWhisper ? "whisper" : "auto"}`;

  try {
    const cached = await redis.get(cacheKey);

    if (cached) {
      await recordApiUsage({ provider: "cache", feature: "video_subtitles" }, "hit");
      const parsed = JSON.parse(cached) as CachedSubtitlePayload | SubtitleCue[];
      const isEnvelope = !Array.isArray(parsed) && Array.isArray(parsed.cues);
      const cues = isEnvelope ? (parsed as CachedSubtitlePayload).cues : (parsed as SubtitleCue[]);
      const source: SubtitleSource = isEnvelope
        ? (parsed as CachedSubtitlePayload).source ?? "cache"
        : "cache";

      const segmented = await resolveSentenceSegmentedCues(videoId, lang, cues, rawOnly);
      return NextResponse.json(
        { cues: segmented.cues, source } satisfies SubtitleResponse,
        {
          headers: {
            "Cache-Control": "no-store",
            "X-Subtitle-Source": source,
            "X-Subtitle-Segmentation": segmented.mode
          }
        }
      );
    }
  } catch {
    // Redis unavailable, fall through to Apify
  }

  if (cacheOnly) {
    return NextResponse.json(
      { cues: [] satisfies SubtitleCue[], source: "none" as const },
      {
        headers: {
          "Cache-Control": "no-store",
          "X-Subtitle-Source": "none",
          "X-Subtitle-Cache": "miss"
        }
      }
    );
  }

  const rateLimit = await checkRateLimit(aiHeavyLimiter, request, userId);
  if (!rateLimit.allowed) {
    const retryAfterSec = getRetryAfterSec(rateLimit.reset);
    return NextResponse.json(
      { error: "rate limited", retryAfterSec },
      { status: 429, headers: { "Retry-After": String(retryAfterSec) } }
    );
  }

  const budget = await checkGlobalAiBudget("supadata", userId, 1);
  if (!budget.allowed) {
    return aiBudgetExceededResponse();
  }

  try {
    let unlockCostMinor = 0;

    if (userId) {
      const durationSec = await fetchSubtitleDurationSec(videoId);
      unlockCostMinor = resolveSubtitleUnlockCost(durationSec);
      const creditGuard = await requireCredits(userId, unlockCostMinor);

      if (!creditGuard.ok) {
        const code = creditGuard.code;
        const status = code === "UNAUTHORIZED" ? 401 : 402;
        return NextResponse.json(
          { error: { code, message: creditsErrorMessage(code) } },
          {
            status,
            headers: { "Cache-Control": "no-store", "X-Subtitle-Source": "none" }
          }
        );
      }
    }

    const denied = await checkAdminFeature(userId, "subtitle");
    if (denied) return denied;
    const { cues, source, failureReason } = await withApiUsage(userId, () =>
      fetchSubtitlesWithFallback(videoId, lang, forceWhisper)
    );

    void recordCatalogSubtitleVerification({
      videoId,
      language: lang,
      cues,
      source
    });

    if (cues.length > 0) {
      try {
        const envelope: CachedSubtitlePayload = { cues, source, at: Date.now() };
        await redis.set(cacheKey, JSON.stringify(envelope), "EX", SUBTITLE_CACHE_TTL);
      } catch {
        // Redis write failed, still return cues
      }

      if (userId) {
        const spendResult = await spendCredits(
          userId,
          unlockCostMinor,
          "subtitle",
          `${videoId}:${lang}:${source}`
        );

        if (!spendResult.ok) {
          console.warn("Subtitle credit spend skipped after successful subtitle fetch", {
            userId,
            videoId,
            lang,
            source,
            balanceMinor: spendResult.balanceMinor
          });
        }
      }
    }

    const segmented =
      cues.length > 0
        ? await resolveSentenceSegmentedCues(videoId, lang, cues, rawOnly)
        : { cues: [] as SubtitleCue[], mode: "raw" as const };

    const payload: SubtitleResponse =
      segmented.cues.length > 0
        ? { cues: segmented.cues, source }
        : { cues: [], hint: { reason: failureReason ?? "no_subtitle" }, source: "none" };

    return NextResponse.json(payload, {
      headers: {
        "Cache-Control": "no-store",
        "X-Subtitle-Source": source,
        "X-Subtitle-Segmentation": segmented.mode
      }
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("[subtitle] fetch failed:", message);
    reportSubtitleFailure(videoId, error);
    return NextResponse.json(
      { cues: [], hint: { reason: "no_subtitle" } } satisfies SubtitleResponse,
      { status: 200 }
    );
  }
}
