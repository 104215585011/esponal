// Timestamp: 2026-12-03 18:35
import { meteredFetch } from "@/lib/api-usage";
import { normalizeLanguage } from "@/lib/languages";
import { parseId3v2Size } from "@/lib/podcast-transcript";
import { isConfiguredSecret } from "@/lib/talk/env";
import { translateTextToZh } from "@/lib/translate";
import {
  dashscopeFormatFromMime,
  parseDashScopeAsrTranscriptJson,
  sanitizeTranscriptCues,
  type AudioTranscriptCue
} from "./audio-parser";

export * from "./audio-parser";

export const DASHSCOPE_COMPAT_URL =
  "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions";
export const DASHSCOPE_ASR_URL =
  "https://dashscope.aliyuncs.com/api/v1/services/audio/asr/transcription";
export const DASHSCOPE_TASKS_URL =
  "https://dashscope.aliyuncs.com/api/v1/tasks";
const OMNI_MODEL = process.env.DASHSCOPE_OMNI_MODEL?.trim() || "qwen3-omni-flash";
const FILETRANS_MODEL =
  process.env.DASHSCOPE_ASR_MODEL?.trim() || "qwen3-asr-flash-filetrans";

export const AUDIO_SLICE_WINDOW_SEC = 30;
export const AUDIO_DEFAULT_SLICE_BYTES = 260 * 1024;
export const AUDIO_MAX_SLICE_BYTES = 460 * 1024;

function langDisplayNameFor(lang: string): string {
  const normalized = normalizeLanguage(lang);
  if (normalized === "de") return "German";
  if (normalized === "en") return "English";
  if (normalized === "fr") return "French";
  if (normalized === "ja") return "Japanese";
  return "Spanish";
}

async function translateBatchWithLlm(
  texts: string[],
  language: string
): Promise<string[] | null> {
  if (texts.length === 0) return [];

  const deepseekKey = process.env.DEEPSEEK_API_KEY?.trim();
  if (!isConfiguredSecret(deepseekKey) || !deepseekKey) return null;

  const provider = "deepseek";
  const apiKey = deepseekKey;
  const url = `${(process.env.DEEPSEEK_BASE_URL?.trim() || "https://api.deepseek.com").replace(/\/+$/, "")}/v1/chat/completions`;
  const model = process.env.DEEPSEEK_MODEL?.trim() || "deepseek-chat";

  const sourceName = langDisplayNameFor(language);
  const indexed = texts.map((text, i) => ({ i, text }));

  try {
    const res = await meteredFetch(
      { provider, feature: "import_audio_subtitles_translate", unit: "tokens" },
      url,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          model,
          temperature: 0.1,
          response_format: { type: "json_object" },
          messages: [
            {
              role: "system",
              content: [
                `You translate chronological ${sourceName} language-learning audio lines into natural, accurate Simplified Chinese.`,
                "Use surrounding lines for dialogue context and natural pronouns.",
                'Return ONLY valid JSON: {"translations":["中文1","中文2",...]} with the exact same length and order as the input array.',
                "Every entry must be real Simplified Chinese (never empty or untranslated)."
              ].join(" ")
            },
            {
              role: "user",
              content: JSON.stringify({ lines: indexed.map((item) => item.text) })
            }
          ]
        }),
        signal: AbortSignal.timeout(22_000)
      },
      true
    );

    if (!res.ok) return null;
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const raw = data.choices?.[0]?.message?.content?.trim() ?? "";
    const cleaned = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
    const parsed = JSON.parse(cleaned) as { translations?: unknown };
    if (!Array.isArray(parsed.translations) || parsed.translations.length !== texts.length) {
      return null;
    }
    return parsed.translations.map((item) => (typeof item === "string" ? item.trim() : ""));
  } catch {
    return null;
  }
}

