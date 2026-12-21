// Timestamp: 2026-12-01 20:54
"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  FileText,
  FolderOpen,
  Headphones,
  Loader2,
  Pause,
  Pencil,
  Play,
  Repeat,
  RotateCcw,
  RotateCw,
  Sparkles,
  Upload,
  X
} from "lucide-react";
import { AudioWaterWave } from "@/app/components/AudioWaterWave";
import { LookupCard } from "@/app/watch/LookupCard";
import { parseSubtitleText, type AudioTranscriptCue } from "@/lib/import/audio-parser";

type SiblingTrack = {
  id: string;
  title: string;
  folder: string | null;
  durationSec: number | null;
  unitCount: number;
};

type DisplayMode = "blind" | "target" | "bilingual";
type HighlightStatus = "course" | "saved" | "unknown";

type AudioIntensivePlayerProps = {
  documentId: string;
  title: string;
  folder: string | null;
  language: string;
  durationSec: number | null;
  lastPosition: string;
  initialTranscript: AudioTranscriptCue[];
  siblings: SiblingTrack[];
  customAudioSrc?: string;
  siblingHrefPrefix?: string;
  onSaveLocalProgress?: (sec: number, dur?: number) => void;
  onSaveLocalTranscript?: (cues: AudioTranscriptCue[], durationSec?: number) => void;
  onGenerateLocalAiSubtitles?: (
    force: boolean,
    callbacks?: {
      onProgress?: (text: string) => void;
      onPartialCues?: (cues: AudioTranscriptCue[]) => void;
    }
  ) => Promise<{
    cues?: AudioTranscriptCue[];
    durationSec?: number;
    chargedCredits?: number;
    error?: string;
  }>;
};

const PLAYBACK_RATES = [0.75, 0.85, 1.0, 1.25] as const;

function formatClock(sec: number) {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

function parseSavedAudioSec(lastPosition: string): number {
  const match = /^audio:(\d+(?:\.\d+)?)$/.exec(lastPosition || "");
  return match ? Math.max(0, Number(match[1])) : 0;
}

function normalizeToken(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/^[^a-z\u00e1\u00e9\u00ed\u00f3\u00fa\u00f1\u00fc]+|[^a-z\u00e1\u00e9\u00ed\u00f3\u00fa\u00f1\u00fc]+$/gi, "")
    .trim();
}

function tokenizeLine(text: string): string[] {
  return text.match(/\S+|\s+/g) ?? [];
}

function findActiveCueIndex(cues: AudioTranscriptCue[], timeSec: number): number {
  if (cues.length === 0) return -1;
  // 1. Strict interval match: currently inside [start, end)
  for (let i = 0; i < cues.length; i += 1) {
    const start = cues[i].start;
    const end = start + Math.max(0.2, cues[i].dur);
    if (timeSec >= start && timeSec < end) {
      return i;
    }
  }
  // 2. Silent gap between sentences: stay on the sentence that just finished, never jump early
  for (let i = cues.length - 1; i >= 0; i -= 1) {
    if (timeSec >= cues[i].start + Math.max(0.2, cues[i].dur)) {
      return i;
    }
  }
  return -1;
}

