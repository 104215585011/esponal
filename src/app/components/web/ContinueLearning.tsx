// Timestamp: 2026-12-21 14:56
import Link from "next/link";
import { buildVideoJumpHref } from "@/app/components/vocab/videoHref";
import type {
  ContinueCourseEncounter,
  ContinueVideoEncounter
} from "@/lib/continueLearning";
import type { WebHomePrimaryAction } from "@/lib/homeResume";

type ContinueLearningProps = {
  videoEncounter: ContinueVideoEncounter | null;
  courseEncounter: ContinueCourseEncounter | null;
  primaryAction?: WebHomePrimaryAction | null;
  quick5Count?: number;
  fallback?: boolean;
};

function formatTimestamp(seconds: number) {
  const safeSeconds = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(safeSeconds / 60);
  const rest = String(safeSeconds % 60).padStart(2, "0");
  return `${minutes}:${rest}`;
}

export function ContinueLearning({
  videoEncounter,
  courseEncounter,
  primaryAction = null,
  quick5Count = 0,
  fallback = false
}: ContinueLearningProps) {
  // Unified priority card path (P2-W1): single priority resume action + optional Quick5 side card
  if (primaryAction) {
    const safeQuick5 = Math.max(0, Math.min(5, Math.floor(quick5Count)));
    const showQuick5Side = primaryAction.kind !== "quick5" && safeQuick5 > 0;

    return (
      <section className="mb-8 rounded-hero border border-zinc-200/80 bg-white px-5 py-5 shadow-card sm:px-7 sm:py-6 dark:border-zinc-800 dark:bg-zinc-900">
        <div className={showQuick5Side ? "grid gap-4 lg:grid-cols-[1.55fr_1fr]" : ""}>
          <div className="flex flex-col justify-between rounded-card border border-brand-200/70 bg-brand-50/50 p-5 dark:border-brand-800/60 dark:bg-brand-900/30">
            <div>
              <p className="text-xs font-semibold tracking-wide text-brand-700 dark:text-brand-300">
                {primaryAction.eyebrow}
              </p>
              <h2 className="mt-1.5 line-clamp-2 font-display text-lg font-bold text-zinc-950 dark:text-zinc-50">
                {primaryAction.title}
              </h2>
              <p className="mt-1.5 line-clamp-2 text-sm text-zinc-600 dark:text-zinc-300">
                {primaryAction.subtitle}
              </p>
            </div>
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <Link
                className="inline-flex min-h-11 items-center justify-center gap-2 rounded-surface bg-brand-700 px-5 text-sm font-semibold text-white transition hover:bg-brand-800 dark:bg-brand-400 dark:text-zinc-950 dark:hover:bg-brand-300"
                href={primaryAction.href}
              >
                {primaryAction.ctaLabel}
                <span aria-hidden="true">→</span>
              </Link>
              {!showQuick5Side ? (
                <Link
                  className="inline-flex min-h-11 items-center justify-center rounded-surface border border-zinc-200 bg-white px-4 text-sm font-semibold text-zinc-700 transition hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
                  href="/vocab/review"
                >
                  查看复习
                </Link>
              ) : null}
            </div>
          </div>

          {showQuick5Side ? (
            <div className="flex flex-col justify-between rounded-card border border-zinc-200/80 bg-zinc-50/70 p-5 dark:border-zinc-800 dark:bg-zinc-950/60">
              <div>
                <p className="text-xs font-semibold tracking-wide text-zinc-600 dark:text-zinc-400">
                  今日短复习
                </p>
                <h3 className="mt-1.5 font-display text-base font-bold text-zinc-900 dark:text-zinc-50">
                  待巩固 {safeQuick5} 张词卡
                </h3>
                <p className="mt-1.5 text-sm text-zinc-600 dark:text-zinc-300">
                  点一次直接进入 5 分钟快练，回看收藏原句。
                </p>
              </div>
              <div className="mt-4">
                <Link
                  className="inline-flex min-h-11 items-center justify-center gap-2 rounded-surface border border-brand-700/30 bg-brand-50 px-5 text-sm font-semibold text-brand-800 transition hover:bg-brand-100 dark:border-brand-400/40 dark:bg-brand-900/45 dark:text-brand-200 dark:hover:bg-brand-800/50"
                  href="/vocab/review?start=quick5"
                >
                  复习 {safeQuick5} 张
                  <span aria-hidden="true">→</span>
                </Link>
              </div>
            </div>
          ) : null}
        </div>
      </section>
    );
  }

  if (!videoEncounter && !courseEncounter) {
    if (!fallback) {
      return null;
    }

    return (
      <section className="mb-10 rounded-hero bg-surface px-6 py-6 shadow-card sm:px-8">
        <p className="text-sm font-semibold uppercase tracking-wider text-gray-500">
          继续学习
        </p>
        <div className="mt-4 rounded-card border border-gray-100 p-5">
          <p className="text-base font-semibold text-gray-900">先从一个单元开始</p>
          <p className="mt-2 text-sm text-gray-500">
            暂时没有取到上次的位置，可以先回到课程总览。
          </p>
          <Link
            className="mt-4 inline-flex rounded-card bg-brand-500 px-4 py-2 text-sm font-semibold text-white transition hover:bg-brand-600"
            href="/learn"
          >
            开始学习
          </Link>
        </div>
      </section>
    );
  }

  const videoHref = videoEncounter
    ? buildVideoJumpHref(`/watch?v=${videoEncounter.videoId}`, videoEncounter.timestampSec)
    : "";

  return (
    <section className="mb-10 rounded-hero bg-surface px-6 py-6 shadow-card sm:px-8">
      <div className="mb-4 flex items-center justify-between gap-4">
        <p className="text-sm font-semibold uppercase tracking-wider text-gray-500">
          继续学习
        </p>
        <Link className="text-sm font-medium text-brand-600 hover:underline" href="/learn">
          查看课程
        </Link>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        {videoEncounter ? (
          <Link
            className="group rounded-card border border-gray-100 p-3 transition hover:border-brand-300 hover:shadow-card"
            href={videoHref}
          >
            <div className="flex gap-4">
              <div className="relative aspect-video w-40 shrink-0 overflow-hidden rounded-card bg-muted">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  alt={videoEncounter.title}
                  className="h-full w-full object-cover"
                  loading="lazy"
                  src={videoEncounter.thumbnail}
                />
              </div>
              <div className="min-w-0">
                <p className="line-clamp-2 text-base font-semibold text-gray-900">
                  {videoEncounter.title}
                </p>
                <p className="mt-2 text-sm text-gray-500">
                  上次看到 {formatTimestamp(videoEncounter.timestampSec)} ·{" "}
                  {videoEncounter.relativeTime}
                </p>
                <p className="mt-2 line-clamp-1 text-sm text-gray-400">
                  {videoEncounter.originalSentence}
                </p>
                <span className="mt-4 inline-flex rounded-card bg-brand-500 px-4 py-2 text-sm font-semibold text-white transition group-hover:bg-brand-600">
                  继续观看
                </span>
              </div>
            </div>
          </Link>
        ) : null}

        {courseEncounter ? (
          <Link
            className="group rounded-card border border-gray-100 p-5 transition hover:border-brand-300 hover:shadow-card"
            href={`/learn/${courseEncounter.slug}`}
          >
            <div className="flex h-full gap-4">
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-card bg-brand-50 text-2xl">
                课
              </div>
              <div className="min-w-0">
                <p className="text-base font-semibold text-gray-900">{courseEncounter.title}</p>
                <p className="mt-2 text-sm text-gray-500">
                  上次学习 {courseEncounter.relativeTime}
                </p>
                <p className="mt-2 line-clamp-1 text-sm text-gray-400">
                  {courseEncounter.courseRef}
                </p>
                <span className="mt-4 inline-flex rounded-card bg-brand-500 px-4 py-2 text-sm font-semibold text-white transition group-hover:bg-brand-600">
                  继续单元
                </span>
              </div>
            </div>
          </Link>
        ) : null}
      </div>
    </section>
  );
}