export async function attachChineseTranslationsToCues(
  cues: AudioTranscriptCue[],
  language: string
): Promise<AudioTranscriptCue[]> {
  if (cues.length === 0) return cues;
  const result = cues.map((cue) => ({ ...cue }));
  const CHUNK_SIZE = 45;
  const offsets: number[] = [];
  for (let offset = 0; offset < result.length; offset += CHUNK_SIZE) {
    offsets.push(offset);
  }

  let nextIdx = 0;
  const concurrency = Math.min(4, offsets.length);
  const workers = Array.from({ length: concurrency }, async () => {
    while (nextIdx < offsets.length) {
      const idx = nextIdx;
      nextIdx += 1;
      const offset = offsets[idx]!;
      const slice = result.slice(offset, offset + CHUNK_SIZE);
      const translations = await translateBatchWithLlm(
        slice.map((c) => c.text),
        language
      );
      if (translations) {
        for (let i = 0; i < slice.length; i += 1) {
          const zh = translations[i]?.trim();
          if (zh) {
            result[offset + i].zh = zh;
          }
        }
      } else {
        // Fallback: per-line translate (bounded concurrency) for up to 20 lines
        const limit = Math.min(slice.length, 20);
        let cursor = 0;
        const lineWorkers = Array.from({ length: Math.min(4, limit) }, async () => {
          while (cursor < limit) {
            const i = cursor;
            cursor += 1;
            try {
              const tr = await translateTextToZh(slice[i].text, language);
              if (tr?.translation) {
                result[offset + i].zh = tr.translation;
              }
            } catch {
              // keep cue without zh
            }
          }
        });
        await Promise.all(lineWorkers);
      }
    }
  });
  await Promise.all(workers);

  return result;
}

export async function translateCueTextsBatch(
  texts: string[],
  language: string
): Promise<string[]> {
  if (texts.length === 0) return [];
  const llm = await translateBatchWithLlm(texts, language);
  if (llm && llm.length === texts.length) {
    return llm;
  }
  const out = new Array<string>(texts.length).fill("");
  const limit = Math.min(texts.length, 30);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(4, limit) }, async () => {
    while (cursor < limit) {
      const i = cursor;
      cursor += 1;
      try {
        const tr = await translateTextToZh(texts[i] ?? "", language);
        if (tr?.translation) out[i] = tr.translation;
      } catch {
        // leave empty
      }
    }
  });
  await Promise.all(workers);
  return out;
}

export async function submitDashScopeAsrTask(input: {
  fileUrl: string;
  language: string;
  model?: string;
}): Promise<
  | { ok: true; taskId: string; model: string }
  | { ok: false; status: number; error: string; detail?: string }
> {
  const apiKey = process.env.DASHSCOPE_API_KEY?.trim();
  if (!isConfiguredSecret(apiKey) || !apiKey) {
    return { ok: false, status: 503, error: "subtitle_ai_unconfigured" };
  }
  const model = input.model?.trim() || FILETRANS_MODEL;
  const lang = normalizeLanguage(input.language);
  const isQwenFiletrans = model.startsWith("qwen");
  const body = isQwenFiletrans
    ? {
        model,
        input: { file_url: input.fileUrl },
        parameters: {
          enable_itn: false,
          enable_words: true,
          language: lang
        }
      }
    : {
        model,
        input: { file_urls: [input.fileUrl] },
        parameters: {
          language_hints: [lang]
        }
      };

  let submitRes: Response;
  try {
    submitRes = await meteredFetch(
      { provider: "dashscope", feature: "import_audio_asr", unit: "calls", units: 1 },
      DASHSCOPE_ASR_URL,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          "X-DashScope-Async": "enable"
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(12_000)
      }
    );
  } catch (err) {
    return {
      ok: false,
      status: 504,
      error: "asr_submit_timeout",
      detail: err instanceof Error ? err.message : "timeout"
    };
  }

  const submitData = (await submitRes.json().catch(() => ({}))) as {
    output?: { task_id?: string };
    message?: string;
    code?: string;
  };
  const taskId = submitData.output?.task_id;
  if (!submitRes.ok || !taskId) {
    return {
      ok: false,
      status: 502,
      error: "asr_submit_failed",
      detail: submitData.message || submitData.code || String(submitRes.status)
    };
  }
  return { ok: true, taskId, model };
}

