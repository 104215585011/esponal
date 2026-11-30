// Timestamp: 2026-11-30 21:27
import { meteredFetch } from "@/lib/api-usage";
import { normalizeLanguage } from "@/lib/languages";
import { parseId3v2Size } from "@/lib/podcast-transcript";
import { isConfiguredSecret } from "@/lib/talk/env";
import {
  dashscopeFormatFromMime,
  sanitizeTranscriptCues,
  type AudioTranscriptCue
} from "./audio-parser";

export * from "./audio-parser";

export const DASHSCOPE_COMPAT_URL =
  "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions";
const OMNI_MODEL = process.env.DASHSCOPE_OMNI_MODEL?.trim() || "qwen3-omni-flash";

export const AUDIO_SLICE_WINDOW_SEC = 30;
export const AUDIO_DEFAULT_SLICE_BYTES = 260 * 1024;
export const AUDIO_MAX_SLICE_BYTES = 460 * 1024;

function parseOmniCuesJson(raw: string, windowStartSec: number, windowSec: number): AudioTranscriptCue[] {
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

    return sanitizeTranscriptCues(
      valid.map((item, idx) => {
        const nextStart = valid[idx + 1]?.relStart ?? windowSec;
        const estimatedEnd = Math.min(
          nextStart,
          item.relStart + Math.max(1.4, item.text.length / 13)
        );
        const boundedEnd =
          item.relEnd !== null
            ? Math.min(item.relEnd, nextStart)
            : estimatedEnd;
        return {
          start: Number((windowStartSec + item.relStart).toFixed(2)),
          dur: Number(Math.max(0.6, boundedEnd - item.relStart).toFixed(2)),
          text: item.text,
          ...(item.zh ? { zh: item.zh } : {})
        };
      })
    );
  } catch {
    return [];
  }
}

export function sliceAudioBufferForWindow(
  fullBuffer: Buffer,
  windowStartSec: number,
  durationSec: number,
  windowSec = AUDIO_SLICE_WINDOW_SEC
): { slice: Buffer; actualWindowSec: number; isWholeFile: boolean } {
  const id3Offset = parseId3v2Size(fullBuffer);
  const audioBytes = Math.max(0, fullBuffer.length - id3Offset);

  if (fullBuffer.length <= AUDIO_MAX_SLICE_BYTES && windowStartSec === 0) {
    const actualWindowSec =
      durationSec > 0 ? Math.max(5, Math.min(90, Math.round(durationSec))) : Math.max(10, Math.round(audioBytes / 16_000));
    return { slice: fullBuffer, actualWindowSec, isWholeFile: true };
  }

  const effectiveDuration = durationSec > 0 ? durationSec : Math.max(30, Math.round(audioBytes / 16_000));
  const bytesPerSec = Math.max(8_000, Math.min(48_000, Math.round(audioBytes / effectiveDuration)));
  const startByte = id3Offset + Math.floor(windowStartSec * bytesPerSec);
  if (startByte >= fullBuffer.length) {
    return { slice: Buffer.alloc(0), actualWindowSec: 0, isWholeFile: false };
  }

  const sliceLen = Math.min(AUDIO_MAX_SLICE_BYTES, Math.max(AUDIO_DEFAULT_SLICE_BYTES, bytesPerSec * windowSec));
  const endByte = Math.min(fullBuffer.length, startByte + sliceLen);
  const slice = fullBuffer.subarray(startByte, endByte);
  const actualWindowSec = Math.max(5, Math.min(45, Math.round(slice.length / bytesPerSec)));

  return { slice, actualWindowSec, isWholeFile: false };
}

export async function transcribeAudioSliceWithDashScope(input: {
  audioSlice: Buffer;
  mimeType: string;
  filename?: string;
  windowStartSec: number;
  actualWindowSec: number;
  language: string;
}): Promise<
  | { ok: true; cues: AudioTranscriptCue[] }
  | { ok: false; status: number; error: string; detail?: string }
> {
  const apiKey = process.env.DASHSCOPE_API_KEY?.trim();
  if (!isConfiguredSecret(apiKey) || !apiKey) {
    return { ok: false, status: 503, error: "subtitle_ai_unconfigured" };
  }

  if (input.audioSlice.length < 1500) {
    return { ok: true, cues: [] };
  }

  const lang = normalizeLanguage(input.language);
  const langDisplayName =
    lang === "de"
      ? "German"
      : lang === "en"
        ? "English"
        : lang === "fr"
          ? "French"
          : lang === "ja"
            ? "Japanese"
            : "Spanish";

  const format = dashscopeFormatFromMime(input.mimeType, input.filename);

  let aiRes: Response;
  try {
    aiRes = await meteredFetch(
      { provider: "dashscope", feature: "import_audio_subtitles", unit: "tokens" },
      DASHSCOPE_COMPAT_URL,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          model: OMNI_MODEL,
          modalities: ["text"],
          stream: true,
          max_tokens: 1400,
          messages: [
            {
              role: "system",
              content: [
                `Transcribe this ~${input.actualWindowSec}s ${langDisplayName} language-learning audio clip sentence by sentence into chronological cues paired with natural Simplified Chinese translations.`,
                "Keep every spoken sentence verbatim with accurate punctuation.",
                `For each cue, give accurate relative startSec and endSec in seconds within [0, ${input.actualWindowSec}] matching when speech actually begins and ends (skip intro music/silence and preserve pauses between sentences).`,
                'Output ONLY a valid JSON array: [{"startSec":1.2,"endSec":5.8,"es":"...","zh":"..."}].'
              ].join(" ")
            },
            {
              role: "user",
              content: [
                {
                  type: "input_audio",
                  input_audio: {
                    data: `data:;base64,${input.audioSlice.toString("base64")}`,
                    format
                  }
                }
              ]
            }
          ]
        }),
        signal: AbortSignal.timeout(48_000)
      },
      true
    );
  } catch (err) {
    return {
      ok: false,
      status: 504,
      error: "subtitle_ai_timeout",
      detail: err instanceof Error ? err.message : "timeout"
    };
  }

  if (!aiRes.ok) {
    const err = await aiRes.text().catch(() => "");
    return {
      ok: false,
      status: 502,
      error: "subtitle_generation_failed",
      detail: err.slice(0, 140)
    };
  }

  const sse = await aiRes.text();
  let txt = "";
  for (const line of sse.split(/\r?\n/)) {
    if (!line.startsWith("data: ") || line.includes("[DONE]")) continue;
    try {
      txt += JSON.parse(line.slice(6)).choices?.[0]?.delta?.content ?? "";
    } catch {
      // ignore malformed SSE chunk
    }
  }

  const cues = parseOmniCuesJson(txt, input.windowStartSec, input.actualWindowSec);
  return { ok: true, cues };
}