export function AudioIntensivePlayer({
  documentId,
  title,
  folder,
  language,
  durationSec: initialDurationSec,
  lastPosition,
  initialTranscript,
  siblings,
  customAudioSrc,
  siblingHrefPrefix = "/import/",
  onSaveLocalProgress,
  onSaveLocalTranscript,
  onGenerateLocalAiSubtitles
}: AudioIntensivePlayerProps) {
  const [waveEnabled, setWaveEnabled] = useState(true);
  const [waveRippleTick, setWaveRippleTick] = useState(0);
  const [waveRippleOrigin, setWaveRippleOrigin] = useState(0.5);

  const router = useRouter();
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const cueRefs = useRef<Record<number, HTMLDivElement | null>>({});
  const resumedRef = useRef(false);
  const lastSavedSecRef = useRef(parseSavedAudioSec(lastPosition));
  const subtitleFileRef = useRef<HTMLInputElement | null>(null);

  const [cues, setCues] = useState<AudioTranscriptCue[]>(initialTranscript);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(() => parseSavedAudioSec(lastPosition));
  const [duration, setDuration] = useState(initialDurationSec ?? 0);
  const [rate, setRate] = useState<number>(1.0);
  const [subtitleOffsetSec, setSubtitleOffsetSec] = useState(0);
  const [displayMode, setDisplayMode] = useState<DisplayMode>("bilingual");
  const [loopActiveCue, setLoopActiveCue] = useState(false);
  const [loopIndex, setLoopIndex] = useState<number | null>(null);
  const [peekedIndexes, setPeekedIndexes] = useState<Record<number, boolean>>({});
  const [audioError, setAudioError] = useState("");

  // AI subtitle generation state
  const [generating, setGenerating] = useState(false);
  const [genProgressText, setGenProgressText] = useState("");
  const [genError, setGenError] = useState("");
  const abortGenRef = useRef(false);

  // Import / edit subtitles modal
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");
  const [translateMissing, setTranslateMissing] = useState(true);
  const [savingImport, setSavingImport] = useState(false);
  const [importError, setImportError] = useState("");
  const [editingCueIndex, setEditingCueIndex] = useState<number | null>(null);
  const [editDraftText, setEditDraftText] = useState("");
  const [editDraftZh, setEditDraftZh] = useState("");

  // Lookup card & vocab highlights
  const [highlights, setHighlights] = useState<Record<string, HighlightStatus>>({});
  const [activeLookup, setActiveLookup] = useState<{
    form: string;
    originalSentence: string;
    translatedSentence: string;
    cueStart: number;
  } | null>(null);

  const currentSiblingIdx = useMemo(
    () => siblings.findIndex((item) => item.id === documentId),
    [siblings, documentId]
  );
  const prevTrack = currentSiblingIdx > 0 ? siblings[currentSiblingIdx - 1] : null;
  const nextTrack =
    currentSiblingIdx >= 0 && currentSiblingIdx < siblings.length - 1
      ? siblings[currentSiblingIdx + 1]
      : null;

  const activeCueIndex = useMemo(
    () => findActiveCueIndex(cues, currentTime + subtitleOffsetSec),
    [cues, currentTime, subtitleOffsetSec]
  );

  // Persist audio playback progress periodically
  const saveProgress = useCallback(
    (sec: number, dur?: number) => {
      const rounded = Math.max(0, Math.floor(sec));
      if (Math.abs(rounded - lastSavedSecRef.current) < 4 && !dur) return;
      lastSavedSecRef.current = rounded;
      if (onSaveLocalProgress) {
        onSaveLocalProgress(rounded, dur);
        return;
      }
      void fetch(`/api/import/${documentId}/progress`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lastPosition: `audio:${rounded}`,
          ...(dur && dur > 0 ? { durationSec: Math.round(dur) } : {})
        })
      });
    },
    [documentId, onSaveLocalProgress]
  );

  // Fetch vocab highlights for words appearing in transcript
  const loadHighlights = useCallback(async (targetCues: AudioTranscriptCue[]) => {
    if (targetCues.length === 0) return;
    const uniqueWords = Array.from(
      new Set(
        targetCues
          .flatMap((c) => tokenizeLine(c.text))
          .map((t) => normalizeToken(t))
          .filter((w) => w.length >= 2)
      )
    ).slice(0, 260);
    if (uniqueWords.length === 0) return;
    try {
      const res = await fetch("/api/vocab/highlight", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ words: uniqueWords })
      });
      if (!res.ok) return;
      const data = (await res.json()) as {
        items?: Array<{ word?: string; status?: HighlightStatus }>;
      };
      const map: Record<string, HighlightStatus> = {};
      for (const item of data.items ?? []) {
        if (item.word && item.status) {
          map[normalizeToken(item.word)] = item.status;
        }
      }
      setHighlights(map);
    } catch {
      // ignore highlight failure
    }
  }, []);

  useEffect(() => {
    void loadHighlights(cues);
  }, [cues, loadHighlights]);

  // Apply playback rate
  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.playbackRate = rate;
    }
  }, [rate]);

  // Keep active cue scrolled softly into view
  useEffect(() => {
    if (activeCueIndex < 0) return;
    const node = cueRefs.current[activeCueIndex];
    if (node) {
      node.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }, [activeCueIndex]);

  const togglePlay = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) {
      void audio.play().catch(() => setAudioError("音频播放失败，请稍后重试。"));
    } else {
      audio.pause();
    }
  }, []);

  const seekTo = useCallback(
    (sec: number, autoPlay = false) => {
      const audio = audioRef.current;
      if (!audio) return;
      const clamped = Math.max(0, duration > 0 ? Math.min(duration, sec) : sec);
      audio.currentTime = clamped;
      setCurrentTime(clamped);
      if (autoPlay && audio.paused) {
        void audio.play().catch(() => undefined);
      }
    },
    [duration]
  );

  const jumpBy = useCallback(
    (delta: number) => {
      const audio = audioRef.current;
      if (!audio) return;
      seekTo(audio.currentTime + delta);
    },
    [seekTo]
  );

  const jumpToCue = useCallback(
    (index: number) => {
      const cue = cues[index];
      if (!cue) return;
      if (loopActiveCue) setLoopIndex(index);
      seekTo(cue.start, true);
    },
    [cues, loopActiveCue, seekTo]
  );

  const toggleLoop = useCallback(() => {
    setLoopActiveCue((prev) => {
      const next = !prev;
      if (next) {
        setLoopIndex(activeCueIndex >= 0 ? activeCueIndex : cues.length > 0 ? 0 : null);
      } else {
        setLoopIndex(null);
      }
      return next;
    });
  }, [activeCueIndex, cues.length]);

  // Keyboard shortcuts: Space play/pause, Left/Right prev/next cue, R replay cue, L loop, B blind mode
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const tag = (event.target as HTMLElement | null)?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select") return;
      if (importOpen || editingCueIndex !== null) return;

      if (event.code === "Space") {
        event.preventDefault();
        togglePlay();
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        if (cues.length > 0) {
          jumpToCue(Math.max(0, (activeCueIndex >= 0 ? activeCueIndex : 0) - 1));
        } else {
          jumpBy(-5);
        }
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        if (cues.length > 0) {
          jumpToCue(Math.min(cues.length - 1, (activeCueIndex >= 0 ? activeCueIndex : -1) + 1));
        } else {
          jumpBy(5);
        }
      } else if (event.key.toLowerCase() === "r") {
        event.preventDefault();
        if (activeCueIndex >= 0 && cues[activeCueIndex]) {
          seekTo(cues[activeCueIndex].start, true);
        } else {
          jumpBy(-5);
        }
      } else if (event.key.toLowerCase() === "l") {
        event.preventDefault();
        toggleLoop();
      } else if (event.key.toLowerCase() === "b") {
        event.preventDefault();
        setDisplayMode((prev) => (prev === "blind" ? "bilingual" : "blind"));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeCueIndex, cues, editingCueIndex, importOpen, jumpBy, jumpToCue, seekTo, toggleLoop, togglePlay]);

  // Incremental 30s AI transcription (persisted slice-by-slice to DB!)
  const startAiTranscription = useCallback(
    async (force = false) => {
      if (generating) return;
      setGenerating(true);
      setGenError("");
      abortGenRef.current = false;

      const totalSec = duration > 0 ? Math.round(duration) : 0;
      let startSec = 0;
      let totalCharged = 0;

      try {
        if (onGenerateLocalAiSubtitles) {
          setGenProgressText("正在准备上传本地音频（不占云端空间）…");
          const localRes = await onGenerateLocalAiSubtitles(force, {
            onProgress: (text) => setGenProgressText(text),
            onPartialCues: (partial) => setCues(partial),
          });
          if (localRes.error) {
            setGenError(localRes.error);
          } else if (Array.isArray(localRes.cues) && localRes.cues.length > 0) {
            setCues(localRes.cues);
            if (typeof localRes.chargedCredits === "number" && localRes.chargedCredits > 0) {
              totalCharged += localRes.chargedCredits;
            }
          } else {
            setGenError("未识别出有效语音，请重试或手动导入字幕。");
          }
          return;
        }

        while (!abortGenRef.current) {
          setGenProgressText(
            startSec === 0
              ? "正在高精度语音识别与双语对齐（整轨约 5–10 秒）…"
              : totalSec > 0
                ? `正在识别 ${formatClock(startSec)} / ${formatClock(totalSec)}…`
                : `正在识别第 ${Math.floor(startSec / 30) + 1} 段…`
          );

          const res = await fetch(`/api/import/${documentId}/subtitles`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              startSec,
              durationSec: totalSec || undefined,
              force
            })
          });
          const data = (await res.json()) as {
            cues?: AudioTranscriptCue[];
            nextStartSec?: number | null;
            done?: boolean;
            chargedCredits?: number;
            error?: string | { code?: string; message?: string };
          };
          if (!res.ok) {
            const errCode = typeof data.error === "string" ? data.error : data.error?.code;
            const errMsg = typeof data.error === "object" ? data.error?.message : undefined;
            if (res.status === 402 || errCode === "INSUFFICIENT_CREDITS") {
              setGenError(errMsg || "配额不足，已识别的部分已自动保存，请充值或等待下月刷新。");
            } else if (errCode === "subtitle_ai_unconfigured") {
              setGenError("服务端未配置 DashScope 密钥，暂无法自动转写。");
            } else {
              setGenError(errMsg || "转写中断，已识别的部分已自动保存，你可以点击继续。");
            }
            break;
          }
          if (typeof data.chargedCredits === "number" && data.chargedCredits > 0) {
            totalCharged += data.chargedCredits;
          }
          if (Array.isArray(data.cues)) {
            setCues(data.cues);
          }
          if (data.done || typeof data.nextStartSec !== "number") {
            break;
          }
          startSec = data.nextStartSec;
          if (startSec > 3600) break;
        }
      } catch {
        setGenError("网络中断，已识别的句子已保存，可再次点击继续。");
      } finally {
        setGenerating(false);
        setGenProgressText("");
        if (totalCharged > 0) {
          router.refresh();
        }
      }
    },
    [documentId, duration, generating, onGenerateLocalAiSubtitles, router]
  );

  const handleImportSubtitles = async () => {
    if (!importText.trim()) {
      setImportError("请粘贴 .srt / .vtt / .lrc 或原文文本，或选择本地字幕文件。");
      return;
    }
    setSavingImport(true);
    setImportError("");
    try {
      if (onSaveLocalTranscript) {
        const parsed = parseSubtitleText(importText, duration > 0 ? Math.round(duration) : undefined);
        if (parsed.length === 0) {
          setImportError("未解析出有效字幕，请检查格式。");
          return;
        }
        setCues(parsed);
        onSaveLocalTranscript(parsed, duration > 0 ? Math.round(duration) : undefined);
        setImportOpen(false);
        setImportText("");
        return;
      }
      const res = await fetch(`/api/import/${documentId}/subtitles`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          rawText: importText,
          durationSec: duration > 0 ? Math.round(duration) : undefined,
          translateMissing
        })
      });
      const data = (await res.json()) as { cues?: AudioTranscriptCue[]; error?: string };
      if (!res.ok || !Array.isArray(data.cues)) {
        setImportError(data.error ?? "解析字幕失败，请检查格式。");
        return;
      }
      setCues(data.cues);
      setImportOpen(false);
      setImportText("");
    } catch {
      setImportError("保存失败，请稍后重试。");
    } finally {
      setSavingImport(false);
    }
  };

  const saveCueEdit = async () => {
    if (editingCueIndex === null || !editDraftText.trim()) return;
    const nextCues = cues.map((cue, idx) =>
      idx === editingCueIndex
        ? {
            ...cue,
            text: editDraftText.trim(),
            ...(editDraftZh.trim() ? { zh: editDraftZh.trim() } : { zh: undefined })
          }
        : cue
    );
    setCues(nextCues);
    setEditingCueIndex(null);
    if (onSaveLocalTranscript) {
      onSaveLocalTranscript(nextCues, duration > 0 ? Math.round(duration) : undefined);
      return;
    }
    await fetch(`/api/import/${documentId}/subtitles`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cues: nextCues })
    });
  };

  return (
    <div className="min-h-screen bg-app pb-24 text-zinc-900">
      {/* Top sticky header */}
      <header className="sticky top-0 z-30 border-b border-zinc-200/80 bg-white/90 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-4xl items-center justify-between gap-3 px-4">
          <div className="flex min-w-0 items-center gap-2">
            <Link
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-zinc-600 transition hover:bg-zinc-100"
              href="/import/library"
              aria-label="返回导入库"
            >
              <ChevronLeft className="h-5 w-5" aria-hidden />
            </Link>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                {folder ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-brand-50 px-2 py-0.5 text-[11px] font-semibold text-brand-700">
                    <FolderOpen className="h-3 w-3" aria-hidden />
                    {folder}
                  </span>
                ) : null}
                <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] font-semibold uppercase text-zinc-500">
                  {language}
                </span>
              </div>
              <h1 className="truncate text-sm font-bold text-zinc-900">{title}</h1>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {prevTrack ? (
              <Link
                className="hidden h-9 items-center gap-1 rounded-full border border-zinc-200 bg-white px-3 text-xs font-semibold text-zinc-700 transition hover:border-brand-300 sm:inline-flex"
                href={`${siblingHrefPrefix}${prevTrack.id}`}
                title={prevTrack.title}
              >
                <ChevronLeft className="h-3.5 w-3.5" aria-hidden />
                上一曲
              </Link>
            ) : null}
            {nextTrack ? (
              <Link
                className="hidden h-9 items-center gap-1 rounded-full border border-zinc-200 bg-white px-3 text-xs font-semibold text-zinc-700 transition hover:border-brand-300 sm:inline-flex"
                href={`${siblingHrefPrefix}${nextTrack.id}`}
                title={nextTrack.title}
              >
                下一曲
                <ChevronRight className="h-3.5 w-3.5" aria-hidden />
              </Link>
            ) : null}
            <button
              className="inline-flex h-9 items-center gap-1.5 rounded-full border border-zinc-200 bg-white px-3 text-xs font-semibold text-zinc-700 transition hover:border-brand-300"
              onClick={() => setImportOpen(true)}
              type="button"
            >
              <Upload className="h-3.5 w-3.5 text-brand-600" aria-hidden />
              导入字幕
            </button>
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-4xl px-4 pt-5">
        {/* Audio Player Stage */}
        <section className="rounded-3xl border border-zinc-200 bg-white p-5 shadow-card dark:border-zinc-800 dark:bg-zinc-900">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-[11px] font-semibold tracking-wide text-zinc-500 dark:text-zinc-400">
              {loopActiveCue
                ? "单句循环中"
                : displayMode === "blind"
                  ? "盲听专注模式"
                  : displayMode === "target"
                    ? "仅原文精听"
                    : "双语声波精听"}
            </span>
            <button
              className="rounded-full border border-zinc-200 bg-zinc-50 px-2.5 py-0.5 text-[11px] font-semibold text-zinc-600 transition hover:border-brand-300 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
              onClick={() => setWaveEnabled((v) => !v)}
              type="button"
            >
              {waveEnabled ? "关闭水波" : "开启水波"}
            </button>
          </div>
          <AudioWaterWave
            enabled={waveEnabled}
            mode={loopActiveCue ? "loop" : displayMode}
            playing={playing}
            rippleOriginU={waveRippleOrigin}
            rippleTrigger={waveRippleTick}
          />
          <audio
            ref={audioRef}
            preload="metadata"
            src={customAudioSrc || `/api/import/${documentId}/file`}
            onLoadedMetadata={(event) => {
              const audio = event.currentTarget;
              const d = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
              if (d > 0) {
                setDuration(d);
                if (!initialDurationSec) {
                  saveProgress(audio.currentTime, d);
                }
              }
              const saved = parseSavedAudioSec(lastPosition);
              if (!resumedRef.current && saved > 2 && (d === 0 || saved < d - 2)) {
                resumedRef.current = true;
                audio.currentTime = saved;
                setCurrentTime(saved);
              }
              audio.playbackRate = rate;
            }}
            onPlay={() => {
              setPlaying(true);
              setAudioError("");
              setWaveRippleOrigin(0.5);
              setWaveRippleTick((n) => n + 1);
            }}
            onPause={() => {
              setPlaying(false);
              if (audioRef.current) saveProgress(audioRef.current.currentTime);
            }}
            onEnded={() => {
              setPlaying(false);
              saveProgress(0);
            }}
            onError={() => setAudioError("音频流加载失败，请刷新重试。")}
            onTimeUpdate={(event) => {
              const audio = event.currentTarget;
              const t = audio.currentTime;
              setCurrentTime(t);
              saveProgress(t);

              if (loopActiveCue && loopIndex !== null && cues[loopIndex]) {
                const target = cues[loopIndex];
                const end = target.start + Math.max(0.6, target.dur);
                if (t >= end) {
                  audio.currentTime = target.start;
                  setCurrentTime(target.start);
                }
              }
            }}
          />

          {/* Scrubber */}
          <div className="flex items-center gap-3">
            <span className="w-10 text-right font-mono text-xs font-semibold text-brand-700">
              {formatClock(currentTime)}
            </span>
            <input
              aria-label="播放进度"
              className="h-2 flex-1 cursor-pointer accent-brand-500"
              max={duration > 0 ? duration : 100}
              min={0}
              step={0.1}
              type="range"
              value={Math.min(currentTime, duration > 0 ? duration : 100)}
              onChange={(event) => seekTo(Number(event.currentTarget.value))}
            />
            <span className="w-10 font-mono text-xs font-medium text-zinc-400">
              {formatClock(duration)}
            </span>
          </div>

          {audioError ? (
            <p className="mt-2 text-center text-xs font-medium text-red-500">{audioError}</p>
          ) : null}

          {/* Transport + Intensive Controls */}
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <button
                aria-label="快退 5 秒"
                className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-zinc-200 bg-zinc-50 text-zinc-700 transition hover:border-brand-300"
                onClick={() => jumpBy(-5)}
                type="button"
              >
                <RotateCcw className="h-4 w-4" aria-hidden />
              </button>
              <button
                aria-label={playing ? "暂停" : "播放"}
                className="inline-flex h-12 w-12 items-center justify-center rounded-full bg-brand-500 text-white shadow-md transition hover:bg-brand-600 active:scale-95"
                onClick={togglePlay}
                type="button"
              >
                {playing ? <Pause className="h-5 w-5" aria-hidden /> : <Play className="ml-0.5 h-5 w-5" aria-hidden />}
              </button>
              <button
                aria-label="快进 5 秒"
                className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-zinc-200 bg-zinc-50 text-zinc-700 transition hover:border-brand-300"
                onClick={() => jumpBy(5)}
                type="button"
              >
                <RotateCw className="h-4 w-4" aria-hidden />
              </button>
              <button
                className="inline-flex h-9 items-center justify-center rounded-full border border-zinc-200 bg-zinc-50 px-3 text-xs font-bold text-zinc-700 transition hover:border-brand-300"
                onClick={() => {
                  const idx = PLAYBACK_RATES.indexOf(rate as (typeof PLAYBACK_RATES)[number]);
                  setRate(PLAYBACK_RATES[(idx + 1) % PLAYBACK_RATES.length]);
                }}
                type="button"
              >
                {rate}x
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {/* 盲听 / 仅原文 / 双语 三态切换 */}
              <div className="inline-flex rounded-full bg-zinc-100 p-0.5 text-xs font-semibold">
                {(
                  [
                    { key: "blind", label: "盲听" },
                    { key: "target", label: "仅原文" },
                    { key: "bilingual", label: "双语" }
                  ] as const
                ).map((item) => (
                  <button
                    className={`rounded-full px-3 py-1.5 transition ${
                      displayMode === item.key
                        ? "bg-white text-brand-700 shadow-sm"
                        : "text-zinc-500 hover:text-zinc-800"
                    }`}
                    key={item.key}
                    onClick={() => {
                      setDisplayMode(item.key);
                      if (item.key !== "blind") setPeekedIndexes({});
                    }}
                    type="button"
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              {/* 单句循环 */}
              <button
                className={`inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-xs font-semibold transition ${
                  loopActiveCue
                    ? "bg-brand-500 text-white shadow-sm"
                    : "border border-zinc-200 bg-white text-zinc-700 hover:border-brand-300"
                }`}
                onClick={toggleLoop}
                type="button"
              >
                <Repeat className="h-3.5 w-3.5" aria-hidden />
                {loopActiveCue ? "循环本句中" : "单句循环"}
              </button>

              {/* 字幕时间微调（应对 VBR 偏移或片头静音） */}
              <div className="inline-flex items-center rounded-full border border-zinc-200 bg-white p-0.5 text-[11px] font-semibold text-zinc-600">
                <button
                  className="rounded-full px-2 py-1 hover:bg-zinc-100"
                  onClick={() => setSubtitleOffsetSec((v) => Number((v - 0.5).toFixed(1)))}
                  title="字幕提前出现时点此延后匹配"
                  type="button"
                >
                  -0.5s
                </button>
                <button
                  className="px-1.5 py-1 text-zinc-500 hover:text-zinc-900"
                  onClick={() => setSubtitleOffsetSec(0)}
                  title="重置字幕时间偏移"
                  type="button"
                >
                  {subtitleOffsetSec === 0
                    ? "对齐"
                    : `${subtitleOffsetSec > 0 ? "+" : ""}${subtitleOffsetSec.toFixed(1)}s`}
                </button>
                <button
                  className="rounded-full px-2 py-1 hover:bg-zinc-100"
                  onClick={() => setSubtitleOffsetSec((v) => Number((v + 0.5).toFixed(1)))}
                  title="字幕偏慢时点此提前匹配"
                  type="button"
                >
                  +0.5s
                </button>
              </div>
            </div>
          </div>

          <p className="mt-3 hidden text-[11px] text-zinc-400 md:block">
            快捷键：空格 播放/暂停 · ← / → 切句 · R 重播本句 · L 单句循环 · B 盲听切换
          </p>
        </section>

        {/* Subtitle / Transcript Area */}
        <section className="mt-5">
          {generating ? (
            <div className="mb-4 flex items-center justify-between gap-3 rounded-2xl border border-brand-200 bg-brand-50/70 px-4 py-3 text-sm text-brand-800">
              <div className="flex items-center gap-2 font-medium">
                <Loader2 className="h-4 w-4 animate-spin text-brand-600" aria-hidden />
                <span>{genProgressText || "正在 AI 双语转写…"}</span>
              </div>
              <button
                className="rounded-full bg-white px-3 py-1 text-xs font-semibold text-zinc-600 hover:text-zinc-900"
                onClick={() => {
                  abortGenRef.current = true;
                }}
                type="button"
              >
                暂停
              </button>
            </div>
          ) : null}

          {genError ? (
            <div className="mb-4 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-600">
              {genError}
            </div>
          ) : null}

          {cues.length === 0 ? (
            <div className="rounded-3xl border border-dashed border-zinc-200 bg-white p-8 text-center shadow-card">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-brand-50 text-brand-600">
                <Headphones className="h-6 w-6" aria-hidden />
              </div>
              <h2 className="mt-4 text-base font-bold text-zinc-900">还没有字幕文稿</h2>
              <p className="mx-auto mt-1.5 max-w-md text-sm leading-6 text-zinc-500">
                可以用 AI 自动生成西中双语时间轴（按时长计费 0.5 配额/分钟，生成后永久保存、Web 和手机同步秒开不重复扣费），或者免费导入现成的 .srt / .vtt / 原文文本。
              </p>
              <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
                <button
                  className="inline-flex h-11 items-center gap-2 rounded-full bg-brand-500 px-5 text-sm font-semibold text-white shadow-sm transition hover:bg-brand-600 disabled:opacity-60"
                  disabled={generating}
                  onClick={() => void startAiTranscription(false)}
                  type="button"
                >
                  <Sparkles className="h-4 w-4" aria-hidden />
                  AI 生成双语字幕
                </button>
                <button
                  className="inline-flex h-11 items-center gap-2 rounded-full border border-zinc-200 bg-white px-5 text-sm font-semibold text-zinc-700 transition hover:border-brand-300"
                  onClick={() => setImportOpen(true)}
                  type="button"
                >
                  <FileText className="h-4 w-4 text-brand-600" aria-hidden />
                  导入 .srt / 原文
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 px-1">
                <span className="text-xs font-semibold text-zinc-500">
                  共 {cues.length} 句 · 点击句子跳转，点击单词查词收藏
                </span>
                <div className="flex items-center gap-3">
                  <button
                    className="inline-flex items-center gap-1 text-xs font-semibold text-zinc-500 hover:text-zinc-800 disabled:opacity-50"
                    disabled={generating}
                    onClick={() => void startAiTranscription(true)}
                    type="button"
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden />
                    重新 AI 识别
                  </button>
                  <button
                    className="inline-flex items-center gap-1 text-xs font-semibold text-brand-600 hover:text-brand-700 disabled:opacity-50"
                    disabled={generating}
                    onClick={() => void startAiTranscription(false)}
                    type="button"
                  >
                    <Sparkles className="h-3.5 w-3.5" aria-hidden />
                    继续补全剩余片段
                  </button>
                </div>
              </div>

              {cues.map((cue, idx) => {
                const isActive = idx === activeCueIndex;
                const isLooped = loopActiveCue && idx === loopIndex;
                const isMasked = displayMode === "blind" && !peekedIndexes[idx];
                const tokens = tokenizeLine(cue.text);

                return (
                  <div
                    ref={(node) => {
                      cueRefs.current[idx] = node;
                    }}
                    className={`group rounded-2xl border p-4 transition ${
                      isActive
                        ? "border-brand-300 bg-brand-50/50 shadow-sm"
                        : "border-zinc-200/80 bg-white hover:border-zinc-300"
                    }`}
                    key={`${idx}-${cue.start}`}
                  >
                    <div className="flex items-start gap-3">
                      <button
                        className={`mt-0.5 shrink-0 rounded-full px-2.5 py-1 font-mono text-[11px] font-bold transition ${
                          isActive
                            ? "bg-brand-500 text-white"
                            : "bg-zinc-100 text-zinc-500 hover:bg-brand-100 hover:text-brand-700"
                        }`}
                        onClick={() => jumpToCue(idx)}
                        type="button"
                      >
                        {formatClock(cue.start)}
                      </button>

                      <div className="min-w-0 flex-1">
                        {editingCueIndex === idx ? (
                          <div className="space-y-2">
                            <textarea
                              className="w-full rounded-xl border border-brand-300 bg-white px-3 py-2 text-sm text-zinc-900 outline-none"
                              rows={2}
                              value={editDraftText}
                              onChange={(event) => setEditDraftText(event.target.value)}
                            />
                            <input
                              className="w-full rounded-xl border border-zinc-200 bg-white px-3 py-1.5 text-xs text-zinc-700 outline-none"
                              placeholder="中文翻译（选填）"
                              type="text"
                              value={editDraftZh}
                              onChange={(event) => setEditDraftZh(event.target.value)}
                            />
                            <div className="flex gap-2">
                              <button
                                className="rounded-full bg-brand-500 px-3 py-1 text-xs font-semibold text-white"
                                onClick={() => void saveCueEdit()}
                                type="button"
                              >
                                保存修改
                              </button>
                              <button
                                className="rounded-full bg-zinc-100 px-3 py-1 text-xs font-semibold text-zinc-600"
                                onClick={() => setEditingCueIndex(null)}
                                type="button"
                              >
                                取消
                              </button>
                            </div>
                          </div>
                        ) : isMasked ? (
                          <button
                            className="flex w-full items-center gap-2 rounded-xl bg-zinc-100/80 px-3 py-2.5 text-left text-sm text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-600"
                            onClick={() =>
                              setPeekedIndexes((prev) => ({ ...prev, [idx]: true }))
                            }
                            type="button"
                          >
                            <Eye className="h-4 w-4 shrink-0" aria-hidden />
                            <span>盲听遮罩中 · 点击偷看本句原文</span>
                          </button>
                        ) : (
                          <>
                            <p className="text-[16px] font-medium leading-7 text-zinc-900">
                              {tokens.map((tok, tIdx) => {
                                if (/^\s+$/.test(tok)) return <span key={tIdx}>{tok}</span>;
                                const norm = normalizeToken(tok);
                                const status = norm ? highlights[norm] : undefined;
                                const hlClass =
                                  status === "saved"
                                    ? "bg-sky-100 text-sky-900"
                                    : status === "course"
                                      ? "bg-brand-100 text-brand-900"
                                      : "hover:bg-brand-50 hover:text-brand-700";
                                return (
                                  <button
                                    className={`rounded px-0.5 transition ${hlClass}`}
                                    key={tIdx}
                                    onClick={() => {
                                      if (!norm) return;
                                      audioRef.current?.pause();
                                      setActiveLookup({
                                        form: norm,
                                        originalSentence: cue.text,
                                        translatedSentence: cue.zh ?? "",
                                        cueStart: cue.start
                                      });
                                    }}
                                    type="button"
                                  >
                                    {tok}
                                  </button>
                                );
                              })}
                            </p>
                            {displayMode === "bilingual" && cue.zh ? (
                              <p className="mt-1 text-sm leading-6 text-zinc-500">{cue.zh}</p>
                            ) : null}
                          </>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-1 opacity-80 sm:opacity-0 sm:group-hover:opacity-100">
                        {displayMode === "blind" && peekedIndexes[idx] ? (
                          <button
                            aria-label="重新遮罩"
                            className="inline-flex h-8 w-8 items-center justify-center rounded-full text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700"
                            onClick={() =>
                              setPeekedIndexes((prev) => ({ ...prev, [idx]: false }))
                            }
                            type="button"
                          >
                            <EyeOff className="h-3.5 w-3.5" aria-hidden />
                          </button>
                        ) : null}
                        <button
                          aria-label="循环本句"
                          className={`inline-flex h-8 w-8 items-center justify-center rounded-full transition ${
                            isLooped
                              ? "bg-brand-500 text-white"
                              : "text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700"
                          }`}
                          onClick={() => {
                            if (isLooped) {
                              setLoopActiveCue(false);
                              setLoopIndex(null);
                            } else {
                              setLoopActiveCue(true);
                              setLoopIndex(idx);
                              seekTo(cue.start, true);
                            }
                          }}
                          type="button"
                        >
                          <Repeat className="h-3.5 w-3.5" aria-hidden />
                        </button>
                        <button
                          aria-label="修正本句"
                          className="inline-flex h-8 w-8 items-center justify-center rounded-full text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700"
                          onClick={() => {
                            setEditingCueIndex(idx);
                            setEditDraftText(cue.text);
                            setEditDraftZh(cue.zh ?? "");
                          }}
                          type="button"
                        >
                          <Pencil className="h-3.5 w-3.5" aria-hidden />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* Lookup Card Modal */}
      {activeLookup ? (
        <LookupCard
          currentTimeSec={activeLookup.cueStart}
          form={activeLookup.form}
          onClose={() => setActiveLookup(null)}
          onSaved={() => void loadHighlights(cues)}
          originalSentence={activeLookup.originalSentence}
          source={{
            type: "import",
            documentId,
            pageNumber: Math.max(1, Math.round(activeLookup.cueStart)),
            sentence: activeLookup.originalSentence
          }}
          translatedSentence={activeLookup.translatedSentence}
        />
      ) : null}

      {/* Import .srt / .vtt / Plain Text Modal */}
      {importOpen ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[1px]"
          onClick={() => setImportOpen(false)}
        >
          <div
            className="w-full max-w-lg rounded-3xl bg-white p-6 shadow-2xl"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-zinc-900">导入字幕或原文</h3>
              <button
                aria-label="关闭"
                className="inline-flex h-8 w-8 items-center justify-center rounded-full text-zinc-400 hover:bg-zinc-100"
                onClick={() => setImportOpen(false)}
                type="button"
              >
                <X className="h-4 w-4" aria-hidden />
              </button>
            </div>
            <p className="mt-1 text-xs leading-5 text-zinc-500">
              支持 `.srt`、`.vtt`、`.lrc` 字幕文件，或直接粘贴教材原文（自动按句切分并估算时间轴）。
            </p>

            <div className="mt-3">
              <button
                className="inline-flex h-9 items-center gap-1.5 rounded-full border border-zinc-200 bg-zinc-50 px-3.5 text-xs font-semibold text-zinc-700 hover:border-brand-300"
                onClick={() => subtitleFileRef.current?.click()}
                type="button"
              >
                <Upload className="h-3.5 w-3.5 text-brand-600" aria-hidden />
                选择本地 .srt / .vtt / .lrc / .txt 文件
              </button>
              <input
                ref={subtitleFileRef}
                accept=".srt,.vtt,.lrc,.txt,text/plain"
                className="hidden"
                type="file"
                onChange={async (event) => {
                  const file = event.target.files?.[0];
                  if (!file) return;
                  const text = await file.text();
                  setImportText(text);
                }}
              />
            </div>

            <textarea
              className="mt-3 h-44 w-full resize-none rounded-2xl border border-zinc-200 bg-zinc-50/50 p-3 text-sm leading-6 text-zinc-900 outline-none focus:border-brand-500 focus:bg-white"
              placeholder="在此粘贴 SRT/VTT/LRC 字幕或每行一句的原文…"
              value={importText}
              onChange={(event) => setImportText(event.target.value)}
            />

            <label className="mt-3 flex items-center gap-2 text-xs font-medium text-zinc-600">
              <input
                checked={translateMissing}
                className="h-4 w-4 rounded accent-brand-500"
                onChange={(event) => setTranslateMissing(event.target.checked)}
                type="checkbox"
              />
              自动补全缺失的中文翻译（最多 40 句）
            </label>

            {importError ? (
              <p className="mt-2 text-xs font-medium text-red-500">{importError}</p>
            ) : null}

            <div className="mt-4 flex justify-end gap-2">
              <button
                className="h-10 rounded-full bg-zinc-100 px-4 text-sm font-semibold text-zinc-600"
                onClick={() => setImportOpen(false)}
                type="button"
              >
                取消
              </button>
              <button
                className="inline-flex h-10 items-center gap-2 rounded-full bg-brand-500 px-5 text-sm font-semibold text-white shadow-sm disabled:opacity-60"
                disabled={savingImport}
                onClick={() => void handleImportSubtitles()}
                type="button"
              >
                {savingImport ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
                保存字幕
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
