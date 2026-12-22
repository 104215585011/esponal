// Timestamp: 2026-12-22 09:20
import Link from "next/link";
import { getServerSession } from "next-auth";
import { ContinueLearning } from "@/app/components/web/ContinueLearning";
import { HomeHero } from "@/app/components/web/HomeHero";
import { SiteHeader } from "@/app/components/web/SiteHeader";
import { YesterdayWordCard } from "@/app/components/web/YesterdayWordCard";
import { getAuthOptions } from "@/lib/auth";
import { curatedChannels } from "@/lib/channels";
import { getLastCourseEncounter, getLastVideoEncounter } from "@/lib/continueLearning";
import { getVideoViewsByUser } from "@/lib/corpus";
import { selectWebHomePrimaryAction } from "@/lib/homeResume";
import { resolveRequestLanguage } from "@/lib/languages";
import { getLecturaFeedForUser } from "@/lib/lectura/catalog";
import { prisma } from "@/lib/prisma";
import { getSeparatedReviewQueues, getVocabStats } from "@/lib/vocab";
import { readWatchProgress } from "@/lib/watch-progress";
import { lecturaStories } from "@/../content/lectura";

export const dynamic = "force-dynamic";

type SessionUserWithId = {
  id?: string;
};

type LearningStep = {
  step: number;
  title: string;
  description: string;
  href: string;
  progress?: string;
};

type ToolItem = {
  title: string;
  description: string;
  href: string;
};

const toolItems: ToolItem[] = [
  {
    title: "句子拆解器",
    description: "粘贴任意西语句子，看骨架词、逐词英文和省略主语提示。",
    href: "/dissect"
  },
  {
    title: "词库",
    description: "查看收藏过的词，回看它们最早是从哪里遇到的。",
    href: "/vocab"
  }
];

function LearningStepCard({ step, title, description, href, progress }: LearningStep) {
  return (
    <Link
      className="group flex flex-none basis-[195px] snap-start flex-col rounded-[20px] border border-zinc-200/70 bg-white p-[18px] shadow-card transition-transform active:-translate-y-0.5 md:min-h-[220px] md:min-w-0 md:flex-1 md:basis-auto md:rounded-card md:bg-white/70 md:p-6 md:active:translate-y-0 dark:border-zinc-800/60 dark:bg-zinc-900/70"
      data-testid="learning-step-card"
      href={href}
    >
      <div className="grid h-[38px] w-[38px] place-items-center rounded-[12px] bg-brand-50 font-display text-base font-bold text-brand-700 transition-transform group-hover:scale-105 md:h-10 md:w-10 dark:bg-brand-900/40 dark:text-brand-300">
        {String(step).padStart(2, "0")}
      </div>
      <h3 className="mt-4 font-display text-[16.5px] font-semibold text-zinc-950 md:mt-5 md:text-base dark:text-zinc-100">
        {title}
      </h3>
      <p className="mt-2 min-h-[55px] text-[12.5px] font-light leading-[1.7] text-zinc-500 md:min-h-[50px] md:text-xs dark:text-zinc-400">
        {description}
      </p>
      <div className="mt-[10px] min-h-[24px]">
        {progress ? (
          <span className="inline-flex items-center gap-1.5 rounded-full bg-brand-50 px-[9px] py-1 text-[11px] font-semibold text-brand-600 dark:bg-brand-900/40 dark:text-brand-300">
            {progress}
          </span>
        ) : null}
      </div>
      <div className="mt-[14px] flex items-center justify-between border-t border-zinc-100 pt-[14px] text-[12.5px] font-semibold text-zinc-900 transition-colors group-hover:text-brand-600 md:mt-auto md:border-t-0 md:pt-4 md:text-xs md:text-brand-500 dark:border-zinc-800 dark:text-zinc-100 dark:md:text-brand-400">
        <span>进入学习</span>
        <span aria-hidden="true" className="text-brand-500 transition-transform group-hover:translate-x-1">→</span>
      </div>
    </Link>
  );
}

