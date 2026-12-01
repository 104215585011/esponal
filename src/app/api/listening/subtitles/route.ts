// Timestamp: 2026-12-01 15:32
import { meteredFetch, withApiUsage } from "@/lib/api-usage";
import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { getAuthedUserId } from "@/lib/api-auth";
import { calculateAudioSubtitleCostMinor, toDisplay } from "@/lib/credits/config";
import { requireCredits } from "@/lib/credits/runtime";
import { spendCredits } from "@/lib/credits/service";
import { normalizeLanguage } from "@/lib/languages";
import { isAllowedPodcastAudioUrl, type PodcastCue } from "@/lib/listening-audio";
import {
  extractTranscriptFromHtml,
  parseId3v2Size,
  sliceTranscriptWindow,
  type ExtractedTranscript
} from "@/lib/podcast-transcript";
import { aiHeavyLimiter, checkRateLimit, getRetryAfterSec } from "@/lib/ratelimit";
import { readJsonCache, writeJsonCache } from "@/lib/rss-shared";
import {
  acquireUserAiLock,
  aiBudgetExceededResponse,
  aiBusyResponse,
  checkGlobalAiBudget
} from "@/lib/security/ai-guard";
import { isConfiguredSecret } from "@/lib/talk/env";

export const runtime = "nodejs";
export const maxDuration = 60;
export const preferredRegion = "hnd1";

const DASHSCOPE_COMPAT_URL = "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions";
const OMNI_MODEL = process.env.DASHSCOPE_OMNI_MODEL?.trim() || "qwen3-omni-flash";

// 30 秒分片大幅缩小跨洋音频传输体积（约 240~360KB），避免 Serverless 超时；并跳过 ID3v2 封面头字节
const WINDOW_SEC = 30;
const DEFAULT_SLICE_BYTES = 260 * 1024;
const MAX_SLICE_BYTES = 400 * 1024;

type AudioMeta = {
  totalBytes: number;
  bytesPerSec: number;
  audioOffsetBytes: number;
};

function parseTotalBytesFromRange(header: string | null): number {
  if (!header) return 0;
  const m = header.match(/\/(\d+)\s*$/);
  if (!m) return 0;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function parseCuesJson(raw: string, windowStartSec: number, windowSec: number): PodcastCue[] {
  const cleaned = raw
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  const s = cleaned.indexOf("[");
  const e = cleaned.lastIndexOf("]");
  const slice = s >= 0 && e > s ? cleaned.slice(s, e + 1) : cleaned;

  try {
    const arr = JSON.parse(slice) as Array<{
      startSec?: unknown;
      endSec?: unknown;
      offsetSec?: unknown;
      start?: unknown;
      end?: unknown;
      es?: unknown;
      text?: unknown;
      zh?: unknown;
    }>;
    if (!Array.isArray(arr)) return [];

    const valid = arr
      .map((item) => {
        const rawStart =
          typeof item.startSec === "number" && Number.isFinite(item.startSec)
            ? item.startSec
            : typeof item.offsetSec === "number" && Number.isFinite(item.offsetSec)
              ? item.offsetSec
              : typeof item.start === "number" && Number.isFinite(item.start)
                ? item.start
                : 0;
        const relStart = Math.max(0, Math.min(rawStart, Math.max(0, windowSec - 0.5)));

        const rawEnd =
          typeof item.endSec === "number" && Number.isFinite(item.endSec)
            ? item.endSec
            : typeof item.end === "number" && Number.isFinite(item.end)
              ? item.end
              : null;
        const relEnd =
          rawEnd !== null && rawEnd > relStart + 0.3
            ? Math.min(rawEnd, windowSec)
            : null;

        const text =
          typeof item.es === "string"
            ? item.es.trim()
            : typeof item.text === "string"
              ? item.text.trim()
              : "";
        const zh = typeof item.zh === "string" ? item.zh.trim() : "";
        return { relStart, relEnd, text, zh };
      })
      .filter((item) => item.text.length > 0)
      .sort((a, b) => a.relStart - b.relStart);

    return valid.map((item, idx) => {
      const nextStart = valid[idx + 1]?.relStart ?? windowSec;
      const estimatedEnd = Math.min(
        nextStart,
        item.relStart + Math.max(1.4, item.text.length / 13)
      );
      const boundedEnd =
        item.relEnd !== null
          ? Math.min(item.relEnd, nextStart)
          : estimatedEnd;
      const dur = Math.max(0.6, boundedEnd - item.relStart);
      return {
        start: Number((windowStartSec + item.relStart).toFixed(2)),
        dur: Number(dur.toFixed(2)),
        text: item.text,
        zh: item.zh
      };
    });
  } catch {
    return [];
  }
}

async function loadTranscriptFromPageUrl(
  rawPageUrl: string,
  durationSec: number
): Promise<ExtractedTranscript | null> {
  const allowed = isAllowedPodcastAudioUrl(rawPageUrl);
  if (!allowed) return null;

  const pageHash = createHash("sha1").update(allowed.toString()).digest("hex").slice(0, 12);
  const cacheKey = `listening:tx:v2:${pageHash}`;
  const cached = await readJsonCache<ExtractedTranscript | { none: true }>(cacheKey);
  if (cached) {
    return "none" in cached ? null : cached;
  }

  try {
    const res = await fetch(allowed.toString(), {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        Accept: "text/html,application/xhtml+xml"
      },
      redirect: "follow",
      signal: AbortSignal.timeout(6_000)
    });
    if (!res.ok) return null;
    const html = await res.text();
    const extracted = extractTranscriptFromHtml(html, durationSec);
    await writeJsonCache(cacheKey, extracted ?? { none: true }, 7 * 24 * 3600);
    return extracted;
  } catch {
    return null;
  }
}

