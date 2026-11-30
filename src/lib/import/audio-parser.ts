// Timestamp: 2026-11-30 21:27
export type AudioTranscriptCue = {
  start: number;
  dur: number;
  text: string;
  zh?: string;
};

export const AUDIO_EXTENSION_TO_MIME: Record<string, string> = {
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".mp4": "audio/mp4",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".aac": "audio/aac",
  ".webm": "audio/webm"
};

export function inferAudioExtension(filename: string, mimeType = ""): string {
  const lowerName = filename.trim().toLowerCase();
  for (const ext of Object.keys(AUDIO_EXTENSION_TO_MIME)) {
    if (lowerName.endsWith(ext)) return ext;
  }
  const lowerMime = mimeType.trim().toLowerCase();
  if (lowerMime.includes("mp4") || lowerMime.includes("m4a")) return ".m4a";
  if (lowerMime.includes("wav")) return ".wav";
  if (lowerMime.includes("ogg")) return ".ogg";
  if (lowerMime.includes("aac")) return ".aac";
  if (lowerMime.includes("webm")) return ".webm";
  return ".mp3";
}

export function inferAudioMimeType(filename: string, mimeType = ""): string {
  const lowerMime = mimeType.trim().toLowerCase();
  if (lowerMime.startsWith("audio/")) {
    if (lowerMime === "audio/x-m4a") return "audio/mp4";
    if (lowerMime === "audio/mp3") return "audio/mpeg";
    return lowerMime;
  }
  const ext = inferAudioExtension(filename, mimeType);
  return AUDIO_EXTENSION_TO_MIME[ext] ?? "audio/mpeg";
}

export function isSupportedAudioFile(filename: string, mimeType = ""): boolean {
  const lowerName = filename.trim().toLowerCase();
  const lowerMime = mimeType.trim().toLowerCase();
  if (lowerMime.startsWith("audio/")) return true;
  return Object.keys(AUDIO_EXTENSION_TO_MIME).some((ext) => lowerName.endsWith(ext));
}

export function dashscopeFormatFromMime(mimeType: string, filename = ""): string {
  const ext = inferAudioExtension(filename, mimeType);
  if (ext === ".wav") return "wav";
  if (ext === ".m4a" || ext === ".mp4") return "mp4";
  if (ext === ".ogg") return "ogg";
  if (ext === ".aac") return "aac";
  return "mp3";
}

export function sanitizeTranscriptCues(raw: unknown): AudioTranscriptCue[] {
  if (!Array.isArray(raw)) return [];
  const cleaned: AudioTranscriptCue[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as { start?: unknown; dur?: unknown; text?: unknown; zh?: unknown };
    const start = Number(obj.start);
    const dur = Number(obj.dur);
    const text = typeof obj.text === "string" ? obj.text.replace(/\s+/g, " ").trim() : "";
    const zh = typeof obj.zh === "string" ? obj.zh.replace(/\s+/g, " ").trim() : "";
    if (!text || !Number.isFinite(start) || start < 0) continue;
    cleaned.push({
      start: Number(start.toFixed(2)),
      dur: Number((Number.isFinite(dur) && dur > 0 ? dur : 3).toFixed(2)),
      text,
      ...(zh ? { zh } : {})
    });
  }
  cleaned.sort((a, b) => a.start - b.start);
  for (let i = 0; i < cleaned.length - 1; i += 1) {
    const nextStart = cleaned[i + 1].start;
    if (cleaned[i].start + cleaned[i].dur > nextStart) {
      cleaned[i].dur = Number(Math.max(0.4, nextStart - cleaned[i].start).toFixed(2));
    }
  }
  return cleaned;
}

export function mergeTranscriptWindowCues(
  existing: AudioTranscriptCue[],
  incoming: AudioTranscriptCue[],
  windowStartSec: number,
  windowEndSec: number
): AudioTranscriptCue[] {
  const kept = existing.filter(
    (cue) => cue.start < windowStartSec - 0.5 || cue.start >= windowEndSec - 0.5
  );
  return sanitizeTranscriptCues([...kept, ...incoming]);
}

function parseTimestampToSec(raw: string): number | null {
  const cleaned = raw.trim().replace(",", ".");
  const parts = cleaned.split(":");
  if (parts.length === 3) {
    const h = Number(parts[0]);
    const m = Number(parts[1]);
    const s = Number(parts[2]);
    if (Number.isFinite(h) && Number.isFinite(m) && Number.isFinite(s)) {
      return h * 3600 + m * 60 + s;
    }
  } else if (parts.length === 2) {
    const m = Number(parts[0]);
    const s = Number(parts[1]);
    if (Number.isFinite(m) && Number.isFinite(s)) {
      return m * 60 + s;
    }
  }
  return null;
}

