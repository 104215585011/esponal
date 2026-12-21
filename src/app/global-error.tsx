// Timestamp: 2026-12-21 15:15
"use client";

import * as Sentry from "@sentry/nextjs";
import { useEffect } from "react";

export default function GlobalError({
  error,
  reset
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);

  return (
    <html lang="zh-CN">
      <body className="bg-[#FAF9F6] text-zinc-900 dark:bg-[#09090B] dark:text-zinc-50">
        <main className="flex min-h-screen flex-col items-center justify-center px-6 py-10 text-center">
          <div className="max-w-md rounded-2xl border border-zinc-200/80 bg-white p-8 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
            <p className="text-xs font-semibold uppercase tracking-widest text-brand-700 dark:text-brand-400">
              页面渲染异常
            </p>
            <h1 className="mt-2 text-2xl font-bold text-zinc-950 dark:text-zinc-50">
              出了点小问题
            </h1>
            <p className="mt-3 text-sm leading-6 text-zinc-600 dark:text-zinc-300">
              当前页面暂时无法正常显示。我们已记录异常状态，你的学习进度不受影响，可以尝试重新加载或返回首页。
            </p>
            <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                onClick={() => reset()}
                className="inline-flex min-h-11 items-center justify-center rounded-xl bg-brand-700 px-5 text-sm font-semibold text-white transition hover:bg-brand-800 dark:bg-brand-400 dark:text-zinc-950 dark:hover:bg-brand-300"
              >
                重新加载
              </button>
              <a
                href="/"
                className="inline-flex min-h-11 items-center justify-center rounded-xl border border-zinc-300 bg-white px-5 text-sm font-semibold text-zinc-800 transition hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700"
              >
                回到首页
              </a>
            </div>
          </div>
        </main>
      </body>
    </html>
  );
}