async function detectAudioMeta(
  targetUrl: string,
  durationSec: number,
  metaKey: string
): Promise<AudioMeta> {
  const cached = await readJsonCache<AudioMeta>(metaKey);
  if (cached && cached.audioOffsetBytes >= 0) {
    return cached;
  }

  let totalBytes = 0;
  let audioOffsetBytes = 0;

  try {
    const headProbe = await fetch(targetUrl, {
      headers: {
        Range: "bytes=0-15",
        "User-Agent": "EsponalPodcastProxy/1.0 (+https://www.pcmuz.cn)"
      },
      redirect: "follow",
      signal: AbortSignal.timeout(6_000)
    });
    if (headProbe.ok || headProbe.status === 206) {
      totalBytes = parseTotalBytesFromRange(headProbe.headers.get("content-range"));
      const buf = Buffer.from(await headProbe.arrayBuffer());
      audioOffsetBytes = parseId3v2Size(buf);
      if (totalBytes > 0 && audioOffsetBytes >= totalBytes) {
        audioOffsetBytes = 0;
      }
    }
  } catch {
    // 探测失败回退默认 0 偏移
  }

  const audioBytes = Math.max(0, totalBytes - audioOffsetBytes);
  const bytesPerSec =
    audioBytes > 0 && durationSec > 0
      ? Math.max(8_000, Math.min(48_000, Math.round(audioBytes / durationSec)))
      : 12_000;

  const meta: AudioMeta = { totalBytes, bytesPerSec, audioOffsetBytes };
  if (totalBytes > 0) {
    void writeJsonCache(metaKey, meta, 7 * 24 * 3600);
  }
  return meta;
}

/**
 * POST /api/listening/subtitles
 * 优先解析带时间码的播客文稿，再回退到原声音频识别。
 */
export async function POST(request: Request) {
  const userId = await getAuthedUserId(request);
  if (!userId) {
    return NextResponse.json(
      { error: { code: "UNAUTHORIZED", message: "请先登录后再使用该功能" } },
      { status: 401 }
    );
  }
  return withApiUsage(userId, () => handleRequest(request, userId));
}