function parseSrtOrVtt(raw: string): AudioTranscriptCue[] {
  const normalized = raw.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/^WEBVTT[^\n]*\n+/i, "");
  const blocks = normalized.trim().split(/\n\s*\n/);
  const cues: AudioTranscriptCue[] = [];

  for (const block of blocks) {
    const lines = block
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    const timeIdx = lines.findIndex((line) => line.includes("-->"));
    if (timeIdx === -1) continue;

    const match = /([\d:,.]+)\s*-->\s*([\d:,.]+)/.exec(lines[timeIdx]);
    if (!match) continue;
    const start = parseTimestampToSec(match[1]);
    const end = parseTimestampToSec(match[2]);
    if (start === null || end === null) continue;

    const textLines = lines
      .slice(timeIdx + 1)
      .map((line) => line.replace(/<[^>]+>/g, "").trim())
      .filter(Boolean);
    if (textLines.length === 0) continue;

    let text = textLines.join(" ");
    let zh = "";
    if (
      textLines.length >= 2 &&
      /[\u4e00-\u9fff]/.test(textLines[textLines.length - 1]) &&
      !/[\u4e00-\u9fff]/.test(textLines[0])
    ) {
      zh = textLines[textLines.length - 1];
      text = textLines.slice(0, -1).join(" ");
    }

    cues.push({
      start: Number(Math.max(0, start).toFixed(2)),
      dur: Number(Math.max(0.5, end - start).toFixed(2)),
      text,
      ...(zh ? { zh } : {})
    });
  }

  return sanitizeTranscriptCues(cues);
}

function parseLrc(raw: string): AudioTranscriptCue[] {
  const lines = raw.replace(/^\uFEFF/, "").split(/\r?\n/);
  const parsed: Array<{ start: number; text: string }> = [];

  for (const line of lines) {
    const matches = Array.from(line.matchAll(/\[(\d{1,2}:\d{2}(?:[.:]\d{1,3})?)\]/g));
    if (matches.length === 0) continue;
    const text = line.replace(/\[[^\]]+\]/g, "").trim();
    if (!text) continue;
    for (const m of matches) {
      const sec = parseTimestampToSec(m[1]);
      if (sec !== null) {
        parsed.push({ start: sec, text });
      }
    }
  }

  parsed.sort((a, b) => a.start - b.start);
  const cues: AudioTranscriptCue[] = parsed.map((item, idx) => {
    const nextStart = parsed[idx + 1]?.start;
    const dur = nextStart && nextStart > item.start ? Math.min(15, nextStart - item.start) : 4;
    return {
      start: Number(item.start.toFixed(2)),
      dur: Number(Math.max(0.5, dur).toFixed(2)),
      text: item.text
    };
  });

  return sanitizeTranscriptCues(cues);
}

export function parseSubtitleText(raw: string, durationSec?: number | null): AudioTranscriptCue[] {
  const trimmed = raw.replace(/^\uFEFF/, "").trim();
  if (!trimmed) return [];

  if (trimmed.includes("-->")) {
    const srtCues = parseSrtOrVtt(trimmed);
    if (srtCues.length > 0) return srtCues;
  }

  if (/\[\d{1,2}:\d{2}(?:[.:]\d{1,3})?\]/.test(trimmed)) {
    const lrcCues = parseLrc(trimmed);
    if (lrcCues.length > 0) return lrcCues;
  }

  const rawLines = trimmed
    .split(/\r?\n+/)
    .flatMap((line) => {
      const clean = line.trim();
      if (!clean) return [];
      if (clean.length <= 140) return [clean];
      return clean
        .split(/(?<=[.!?\u3002\uff01\uff1f])\s+/)
        .map((s) => s.trim())
        .filter(Boolean);
    });

  if (rawLines.length === 0) return [];
  const totalSec = durationSec && durationSec > 0 ? durationSec : Math.max(15, rawLines.length * 4);
  const totalChars = rawLines.reduce((sum, s) => sum + Math.max(8, s.length), 0);

  let cursor = 0;
  const cues: AudioTranscriptCue[] = [];
  for (let i = 0; i < rawLines.length; i += 1) {
    const text = rawLines[i];
    const weight = Math.max(8, text.length);
    const dur =
      i === rawLines.length - 1
        ? Math.max(1.5, totalSec - cursor)
        : Math.max(1.2, (totalSec * weight) / totalChars);
    cues.push({
      start: Number(cursor.toFixed(2)),
      dur: Number(dur.toFixed(2)),
      text
    });
    cursor += dur;
  }

  return sanitizeTranscriptCues(cues);
}

type DashScopeAsrWord = {
  begin_time?: number;
  end_time?: number;
  text?: string;
  punctuation?: string;
};

type DashScopeAsrSentence = {
  begin_time?: number;
  end_time?: number;
  text?: string;
  words?: DashScopeAsrWord[];
};

