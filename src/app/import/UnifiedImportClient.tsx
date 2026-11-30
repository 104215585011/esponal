// Timestamp: 2026-11-30 21:25
"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  CirclePlay as Youtube,
  FileText,
  Headphones,
  Loader2,
  UploadCloud
} from "lucide-react";
import { uploadImportedDocument } from "@/lib/import/upload-client";

type UrlImportResponse = {
  redirect?: string;
  error?: string;
};

type Status = {
  tone: "neutral" | "error";
  message: string;
} | null;

export function UnifiedImportClient() {
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const audioInputRef = useRef<HTMLInputElement>(null);
  const [url, setUrl] = useState("");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [audioFolder, setAudioFolder] = useState("");
  const [urlSubmitting, setUrlSubmitting] = useState(false);
  const [fileSubmitting, setFileSubmitting] = useState(false);
  const [audioSubmitting, setAudioSubmitting] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [audioBatchLabel, setAudioBatchLabel] = useState("");
  const [status, setStatus] = useState<Status>(null);

  async function submitUrl() {
    if (!url.trim()) {
      setStatus({ tone: "error", message: "先粘贴一个 YouTube 链接。" });
      return;
    }

    setUrlSubmitting(true);
    setStatus(null);
    try {
      const response = await fetch("/api/import/url", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url }),
      });
      const payload = (await response.json()) as UrlImportResponse;

      if (!response.ok || !payload.redirect) {
        setStatus({ tone: "error", message: "暂时只支持 YouTube 链接。" });
        return;
      }

      router.push(payload.redirect);
    } catch {
      setStatus({ tone: "error", message: "解析失败，请稍后再试。" });
    } finally {
      setUrlSubmitting(false);
    }
  }

  async function submitFile(file = selectedFile) {
    if (!file) {
      setStatus({ tone: "error", message: "先选择 EPUB 或 PDF 文件。" });
      return;
    }

    setFileSubmitting(true);
    setUploadProgress(0);
    setStatus(null);
    try {
      await uploadImportedDocument({
        file,
        onProgress: setUploadProgress,
      });
      router.push("/import/library");
    } catch {
      setStatus({ tone: "error", message: "上传失败，请确认文件格式与大小。" });
    } finally {
      setFileSubmitting(false);
    }
  }

  async function submitAudioFiles(files: File[]) {
    if (files.length === 0) return;

    setAudioSubmitting(true);
    setUploadProgress(0);
    setStatus(null);
    let lastDocId: string | null = null;
    let succeeded = 0;
    const failedNames: string[] = [];
    let firstErrorReason = "";

    try {
      for (let i = 0; i < files.length; i += 1) {
        const file = files[i];
        setAudioBatchLabel(`正在上传 ${i + 1} / ${files.length} · ${file.name}`);
        setUploadProgress(0);
        try {
          const doc = (await uploadImportedDocument({
            file,
            folder: audioFolder.trim() || undefined,
            onProgress: setUploadProgress,
          })) as { id?: string } | null;
          succeeded += 1;
          if (doc?.id) lastDocId = doc.id;
        } catch (err) {
          failedNames.push(file.name);
          if (!firstErrorReason) {
            firstErrorReason = err instanceof Error ? err.message : "unknown_error";
          }
        }
      }

      if (failedNames.length > 0 && succeeded === 0) {
        const hint =
          firstErrorReason === "unauthorized"
            ? "请先登录后再上传音频。"
            : firstErrorReason.includes("over_4mb") || firstErrorReason === "proxy_file_too_large"
              ? `单条文件超过 4MB 且 COS 直传被拦截（${firstErrorReason}），可先在 4MB 以内测试或检查 COS CORS 配置。`
              : `原因：${firstErrorReason || "请确认格式为 MP3/M4A/WAV/OGG 且 ≤100MB"}`;
        setStatus({
          tone: "error",
          message: `音频上传失败（${failedNames.slice(0, 2).join("、")}），${hint}`,
        });
        return;
      }

      if (failedNames.length > 0) {
        setStatus({
          tone: "neutral",
          message: `已成功导入 ${succeeded} 条音频，${failedNames.length} 条失败。正在跳转导入库…`,
        });
      }

      if (files.length === 1 && lastDocId && failedNames.length === 0) {
        router.push(`/import/${lastDocId}`);
      } else {
        router.push("/import/library");
      }
    } finally {
      setAudioSubmitting(false);
      setAudioBatchLabel("");
      if (audioInputRef.current) {
        audioInputRef.current.value = "";
      }
    }
  }

  const busy = urlSubmitting || fileSubmitting || audioSubmitting;

  return (
    <section className="max-w-2xl mx-auto mt-10 bg-white border border-zinc-200 rounded-[32px] p-10 shadow-elevated">
      <div className="mx-auto max-w-xl text-center">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-50 text-brand-600">
          <UploadCloud className="h-6 w-6" aria-hidden />
        </div>
        <h1 className="mt-5 text-3xl font-bold tracking-normal text-zinc-950">统一导入引擎</h1>
        <p className="mt-3 text-sm leading-6 text-zinc-500">
          将视频、电子书、PDF 与本地教材音频转化为可交互的双语学习材料。
        </p>
      </div>

      <div className="mt-8 grid gap-4 md:grid-cols-2">
        <div className="rounded-[24px] border border-zinc-200 bg-zinc-50/60 p-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-zinc-900">
            <Youtube className="h-5 w-5 text-red-500" aria-hidden />
            视频链接
          </div>
          <textarea
            className="mt-4 min-h-[132px] w-full resize-none rounded-[20px] border border-zinc-200 bg-white px-4 py-3 text-[15px] leading-6 text-zinc-900 outline-none transition focus:border-brand-500 focus:ring-4 focus:ring-brand-500/10"
            placeholder="粘贴 YouTube 链接"
            value={url}
            onChange={(event) => setUrl(event.target.value)}
          />
          <button
            className="mt-3 inline-flex h-11 w-full items-center justify-center rounded-full bg-brand-500 text-sm font-semibold text-white shadow-md transition active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60"
            disabled={busy}
            onClick={submitUrl}
            type="button"
          >
            {urlSubmitting ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden /> : null}
            解析
          </button>
        </div>

        <div className="rounded-[24px] border border-dashed border-zinc-200 bg-zinc-50/60 p-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-zinc-900">
            <FileText className="h-5 w-5 text-brand-500" aria-hidden />
            EPUB/PDF
          </div>
          <button
            className="mt-4 flex min-h-[132px] w-full flex-col items-center justify-center rounded-[22px] border border-zinc-200 bg-white px-4 py-6 text-center transition active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60"
            disabled={busy}
            onClick={() => fileInputRef.current?.click()}
            type="button"
          >
            <span className="flex h-12 w-12 items-center justify-center rounded-full bg-brand-50 text-brand-500">
              {fileSubmitting ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden /> : <UploadCloud className="h-5 w-5" aria-hidden />}
            </span>
            <span className="mt-4 text-[15px] font-semibold text-zinc-800">
              {selectedFile ? selectedFile.name : "点击选择文件"}
            </span>
            <span className="mt-1 text-xs text-zinc-500">支持 EPUB、PDF (≤100MB)</span>
            {fileSubmitting ? (
              <span className="mt-3 h-1.5 w-full max-w-[180px] overflow-hidden rounded-full bg-zinc-100">
                <span className="block h-full rounded-full bg-brand-500 transition-all" style={{ width: `${uploadProgress}%` }} />
              </span>
            ) : null}
          </button>
          <input
            ref={fileInputRef}
            className="hidden"
            type="file"
            accept=".epub,.pdf,application/epub+zip,application/pdf"
            onChange={(event) => {
              const file = event.target.files?.[0] ?? null;
              setSelectedFile(file);
              if (file) void submitFile(file);
            }}
          />
        </div>
      </div>

      {/* 本地音频精听（支持一次多选 + 教材/专辑分组） */}
      <div className="mt-4 rounded-[24px] border border-dashed border-brand-200 bg-brand-50/40 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-zinc-900">
            <Headphones className="h-5 w-5 text-brand-600" aria-hidden />
            本地音频精听
            <span className="rounded-full bg-brand-100 px-2 py-0.5 text-[11px] font-semibold text-brand-700">
              支持多选批量上传
            </span>
          </div>
          <span className="text-xs text-zinc-500">MP3 / M4A / WAV / OGG（单条 ≤100MB）</span>
        </div>

        <div className="mt-3.5 flex flex-col gap-3 sm:flex-row">
          <input
            className="h-11 flex-1 rounded-full border border-zinc-200 bg-white px-4 text-sm text-zinc-900 outline-none transition placeholder:text-zinc-400 focus:border-brand-500 focus:ring-4 focus:ring-brand-500/10"
            disabled={busy}
            maxLength={80}
            placeholder="专辑 / 教材名（选填，如 Aula Internacional Plus 1）"
            type="text"
            value={audioFolder}
            onChange={(event) => setAudioFolder(event.target.value)}
          />
          <button
            className="inline-flex h-11 items-center justify-center gap-2 rounded-full bg-brand-500 px-5 text-sm font-semibold text-white shadow-sm transition hover:bg-brand-600 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60"
            disabled={busy}
            onClick={() => audioInputRef.current?.click()}
            type="button"
          >
            {audioSubmitting ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
            ) : (
              <UploadCloud className="h-4 w-4" aria-hidden />
            )}
            {audioSubmitting ? "上传中…" : "选择音频文件"}
          </button>
        </div>

        {audioSubmitting ? (
          <div className="mt-3">
            <p className="truncate text-xs font-medium text-brand-700">{audioBatchLabel}</p>
            <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-white">
              <div
                className="h-full rounded-full bg-brand-500 transition-all"
                style={{ width: `${uploadProgress}%` }}
              />
            </div>
          </div>
        ) : (
          <p className="mt-2.5 text-xs leading-5 text-zinc-500">
            本地音视频现已开放音频精听：支持 AI 双语转写、导入 .srt/.vtt/原文、三态盲听、单句循环与点击查词，Web 与手机端自动同步。
          </p>
        )}

        <input
          ref={audioInputRef}
          className="hidden"
          multiple
          type="file"
          accept="audio/*,.mp3,.m4a,.wav,.ogg,.aac"
          onChange={(event) => {
            const list = event.target.files ? Array.from(event.target.files) : [];
            if (list.length > 0) void submitAudioFiles(list);
          }}
        />
      </div>

      {status ? (
        <p className={`mt-4 rounded-2xl px-4 py-3 text-sm font-medium ${status.tone === "error" ? "bg-red-50 text-red-600" : "bg-zinc-50 text-zinc-600"}`}>
          {status.message}
        </p>
      ) : null}

      <div className="mt-5">
        <div className="opacity-40 grayscale rounded-2xl border border-zinc-200 bg-zinc-50 px-4 py-3">
          <div className="flex items-center justify-between gap-3">
            <span className="text-sm font-semibold text-zinc-700">Bilibili 链接</span>
            <span className="rounded-md bg-zinc-100 px-2 py-0.5 text-[10px] font-semibold text-zinc-500">即将支持</span>
          </div>
        </div>
      </div>
      <p className="mt-5 text-center text-xs text-zinc-400">
        上传后可在导入库继续阅读或精听，已生成的字幕永久保存、双端秒开。
      </p>
    </section>
  );
}