export async function pollDashScopeAsrTaskOnce(input: {
  taskId: string;
  model: string;
}): Promise<
  | { status: "running" }
  | { status: "succeeded"; cues: AudioTranscriptCue[]; durationSec: number; model: string }
  | { status: "failed"; code: number; error: string; detail?: string }
> {
  const apiKey = process.env.DASHSCOPE_API_KEY?.trim();
  if (!isConfiguredSecret(apiKey) || !apiKey) {
    return { status: "failed", code: 503, error: "subtitle_ai_unconfigured" };
  }

  let pollRes: Response;
  try {
    pollRes = await fetch(`${DASHSCOPE_TASKS_URL}/${encodeURIComponent(input.taskId)}`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      cache: "no-store",
      signal: AbortSignal.timeout(10_000)
    });
  } catch {
    return { status: "running" };
  }

  const pollData = (await pollRes.json().catch(() => ({}))) as {
    output?: {
      task_status?: string;
      message?: string;
      result?: { transcription_url?: string };
      results?: Array<{ transcription_url?: string; subtask_status?: string; message?: string }>;
    };
  };
  const taskStatus = pollData.output?.task_status;
  if (taskStatus === "FAILED") {
    const reason =
      pollData.output?.message ||
      pollData.output?.results?.[0]?.message ||
      "asr_task_failed";
    return { status: "failed", code: 502, error: "asr_task_failed", detail: reason.slice(0, 160) };
  }
  if (taskStatus === "SUCCEEDED") {
    const transcriptionUrl =
      pollData.output?.result?.transcription_url ||
      pollData.output?.results?.[0]?.transcription_url;
    if (!transcriptionUrl) {
      return { status: "failed", code: 502, error: "asr_missing_result_url" };
    }
    const txRes = await fetch(transcriptionUrl, {
      cache: "no-store",
      signal: AbortSignal.timeout(15_000)
    });
    if (!txRes.ok) {
      return { status: "failed", code: 502, error: "asr_result_fetch_failed" };
    }
    const txJson = await txRes.json();
    const parsed = parseDashScopeAsrTranscriptJson(txJson);
    return {
      status: "succeeded",
      cues: parsed.cues,
      durationSec: parsed.durationSec,
      model: input.model
    };
  }
  return { status: "running" };
}

async function runDashScopeFiletransJob(input: {
  apiKey: string;
  model: string;
  fileUrl: string;
  language: string;
  maxWaitMs: number;
}): Promise<
  | { ok: true; cues: AudioTranscriptCue[]; durationSec: number; model: string }
  | { ok: false; status: number; error: string; detail?: string }