async function handleRequest(request: Request, userId: string) {
  const rateLimit = await checkRateLimit(aiHeavyLimiter, request, userId);
  if (!rateLimit.allowed) {
    const retryAfterSec = getRetryAfterSec(rateLimit.reset);
    return NextResponse.json(
      { error: "rate limited", retryAfterSec },
      { status: 429, headers: { "Retry-After": String(retryAfterSec) } }
    );
  }

  let body: {
    audioUrl?: unknown;
    startSec?: unknown;
    durationSec?: unknown;
    pageUrl?: unknown;
    language?: unknown;
    lang?: unknown;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const audioUrlRaw = typeof body.audioUrl === "string" ? body.audioUrl.trim() : "";
  const target = isAllowedPodcastAudioUrl(audioUrlRaw);
  if (!target) {
    return NextResponse.json({ error: "unsupported_audio_url" }, { status: 400 });
  }

  const language = normalizeLanguage(
    typeof body.language === "string"
      ? body.language
      : typeof body.lang === "string"
        ? body.lang
        : "es"
  );
  const requestedStart =
    typeof body.startSec === "number" && Number.isFinite(body.startSec)
      ? Math.max(0, Math.floor(body.startSec))
      : 0;
  const windowStartSec = Math.floor(requestedStart / WINDOW_SEC) * WINDOW_SEC;
  const durationSec =
    typeof body.durationSec === "number" && Number.isFinite(body.durationSec) && body.durationSec > 0
      ? body.durationSec
      : 1200;

  const urlHash = createHash("sha1").update(target.toString()).digest("hex").slice(0, 12);
  const cacheKey =
    language === "es"
      ? `listening:sub:v6:${urlHash}:${windowStartSec}`
      : `listening:sub:v6:${language}:${urlHash}:${windowStartSec}`;
  const cached = await readJsonCache<PodcastCue[]>(cacheKey);
  if (cached && cached.length > 0) {
    return NextResponse.json({
      cues: cached,
      available: true,
      language,
      windowStartSec,
      windowEndSec: windowStartSec + WINDOW_SEC,
      cached: true
    });
  }

  const rawPageUrl = typeof body.pageUrl === "string" ? body.pageUrl.trim() : "";
  if (rawPageUrl) {
    const pageTx = await loadTranscriptFromPageUrl(rawPageUrl, durationSec);
    if (pageTx && windowStartSec < pageTx.coveredUntilSec) {
      const cues = await sliceTranscriptWindow({
        sentences: pageTx.sentences,
        coveredUntilSec: pageTx.coveredUntilSec,
        windowStartSec,
        windowSec: WINDOW_SEC,
        language
      });
      if (cues && cues.length > 0) {
        await writeJsonCache(cacheKey, cues, 7 * 24 * 3600);
        return NextResponse.json({
          cues,
          available: true,
          language,
          windowStartSec,
          windowEndSec: windowStartSec + WINDOW_SEC,
          source: "transcript",
          cached: false
        });
      }
    }
  }

  // 2) 没有可用源文稿（如付费隐藏或无文字稿）时，回退至音频 AI 识别
  const apiKey = process.env.DASHSCOPE_API_KEY?.trim();
  if (!isConfiguredSecret(apiKey) || !apiKey) {
    return NextResponse.json({ error: "subtitle_ai_unconfigured" }, { status: 503 });
  }

  const budget = await checkGlobalAiBudget("dashscope", userId, 1);
  if (!budget.allowed) {
    return aiBudgetExceededResponse();
  }

  const lock = await acquireUserAiLock(userId, "podcast-sub", 65);
  if (!lock.acquired) {
    return aiBusyResponse();
  }
  try {
    return await generatePodcastAiSubtitles({
      userId,
      target,
      language,
      windowStartSec,
      durationSec,
      urlHash,
      cacheKey,
      apiKey
    });
  } finally {
    await lock.release();
  }
}

async function generatePodcastAiSubtitles(params: {
  userId: string;
  target: URL;
  language: string;
  windowStartSec: number;
  durationSec: number;
  urlHash: string;
  cacheKey: string;
  apiKey: string;
}) {
  const { userId, target, language, windowStartSec, durationSec, urlHash, cacheKey, apiKey } = params;

  const metaKey = `listening:meta:v2:${urlHash}`;
  const meta = await detectAudioMeta(target.toString(), durationSec, metaKey);
  const totalBytes = meta.totalBytes;
  const bytesPerSec = meta.bytesPerSec;
  const audioOffsetBytes = meta.audioOffsetBytes;

  const startByte = audioOffsetBytes + Math.floor(windowStartSec * bytesPerSec);
  const sliceLen = Math.min(MAX_SLICE_BYTES, Math.max(DEFAULT_SLICE_BYTES, bytesPerSec * WINDOW_SEC));
  const endByte =
    totalBytes > 0 ? Math.min(totalBytes - 1, startByte + sliceLen) : startByte + sliceLen;

  if (totalBytes > 0 && startByte >= totalBytes) {
    return NextResponse.json({ cues: [], windowStartSec, windowEndSec: windowStartSec });
  }

  let sliceRes: Response;
  try {
    sliceRes = await fetch(target.toString(), {
      headers: {
        Range: `bytes=${startByte}-${endByte}`,
        "User-Agent": "EsponalPodcastProxy/1.0 (+https://www.pcmuz.cn)"
      },
      redirect: "follow",
      signal: AbortSignal.timeout(12_000)
    });
  } catch (err) {
    return NextResponse.json(
      { error: "audio_fetch_timeout", detail: err instanceof Error ? err.message : "timeout" },
      { status: 504 }
    );
  }

  if (!sliceRes.ok && sliceRes.status !== 206) {
    return NextResponse.json(
      { error: "audio_slice_failed", status: sliceRes.status },
      { status: 502 }
    );
  }

  const detectedTotal = parseTotalBytesFromRange(sliceRes.headers.get("content-range"));
  const effectiveTotal = detectedTotal || totalBytes;
  const effectiveAudioBytes = Math.max(0, effectiveTotal - audioOffsetBytes);
  const effectiveBps =
    effectiveAudioBytes > 0 && durationSec > 0
      ? Math.max(8_000, Math.min(48_000, Math.round(effectiveAudioBytes / durationSec)))
      : bytesPerSec;
  if (detectedTotal > 0 && effectiveTotal !== totalBytes) {
    void writeJsonCache(
      metaKey,
      { totalBytes: effectiveTotal, bytesPerSec: effectiveBps, audioOffsetBytes },
      7 * 24 * 3600
    );
  }

  let mp3Buf: Buffer;
  try {
    mp3Buf = Buffer.from(await sliceRes.arrayBuffer());
  } catch (err) {
    return NextResponse.json(
      { error: "audio_read_failed", detail: err instanceof Error ? err.message : "read_error" },
      { status: 502 }
    );
  }

  if (mp3Buf.length < 4000) {
    return NextResponse.json({ cues: [], windowStartSec, windowEndSec: windowStartSec });
  }

  const actualWindowSec = Math.max(15, Math.min(40, Math.round(mp3Buf.length / effectiveBps)));
  const sliceCostMinor = userId ? calculateAudioSubtitleCostMinor(actualWindowSec) : 0;

  if (userId && sliceCostMinor > 0) {
    const creditGuard = await requireCredits(userId, sliceCostMinor);
    if (!creditGuard.ok) {
      const code = creditGuard.code;
      const status = code === "UNAUTHORIZED" ? 401 : 402;
      return NextResponse.json(
        {
          error: {
            code,
            message:
              code === "UNAUTHORIZED"
                ? "请先登录后再生成字幕"
                : "配额不足，请先充值或等待下月刷新"
          }
        },
        { status }
      );
    }
  }

  const langDisplayName =
    language === "de"
      ? "German"
      : language === "en"
        ? "English"
        : language === "fr"
          ? "French"
          : language === "ja"
            ? "Japanese"
            : "Spanish";

  let aiRes: Response;
  try {
    aiRes = await meteredFetch({ provider: "dashscope", feature: "podcast_subtitles", unit: "tokens" }, DASHSCOPE_COMPAT_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model: OMNI_MODEL,
        modalities: ["text"],
        stream: true,
        max_tokens: 900,
        messages: [
          {
            role: "system",
            content: [
              `Transcribe this ~${actualWindowSec}s ${langDisplayName} podcast excerpt into 4-8 chronological cues paired with natural Simplified Chinese translations.`,
              `For each cue, give accurate relative startSec and endSec in seconds within [0, ${actualWindowSec}] matching when the speaker actually starts and finishes speaking that sentence (skip intro music or silence; do NOT set startSec=0 if speech begins later, and leave natural pauses between endSec and the next startSec).`,
              'Output ONLY a valid JSON array: [{"startSec":1.2,"endSec":5.8,"es":"...","zh":"..."}].'
            ].join(" ")
          },
          {
            role: "user",
            content: [
              {
                type: "input_audio",
                input_audio: {
                  data: `data:;base64,${mp3Buf.toString("base64")}`,
                  format: "mp3"
                }
              }
            ]
          }
        ]
      }),
      signal: AbortSignal.timeout(48_000)
    }, true);
  } catch (err) {
    return NextResponse.json(
      { error: "subtitle_ai_timeout", detail: err instanceof Error ? err.message : "timeout" },
      { status: 504 }
    );
  }

  if (!aiRes.ok) {
    const err = await aiRes.text().catch(() => "");
    return NextResponse.json(
      { error: "subtitle_generation_failed", detail: err.slice(0, 120) },
      { status: 502 }
    );
  }

  const sse = await aiRes.text();
  let txt = "";
  for (const line of sse.split(/\r?\n/)) {
    if (!line.startsWith("data: ") || line.includes("[DONE]")) continue;
    try {
      txt += JSON.parse(line.slice(6)).choices?.[0]?.delta?.content ?? "";
    } catch {
      // ignore
    }
  }

  const cues = parseCuesJson(txt, windowStartSec, actualWindowSec);
  let chargedCredits = 0;
  let balanceDisplay: number | undefined;
  if (cues.length > 0) {
    await writeJsonCache(cacheKey, cues, 7 * 24 * 3600);
    if (userId && sliceCostMinor > 0) {
      const spendResult = await spendCredits(
        userId,
        sliceCostMinor,
        "audio_subtitle",
        `podcast:${urlHash}:${windowStartSec}`
      );
      if (spendResult.ok) {
        chargedCredits = toDisplay(sliceCostMinor);
        balanceDisplay = toDisplay(spendResult.balanceMinor);
      }
    }
  }

  return NextResponse.json({
    cues,
    available: cues.length > 0,
    language,
    windowStartSec,
    windowEndSec: windowStartSec + actualWindowSec,
    source: "ai-asr",
    cached: false,
    chargedCredits,
    ...(balanceDisplay !== undefined ? { balanceDisplay } : {})
  });
}
