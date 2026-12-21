// Timestamp: 2026-12-21 15:29
"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Pause, Play, RotateCcw, Volume2, X } from "lucide-react";
import {
  findYesterdayReencounterMatch,
  type ReencounterCandidateWord
} from "@/lib/reencounterPilot";

type YesterdayWordCardProps = {
  userId: string;
  language: string;
  recentWords: ReencounterCandidateWord[];
};

function highlightWord(sentence: string, word: string) {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const parts = sentence.split(new RegExp(`(${escaped})`, "gi"));
  return parts.map((part, idx) =>
    part.toLowerCase() === word.toLowerCase() ? (
      <mark
        key={idx}
        className="rounded bg-brand-100 px-1 font-semibold text-brand-900 dark:bg-brand-500/25 dark:text-brand-200"
      >
        {part}
      </mark>
    ) : (
      <span key={idx}>{part}</span>
    )
  );
}

function recordLocalObservation(key: string, action: "shown" | "played" | "revealed" | "skipped" | "heard") {
  try {
    const raw = window.localStorage.getItem("linguamind.reencounter.obs.v1");
    const data = raw ? (JSON.parse(raw) as Record<string, Record<string, number>>) : {};
    data[key] = data[key] ?? {};
    data[key][action] = (data[key][action] ?? 0) + 1;
    window.localStorage.setItem("linguamind.reencounter.obs.v1", JSON.stringify(data));
  } catch {
    // Ignore local storage errors
  }
}