type DashScopeAsrPayload = {
  properties?: {
    original_duration_in_milliseconds?: number;
  };
  transcripts?: Array<{
    channel_id?: number;
    content_duration_in_milliseconds?: number;
    sentences?: DashScopeAsrSentence[];
  }>;
};

function splitLongAsrSentenceByWords(sentence: DashScopeAsrSentence): AudioTranscriptCue[] | null {
  const words = Array.isArray(sentence.words) ? sentence.words : [];
  if (words.length < 6) return null;

  const chunks: Array<{ startMs: number; endMs: number; parts: string[] }> = [];
  let current: { startMs: number; endMs: number; parts: string[] } | null = null;

  for (const w of words) {
    const rawPiece = `${typeof w.text === "string" ? w.text : ""}${typeof w.punctuation === "string" ? w.punctuation : ""}`;
    if (!rawPiece.trim()) continue;
    const b = typeof w.begin_time === "number" && Number.isFinite(w.begin_time) ? w.begin_time : null;
    const e = typeof w.end_time === "number" && Number.isFinite(w.end_time) ? w.end_time : null;
    if (b === null || e === null) continue;

    if (!current) {
      current = { startMs: b, endMs: Math.max(b + 100, e), parts: [rawPiece] };
    } else {
      current.endMs = Math.max(current.endMs, e);
      current.parts.push(rawPiece);
    }

    const joined = current.parts.join("").replace(/\s+/g, " ").trim();
    const durMs = current.endMs - current.startMs;
    const endsSentence = /[.!?;。！？]$/.test(joined);
    const endsClause = /[,，:]$/.test(joined);

    if (endsSentence || (endsClause && (joined.length >= 90 || durMs >= 8000)) || joined.length >= 150) {
      chunks.push(current);
      current = null;
    }
  }

  if (current) {
    if (chunks.length > 0 && current.parts.join("").trim().length < 14) {
      const prev = chunks[chunks.length - 1];
      prev.endMs = Math.max(prev.endMs, current.endMs);
      prev.parts.push(...current.parts);
    } else {
      chunks.push(current);
    }
  }

  if (chunks.length <= 1) return null;

  return chunks
    .map((chunk) => ({
      start: Number((Math.max(0, chunk.startMs) / 1000).toFixed(2)),
      dur: Number(Math.max(0.4, (chunk.endMs - chunk.startMs) / 1000).toFixed(2)),
      text: chunk.parts.join("").replace(/\s+/g, " ").trim()
    }))
    .filter((c) => c.text.length > 0);
}

/**
 * 解析 DashScope 文件转写（qwen3-asr-flash-filetrans / fun-asr）JSON，
 * 保留真实毫秒级声学时间戳并按句切分。
 */
export function parseDashScopeAsrTranscriptJson(raw: unknown): {
  cues: AudioTranscriptCue[];
  durationSec: number;
} {
  if (!raw || typeof raw !== "object") {
    return { cues: [], durationSec: 0 };
  }
  const payload = raw as DashScopeAsrPayload;
  const transcripts = Array.isArray(payload.transcripts) ? payload.transcripts : [];
  const primary =
    transcripts.find((t) => t.channel_id === 0 && Array.isArray(t.sentences) && t.sentences.length > 0) ??
    transcripts.find((t) => Array.isArray(t.sentences) && t.sentences.length > 0);

  const sentences = primary?.sentences ?? [];
  const cues: AudioTranscriptCue[] = [];
  let maxEndMs = 0;

  for (const s of sentences) {
    const text = typeof s.text === "string" ? s.text.replace(/\s+/g, " ").trim() : "";
    if (!text) continue;
    const beginMs =
      typeof s.begin_time === "number" && Number.isFinite(s.begin_time) ? Math.max(0, s.begin_time) : 0;
    const endMs =
      typeof s.end_time === "number" && Number.isFinite(s.end_time) && s.end_time > beginMs
        ? s.end_time
        : beginMs + Math.max(1200, Math.round((text.length / 13) * 1000));
    if (endMs > maxEndMs) maxEndMs = endMs;

    const durSec = (endMs - beginMs) / 1000;
    if (text.length > 130 || durSec > 11) {
      const split = splitLongAsrSentenceByWords(s);
      if (split && split.length > 1) {
        cues.push(...split);
        continue;
      }
    }

    cues.push({
      start: Number((beginMs / 1000).toFixed(2)),
      dur: Number(Math.max(0.4, durSec).toFixed(2)),
      text
    });
  }

  const propMs = payload.properties?.original_duration_in_milliseconds;
  const durationSec =
    typeof propMs === "number" && Number.isFinite(propMs) && propMs > 0
      ? Math.round(propMs / 1000)
      : maxEndMs > 0
        ? Math.ceil(maxEndMs / 1000)
        : 0;

  return {
    cues: sanitizeTranscriptCues(cues),
    durationSec
  };
}