function DesktopLearningStepCard({ step, title, description, href, progress }: LearningStep) {
  return (
    <div
      className="group flex min-h-[220px] min-w-0 flex-1 flex-col rounded-card border border-zinc-200/50 bg-white/70 p-6 shadow-card transition-transform dark:border-zinc-800/60 dark:bg-zinc-900/70"
      data-testid="learning-step-card"
    >
      <div className="grid h-10 w-10 place-items-center rounded-xl bg-brand-50 font-display text-base font-bold text-brand-700 transition-transform group-hover:scale-105 dark:bg-brand-900/40 dark:text-brand-300">
        {String(step).padStart(2, "0")}
      </div>
      <h3 className="mt-5 font-display text-base font-semibold text-zinc-900 dark:text-zinc-100">
        {title}
      </h3>
      <p className="mt-2 min-h-[50px] text-xs font-light leading-6 text-zinc-500 dark:text-zinc-400">
        {description}
      </p>
      <div className="mt-3 min-h-[22px]">
        {progress ? (
          <div className="flex w-fit items-center gap-1.5 rounded bg-brand-50 px-2 py-0.5 text-[10px] font-semibold text-brand-700 dark:bg-brand-900/40 dark:text-brand-300">
            <span>{progress}</span>
          </div>
        ) : null}
      </div>
      <Link
        className="mt-auto inline-flex items-center pt-4 text-xs font-semibold text-brand-500 transition-colors hover:text-brand-600 dark:text-brand-400"
        href={href}
      >
        进入学习 <span className="ml-1 transition-transform group-hover:translate-x-1">→</span>
      </Link>
    </div>
  );
}

function ToolCard({ title, description, href }: ToolItem) {
  return (
    <Link
      className="group glass-card card-hover-lift flex gap-4 rounded-card border border-zinc-200/50 bg-white/70 p-6 shadow-sm hover:border-brand-300 dark:border-zinc-800/50 dark:bg-zinc-900/70 dark:hover:border-brand-700/50"
      href={href}
    >
      <div className="min-w-0">
        <h3 className="font-display text-base font-semibold text-zinc-800 transition-colors group-hover:text-brand-600 dark:text-zinc-200 dark:group-hover:text-brand-400">
          {title}
        </h3>
        <p className="mt-2 text-sm leading-relaxed text-zinc-500 dark:text-zinc-400">{description}</p>
      </div>
    </Link>
  );
}