export function YesterdayWordCard({ userId, language, recentWords }: YesterdayWordCardProps) {
  const match = useMemo(
    () => findYesterdayReencounterMatch({ language, recentWords }),
    [language, recentWords]
  );

  const storageKey = match
    ? `linguamind.reencounter.done:${userId}:${language}:${match.todayDateKey}:${match.pair.id}`
    : "";

  const [dismissed, setDismissed] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [hasPlayed, setHasPlayed] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const [showYesterday, setShowYesterday] = useState(false);
  const [selfEvalHeard, setSelfEvalHeard] = useState<boolean | null>(null);
  const [audioFailed, setAudioFailed] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const shownLoggedRef = useRef(false);

  useEffect(() => {
    if (!match || !storageKey) {
      setDismissed(true);
      return;
    }
    try {
      const done = window.localStorage.getItem(storageKey);
      const isDone = Boolean(done);
      setDismissed(isDone);
      if (!isDone && !shownLoggedRef.current) {
        shownLoggedRef.current = true;
        recordLocalObservation(`${match.todayDateKey}:web`, "shown");
      }
    } catch {
      setDismissed(false);
    }
  }, [match, storageKey]);

  if (!match || dismissed) {
    return null;
  }

  const { pair, yesterdaySentence } = match;

  const handleToggleAudio = () => {
    const el = audioRef.current;
    if (!el) return;
    if (playing) {
      el.pause();
      return;
    }
    setAudioFailed(false);
    el.currentTime = 0;
    void el.play().then(() => {
      setHasPlayed(true);
      recordLocalObservation(`${match.todayDateKey}:web`, "played");
    }).catch(() => {
      setAudioFailed(true);
      setPlaying(false);
    });
  };

  const handleSkip = () => {
    audioRef.current?.pause();
    setDismissed(true);
    try {
      window.localStorage.setItem(storageKey, "skipped");
    } catch {
      // ignore
    }
    recordLocalObservation(`${match.todayDateKey}:web`, "skipped");
  };

  const handleMarkDone = (heard: boolean) => {
    setSelfEvalHeard(heard);
    if (heard) {
      recordLocalObservation(`${match.todayDateKey}:web`, "heard");
    }
    try {
      window.localStorage.setItem(storageKey, heard ? "heard" : "done");
    } catch {
      // ignore
    }
  };

  return (
    <section className="mb-8 rounded-hero border border-brand-200/70 bg-white px-5 py-5 shadow-card sm:px-7 dark:border-emerald-500/25 dark:bg-zinc-900">
      <audio
        ref={audioRef}
        preload="none"
        src={pair.audioPath}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
        onError={() => {
          setAudioFailed(true);
          setPlaying(false);
        }}
      />

      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="inline-flex items-center gap-1.5 text-xs font-semibold text-brand-700 dark:text-brand-300">
            <Volume2 className="h-3.5 w-3.5" aria-hidden />
            重逢昨天的词 · 不计入复习评分
          </p>
          <h3 className="mt-1 font-display text-base font-bold text-zinc-950 dark:text-zinc-50">
            昨天的 <span className="text-brand-700 dark:text-brand-300">{pair.word}</span>，今天还听得出来吗？
          </h3>
        </div>
        <button
          aria-label="今天略过"
          className="inline-flex h-8 w-8 items-center justify-center rounded-full text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
          onClick={handleSkip}
          type="button"
        >
          <X className="h-4 w-4" aria-hidden />
        </button>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2.5">
        <button
          className="inline-flex min-h-11 items-center gap-2 rounded-surface bg-brand-700 px-4 text-sm font-semibold text-white transition hover:bg-brand-800 dark:bg-brand-400 dark:text-zinc-950 dark:hover:bg-brand-300"
          onClick={handleToggleAudio}
          type="button"
        >
          {playing ? (
            <>
              <Pause className="h-4 w-4" aria-hidden />
              暂停
            </>
          ) : hasPlayed ? (
            <>
              <RotateCcw className="h-4 w-4" aria-hidden />
              再听一次
            </>
          ) : (
            <>
              <Play className="h-4 w-4" aria-hidden />
              {pair.targetParagraphLabel}
            </>
          )}
        </button>

        {hasPlayed && !revealed && selfEvalHeard === null ? (
          <button
            className="inline-flex min-h-11 items-center rounded-surface border border-brand-700/30 bg-brand-50 px-4 text-sm font-semibold text-brand-800 transition hover:bg-brand-100 dark:border-brand-400/30 dark:bg-brand-950/50 dark:text-brand-200"
            onClick={() => handleMarkDone(true)}
            type="button"
          >
            听出来了
          </button>
        ) : null}

        {!revealed ? (
          <button
            className="inline-flex min-h-11 items-center rounded-surface border border-zinc-200 bg-white px-4 text-sm font-semibold text-zinc-700 transition hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200"
            onClick={() => {
              setRevealed(true);
              recordLocalObservation(`${match.todayDateKey}:web`, "revealed");
            }}
            type="button"
          >
            看原文
          </button>
        ) : null}

        <button
          className="ml-auto inline-flex min-h-11 items-center px-2 text-xs font-medium text-zinc-500 transition hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200"
          onClick={handleSkip}
          type="button"
        >
          略过
        </button>
      </div>

      {audioFailed ? (
        <p className="mt-2.5 text-xs text-amber-700 dark:text-amber-300">
          原声暂时无法播放，你可以直接点「看原文」对照本段句子。
        </p>
      ) : null}

      {selfEvalHeard ? (
        <p className="mt-2.5 text-xs font-semibold text-brand-700 dark:text-brand-300">
          已记录你的本次自评，可随时点「看原文」核对整句。
        </p>
      ) : null}

      {revealed ? (
        <div className="mt-4 rounded-card border border-zinc-200/70 bg-zinc-50/70 p-4 dark:border-zinc-800 dark:bg-zinc-950/60">
          <p className="text-[15px] leading-7 text-zinc-900 dark:text-zinc-100">
            {highlightWord(pair.targetSentence, pair.word)}
          </p>
          <p className="mt-1.5 text-sm text-zinc-600 dark:text-zinc-400">
            {pair.targetTranslationZh}
          </p>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-zinc-200/70 pt-2.5 dark:border-zinc-800">
            <button
              className="text-xs font-semibold text-brand-700 hover:underline dark:text-brand-300"
              onClick={() => setShowYesterday((v) => !v)}
              type="button"
            >
              {showYesterday ? "收起昨天那一句" : "查看昨天遇到的句子"}
            </button>
            <span className="text-[11px] text-zinc-400">《乌龟与兔子》· 第 4 段</span>
          </div>
          {showYesterday ? (
            <p className="mt-2 text-xs leading-6 text-zinc-500 dark:text-zinc-400">
              昨天：{highlightWord(yesterdaySentence, pair.word)}
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