> {
  const lang = normalizeLanguage(input.language);
  const isQwenFiletrans = input.model.startsWith("qwen");
  const body = isQwenFiletrans
    ? {
        model: input.model,
        input: { file_url: input.fileUrl },
        parameters: {
          enable_itn: false,
          enable_words: true,
          language: lang
        }
      }
    : {
        model: input.model,
        input: { file_urls: [input.fileUrl] },
        parameters: {
          language_hints: [lang]
        }
      };

  let submitRes: Response;
  try {
    submitRes = await meteredFetch(
      { provider: "dashscope", feature: "import_audio_asr", unit: "calls", units: 1 },
      DASHSCOPE_ASR_URL,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${input.apiKey}`,
          "Content-Type": "application/json",
          "X-DashScope-Async": "enable"
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(12_000)
      }
    );
  } catch (err) {
    return {
      ok: false,
      status: 504,
      error: "asr_submit_timeout",
      detail: err instanceof Error ? err.message : "timeout"
    };
  }

  const submitData = (await submitRes.json().catch(() => ({}))) as {
    output?: { task_id?: string };
    message?: string;
    code?: string;
  };
  const taskId = submitData.output?.task_id;
  if (!submitRes.ok || !taskId) {
    return {
      ok: false,
      status: 502,
      error: "asr_submit_failed",
      detail: submitData.message || submitData.code || String(submitRes.status)
    };
  }

  const deadline = Date.now() + input.maxWaitMs;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 900));
    let pollRes: Response;
    try {
      pollRes = await fetch(`${DASHSCOPE_TASKS_URL}/${encodeURIComponent(taskId)}`, {
        headers: { Authorization: `Bearer ${input.apiKey}` },
        cache: "no-store",
        signal: AbortSignal.timeout(10_000)
      });
    } catch {
      continue;
    }

    const pollData = (await pollRes.json().catch(() => ({}))) as {
      output?: {
        task_status?: string;
        message?: string;
        result?: { transcription_url?: string };
        results?: Array<{ transcription_url?: string; subtask_status?: string; message?: string }>;
      };
    };
    const taskStatus = pollData.output?.task_status;
    if (taskStatus === "FAILED") {
      const reason =
        pollData.output?.message ||
        pollData.output?.results?.[0]?.message ||
        "asr_task_failed";
      return { ok: false, status: 502, error: "asr_task_failed", detail: reason.slice(0, 160) };
    }
    if (taskStatus === "SUCCEEDED") {
      const transcriptionUrl =
        pollData.output?.result?.transcription_url ||
        pollData.output?.results?.[0]?.transcription_url;
      if (!transcriptionUrl) {
        return { ok: false, status: 502, error: "asr_missing_result_url" };
      }
      const txRes = await fetch(transcriptionUrl, {
        cache: "no-store",
        signal: AbortSignal.timeout(12_000)
      });
      if (!txRes.ok) {
        return { ok: false, status: 502, error: "asr_result_fetch_failed" };
      }
      const txJson = await txRes.json();
      const parsed = parseDashScopeAsrTranscriptJson(txJson);
      return {
        ok: true,
        cues: parsed.cues,
        durationSec: parsed.durationSec,
        model: input.model
      };
    }
  }

  return { ok: false, status: 504, error: "asr_poll_timeout" };
}

/**
 * 整轨高质量语音转写：优先 DashScope `qwen3-asr-flash-filetrans`（毫秒级声学时间戳 + 完整标点大小写），
 * 失败回退 `fun-asr`，随后由 DeepSeek 一次性结合上下文批量翻译成自然中文。
 */
export async function transcribeAudioUrlWithDashScopeAsr(input: {
  fileUrl: string;
  language: string;
  translate?: boolean;
}): Promise<
  | { ok: true; cues: AudioTranscriptCue[]; durationSec: number; engine: string }
  | { ok: false; status: number; error: string; detail?: string }
> {
  const apiKey = process.env.DASHSCOPE_API_KEY?.trim();
  if (!isConfiguredSecret(apiKey) || !apiKey) {
    return { ok: false, status: 503, error: "subtitle_ai_unconfigured" };
  }

  let asr = await runDashScopeFiletransJob({
    apiKey,
    model: FILETRANS_MODEL,
    fileUrl: input.fileUrl,
    language: input.language,
    maxWaitMs: 32_000
  });

  if ((!asr.ok || asr.cues.length === 0) && FILETRANS_MODEL !== "fun-asr") {
    const fallback = await runDashScopeFiletransJob({
      apiKey,
      model: "fun-asr",
      fileUrl: input.fileUrl,
      language: input.language,
      maxWaitMs: 22_000
    });
    if (fallback.ok && fallback.cues.length > 0) {
      asr = fallback;
    }
  }

  if (!asr.ok) {
    return asr;
  }

  const cues =
    input.translate === false
      ? asr.cues
      : await attachChineseTranslationsToCues(asr.cues, input.language);

  return {
    ok: true,
    cues,
    durationSec: asr.durationSec,
    engine: asr.model
  };
}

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