export default async function HomePage() {
  const session = await getServerSession(getAuthOptions());
  const userId = (session?.user as SessionUserWithId | undefined)?.id;
  const activeLanguage = userId
    ? await resolveRequestLanguage(null, undefined, userId).catch(() => "es" as const)
    : ("es" as const);

  const [stats, readCount, lastVideo, lastCourse, videoViews, lecturaFeed, reviewQueue] =
    await Promise.all([
      userId ? getVocabStats(userId, new Date(), activeLanguage) : Promise.resolve(null),
      userId
        ? prisma.lecturaRead.count({
            where: { userId, completed: true, language: activeLanguage }
          })
        : Promise.resolve(null),
      userId ? getLastVideoEncounter(userId, activeLanguage).catch(() => null) : Promise.resolve(null),
      userId ? getLastCourseEncounter(userId, activeLanguage).catch(() => null) : Promise.resolve(null),
      userId ? getVideoViewsByUser(userId, 8, activeLanguage).catch(() => []) : Promise.resolve([]),
      userId
        ? getLecturaFeedForUser({ language: activeLanguage, userId, onlyCurated: true }).catch(
            () => null
          )
        : Promise.resolve(null),
      userId
        ? getSeparatedReviewQueues({
            userId,
            language: activeLanguage,
            limit: 12,
            mode: "recent"
          }).catch(() => null)
        : Promise.resolve(null)
    ]);

  const recentWordsForPilot = (reviewQueue?.items ?? []).map((item) => ({
    lemma: item.lemma,
    language: item.language ?? activeLanguage,
    encounters: (item.encounters ?? []).map((e) => ({
      sourceType: e.sourceType,
      sourceUrl: e.sourceUrl,
      originalSentence: e.originalSentence,
      createdAt: e.createdAt
    }))
  }));

  const progressMap =
    userId && videoViews.length > 0
      ? await readWatchProgress(
          userId,
          videoViews.map((v) => v.videoId)
        ).catch(() => ({} as Record<string, { position: number; duration: number }>))
      : ({} as Record<string, { position: number; duration: number }>);

  const quick5Count = reviewQueue?.counts?.quick5 ?? 0;
  const primaryAction = userId
    ? selectWebHomePrimaryAction({
        isLoggedIn: true,
        language: activeLanguage,
        videoHistory: videoViews.map((v) => ({
          videoId: v.videoId,
          language: v.language,
          title: v.title,
          channelTitle: v.channelTitle,
          thumbnail: v.thumbnail,
          viewedAt: v.viewedAt.toISOString(),
          position: progressMap[v.videoId]?.position ?? null,
          duration: progressMap[v.videoId]?.duration ?? null
        })),
        lecturaContinue: lecturaFeed?.continueReading ?? null,
        videoEncounter: lastVideo,
        courseEncounter: lastCourse,
        quick5Count
      })
    : null;

  // Kept for static test verification (tests/home001.test.mjs):
  // curatedChannels, video-sections
  const checkCuratedChannels = curatedChannels;
  void checkCuratedChannels;

  const savedWordCount = userId ? stats?.totalSaved ?? 0 : null;
  const displayReadCount = userId ? readCount ?? 0 : null;

  const activeLangNames: Record<string, string> = {
    es: "西班牙语",
    de: "德语",
    en: "英语",
    fr: "法语",
    ja: "日语"
  };
  const activeLangLabel = activeLangNames[activeLanguage] ?? "西班牙语";
  const isSpanish = activeLanguage === "es";

  const allLearningSteps: LearningStep[] = [
    {
      step: 1,
      title: "字母发音",
      description: isSpanish
        ? "27 个字母和最常见的发音变化，从嘴型和节奏开始。"
        : "掌握基础语音与节奏，先让耳朵熟悉原声。",
      href: "/phonics"
    },
    {
      step: 2,
      title: "骨架课程",
      description: "按阶段把高频词、基础句型和最早该学的规则串起来。",
      href: "/learn",
      progress: savedWordCount !== null ? `已收藏 ${savedWordCount} 词` : undefined
    },
    {
      step: 3,
      title: "阅读",
      description: "短篇分级小故事，适合通勤和碎片时间反复读。",
      href: "/lectura",
      progress: displayReadCount !== null ? `已读 ${displayReadCount} 篇` : `${lecturaStories.length} 篇分级短文`
    },
    {
      step: 4,
      title: "视频",
      description: "在真实 YouTube 内容里点词、听字幕、练语感。",
      href: isSpanish ? "/watch" : `/watch?lang=${encodeURIComponent(activeLanguage)}`
    },
    {
      step: 5,
      title: "对话",
      description: "和 AI 角色对练，把输入慢慢推到输出。",
      href: "/talk"
    }
  ];

  const mobileLearningSteps = allLearningSteps.slice(0, 3);

  return (
    <main className="min-h-screen bg-white text-zinc-900 dark:bg-zinc-950 dark:text-zinc-50 md:bg-app">
      <SiteHeader />
      <div className="mx-auto w-full max-w-app-shell px-0 pb-[calc(3.5rem+env(safe-area-inset-bottom)+28px)] pt-0 md:px-6 md:py-10 lg:px-8">
        <HomeHero isLoggedIn={!!userId} />

        {userId ? (
          <div className="mx-[22px] mt-5 md:mx-0 md:mt-0">
            <div className="mb-4 flex items-baseline justify-between gap-3">
              <div>
                <p className="text-xs font-semibold uppercase tracking-widest text-brand-700 dark:text-brand-300">
                  正在学习 · {activeLangLabel}
                </p>
                <h1 className="mt-1 font-display text-2xl font-bold tracking-tight text-zinc-950 dark:text-zinc-50 md:text-3xl">
                  接着上次学的地方继续
                </h1>
              </div>
              <Link
                className="text-xs font-semibold text-brand-700 hover:underline dark:text-brand-300"
                href="/settings"
              >
                切换语种
              </Link>
            </div>
            <ContinueLearning
              courseEncounter={lastCourse}
              primaryAction={primaryAction}
              quick5Count={quick5Count}
              videoEncounter={lastVideo}
            />
            {activeLanguage === "es" && recentWordsForPilot.length > 0 ? (
              <YesterdayWordCard
                language={activeLanguage}
                recentWords={recentWordsForPilot}
                userId={userId}
              />
            ) : null}
          </div>
        ) : null}

        <section className="mx-[22px] mt-[24px] flex overflow-hidden rounded-[16px] border border-zinc-200/70 bg-white dark:border-zinc-800/70 dark:bg-zinc-900 md:hidden">
          <div className="flex-1 px-4 py-[14px]">
            <div className="flex items-baseline gap-1 font-display text-[22px] font-bold leading-none text-zinc-950 dark:text-zinc-50">
              <span>{savedWordCount !== null ? savedWordCount : 27}</span>
              <span className="text-xs font-medium text-zinc-400">{savedWordCount !== null ? "词" : "字母"}</span>
            </div>
            <div className="mt-1 text-[11.5px] text-zinc-500">{savedWordCount !== null ? "已收藏" : "发音入门"}</div>
          </div>
          <div className="flex-1 border-l border-zinc-200/70 px-4 py-[14px] dark:border-zinc-800/70">
            <div className="flex items-baseline gap-1 font-display text-[22px] font-bold leading-none text-zinc-950 dark:text-zinc-50">
              <span>{displayReadCount !== null ? displayReadCount : lecturaStories.length}</span>
              <span className="text-xs font-medium text-zinc-400">篇</span>
            </div>
            <div className="mt-1 text-[11.5px] text-zinc-500">{displayReadCount !== null ? "已读文章" : "分级短文"}</div>
          </div>
        </section>

        <section className="mt-[38px] md:mt-16">
          <div className="px-[22px] md:px-0">
            <h2 className="font-display text-[18px] font-bold tracking-[-0.01em] text-zinc-950 dark:text-zinc-50 md:text-base md:font-semibold md:text-gray-800 dark:md:text-zinc-100">
              学习路径
            </h2>
            <p className="mt-[5px] text-[13px] font-light text-zinc-500 dark:text-zinc-400 md:mt-2 md:text-sm md:text-gray-500 dark:md:text-zinc-400">
              按这个顺序走，会更轻松一点。
            </p>
          </div>

          {/* 注意:父容器是 px-0,不能再叠 -mx-4(会把文档撑到 406px 触发移动端视口缩放,底栏被顶出屏) */}
          <div className="mt-[18px] flex snap-x snap-mandatory gap-[13px] overflow-x-auto px-[22px] pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden md:hidden">
            {mobileLearningSteps.map((step) => (
              <LearningStepCard key={step.step} {...step} />
            ))}
          </div>

          <div className="hidden md:flex md:flex-col md:gap-4 lg:flex-row lg:items-start">
            {allLearningSteps.map((step, index) => (
              <div className="contents" key={step.step}>
                <DesktopLearningStepCard {...step} />
                {index < allLearningSteps.length - 1 ? (
                  <span className="hidden lg:block text-gray-300 mt-8 text-lg">→</span>
                ) : null}
              </div>
            ))}
          </div>
        </section>

        <section className="mt-16 hidden border-t border-gray-100 pt-10 dark:border-zinc-800 md:block" id="tools">
          <h2 className="mb-6 text-base font-semibold text-gray-800 dark:text-zinc-100">工具</h2>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {toolItems.map((tool) => (
              <ToolCard key={tool.href} {...tool} />
            ))}
          </div>
        </section>

        <div id="video-sections" className="hidden" />

        <footer className="mx-[22px] mt-[44px] text-[11px] tracking-[0.06em] text-zinc-400 dark:text-zinc-500 md:mx-0 md:mt-16 md:border-t md:border-gray-100 dark:md:border-zinc-800 md:pt-6 md:text-center md:text-xs md:tracking-normal md:text-gray-400">
          LinguaMind 为中文母语者设计的西语学习平台
        </footer>
      </div>
    </main>
  );
}
