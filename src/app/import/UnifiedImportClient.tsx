// Timestamp: 2026-12-01 20:58
"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  CirclePlay as Youtube,
  Cloud,
  FileText,
  FolderPlus,
  HardDrive,
  Headphones,
  Loader2,
  UploadCloud,
  X
} from "lucide-react";
import { filterSingleLevelFolderFiles } from "@/lib/import/folder-filter";
import { saveLocalImportFile } from "@/lib/import/local-store";
import type { StorageQuotaSummary } from "@/lib/import/quota";
import { uploadImportedDocument } from "@/lib/import/upload-client";

function formatQuotaSize(bytes: number | null) {
  if (bytes === null) return "不限";
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

type UrlImportResponse = {
  redirect?: string;
  error?: string;
};

type Status = {
  tone: "neutral" | "error";
  message: string;
  showLibraryLink?: boolean;
} | null;

function formatAudioUploadErrorHint(reason: string): string {
  if (reason === "unauthorized") {
    return "请先登录后再上传音频。";
  }
  if (reason === "upload_aborted") {
    return "已取消剩余上传。";
  }
  if (reason.includes("over_4mb") || reason === "proxy_file_too_large") {
    return `单条文件超过 4MB 且云存储直传受阻（${reason}），可压缩到 4MB 以内或检查 COS CORS 配置。`;
  }
  if (reason === "proxy_upload_timeout" || reason === "request_timeout") {
    return "单条上传超时（跨国网络较慢），建议分批每次选 10–20 条音频重试。";
  }
  return `原因：${reason || "请确认格式为 MP3/M4A/WAV/OGG 且 ≤100MB"}`;
}

export function UnifiedImportClient({
  userId,
  storageQuota,
}: {
  userId?: string;
  storageQuota?: StorageQuotaSummary;
} = {}) {
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const audioInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const audioAbortRef = useRef<AbortController | null>(null);
  const [url, setUrl] = useState("");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [audioFolder, setAudioFolder] = useState("");
  const [saveToCloud] = useState(false);
  const [urlSubmitting, setUrlSubmitting] = useState(false);
  const [fileSubmitting, setFileSubmitting] = useState(false);
  const [audioSubmitting, setAudioSubmitting] = useState(false);
  const [folderSubmitting, setFolderSubmitting] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [audioBatchLabel, setAudioBatchLabel] = useState("");
  const [audioStageLabel, setAudioStageLabel] = useState("");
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
      if (userId && !saveToCloud) {
        const saved = await saveLocalImportFile({ userId, file });
        setUploadProgress(100);
        router.push(`/import/local/${saved.id}`);
        return;
      }
      await uploadImportedDocument({
        file,
        onProgress: setUploadProgress,
      });
      router.push("/import/library");
    } catch (err) {
      setStatus({
        tone: "error",
        message: err instanceof Error && err.message ? err.message : "上传失败，请确认文件格式与大小。",
      });
    } finally {
      setFileSubmitting(false);
    }
  }

  async function submitLocalFolder(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return;
    if (!userId) {
      setStatus({ tone: "error", message: "请先登录后再导入文件夹。" });
      return;
    }
    setFolderSubmitting(true);
    setStatus(null);
    try {
      const filtered = filterSingleLevelFolderFiles(Array.from(fileList));
      if (filtered.accepted.length === 0) {
        const extra =
          filtered.skippedNested > 0
            ? `（已跳过 ${filtered.skippedNested} 个子文件夹内文件，仅识别单级文件夹）`
            : "";
        setStatus({ tone: "error", message: `该文件夹内未找到可识别的音频、PDF 或 EPUB 文件${extra}` });
        return;
      }

      for (const entry of filtered.accepted) {
        await saveLocalImportFile({
          userId,
          file: entry.file,
          kind: entry.kind,
          folder: filtered.folderName,
        });
      }

      const skippedHint =
        filtered.skippedNested > 0
          ? `（已忽略 ${filtered.skippedNested} 个子文件夹内文件）`
          : "";
      setStatus({
        tone: "neutral",
        message: `已将「${filtered.folderName || "文件夹"}」中的 ${filtered.accepted.length} 个文件保存到本机书架${skippedHint}，不占云端空间。`,
        showLibraryLink: true,
      });
    } catch (err) {
      setStatus({
        tone: "error",
        message: err instanceof Error ? err.message : "导入文件夹失败，请重试。",
      });
    } finally {
      setFolderSubmitting(false);
      if (folderInputRef.current) folderInputRef.current.value = "";
    }
  }

  async function submitAudioFiles(files: File[]) {
    if (files.length === 0) return;

    if (userId && !saveToCloud) {
      setAudioSubmitting(true);
      setUploadProgress(0);
      setStatus(null);
      try {
        let lastLocalId: string | null = null;
        for (let i = 0; i < files.length; i += 1) {
          const file = files[i];
          setAudioBatchLabel(`正在保存到本机 ${i + 1} / ${files.length} · ${file.name}`);
          const saved = await saveLocalImportFile({
            userId,
            file,
            kind: "audio",
            folder: audioFolder.trim() || null,
          });
          lastLocalId = saved.id;
          setUploadProgress(Math.round(((i + 1) / files.length) * 100));
        }
        if (files.length === 1 && lastLocalId) {
          router.push(`/import/local/${lastLocalId}`);
        } else {
          router.push("/import/library");
        }
      } catch (err) {
        setStatus({
          tone: "error",
          message: err instanceof Error ? err.message : "保存到本机失败，请重试。",
        });
      } finally {
        setAudioSubmitting(false);
        setAudioBatchLabel("");
        if (audioInputRef.current) audioInputRef.current.value = "";
      }
      return;
    }

    const controller = new AbortController();
    audioAbortRef.current = controller;
    setAudioSubmitting(true);
    setUploadProgress(0);
    setAudioStageLabel("");
    setStatus(null);

    let lastDocId: string | null = null;
    let succeeded = 0;
    let completed = 0;
    let cosUnavailable = false;
    const failedNames: string[] = [];
    let firstErrorReason = "";
    const fileProgress = new Map<number, number>();

    const updateBatchProgress = () => {
      if (files.length === 1) {
        setUploadProgress(fileProgress.get(0) ?? 0);
        return;
      }
      let partial = 0;
      fileProgress.forEach((pct) => {
        partial += pct / 100;
      });
      const overall = Math.min(100, Math.round(((completed + partial) / files.length) * 100));
      setUploadProgress(overall);
    };

    const uploadOne = async (index: number) => {
      if (controller.signal.aborted) return;
      const file = files[index];
      fileProgress.set(index, 0);
      setAudioBatchLabel(
        `正在上传 ${Math.min(completed + 1, files.length)} / ${files.length}${failedNames.length > 0 ? `（失败 ${failedNames.length}）` : ""} · ${file.name}`
      );
      try {
        const doc = (await uploadImportedDocument({
          file,
          folder: audioFolder.trim() || undefined,
          preferProxy: cosUnavailable,
          signal: controller.signal,
          onCosFailed: () => {
            cosUnavailable = true;
          },
          onStage: (stage) => {
            setAudioStageLabel(stage);
          },
          onProgress: (pct) => {
            fileProgress.set(index, pct);
            updateBatchProgress();
          },
        })) as { id?: string } | null;
        succeeded += 1;
        if (doc?.id) lastDocId = doc.id;
      } catch (err) {
        const reason = err instanceof Error ? err.message : "unknown_error";
        if (reason === "upload_aborted") {
          return;
        }
        failedNames.push(file.name);
        if (!firstErrorReason) {
          firstErrorReason = reason;
        }
        if (reason === "unauthorized") {
          controller.abort();
        }
      } finally {
        fileProgress.delete(index);
        if (!controller.signal.aborted) {
          completed += 1;
          updateBatchProgress();
        }
      }
    };

    try {
      // 先上传第 1 条探测直传/降级通道，避免批量并发重复撞 COS 超时
      await uploadOne(0);

      if (!controller.signal.aborted && files.length > 1) {
        let nextIndex = 1;
        const concurrency = Math.min(3, files.length - 1);
        const workers = Array.from({ length: concurrency }, async () => {
          while (!controller.signal.aborted) {
            const current = nextIndex;
            nextIndex += 1;
            if (current >= files.length) break;
            await uploadOne(current);
          }
        });
        await Promise.all(workers);
      }

      if (controller.signal.aborted && firstErrorReason !== "unauthorized") {
        setStatus({
          tone: "neutral",
          message:
            succeeded > 0
              ? `已取消剩余上传：此前已成功导入 ${succeeded} 条音频${failedNames.length > 0 ? `，${failedNames.length} 条失败` : ""}。`
              : "已取消上传。",
          showLibraryLink: succeeded > 0,
        });
        return;
      }

      if (failedNames.length > 0 && succeeded === 0) {
        const hint = formatAudioUploadErrorHint(firstErrorReason);
        setStatus({
          tone: "error",
          message: `音频上传失败（${failedNames.slice(0, 2).join("、")}），${hint}`,
        });
        return;
      }

      if (failedNames.length > 0) {
        const hint = formatAudioUploadErrorHint(firstErrorReason);
        setStatus({
          tone: "neutral",
          message: `已成功导入 ${succeeded} 条音频，${failedNames.length} 条失败（首条：${failedNames[0]}，${hint}）。`,
          showLibraryLink: true,
        });
        return;
      }

      if (files.length === 1 && lastDocId && failedNames.length === 0) {
        router.push(`/import/${lastDocId}`);
      } else {
        router.push("/import/library");
      }
    } finally {
      audioAbortRef.current = null;
      setAudioSubmitting(false);
      setAudioBatchLabel("");
      setAudioStageLabel("");
      if (audioInputRef.current) {
        audioInputRef.current.value = "";
      }
    }
  }

  const busy = urlSubmitting || fileSubmitting || audioSubmitting || folderSubmitting;

  return (
    <section className="max-w-2xl mx-auto mt-10 bg-white border border-zinc-200 rounded-[32px] p-10 shadow-elevated">
      <div className="mx-auto max-w-xl text-center">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-50 text-brand-600">
          <UploadCloud className="h-6 w-6" aria-hidden />
        </div>
        <h1 className="mt-5 text-3xl font-bold tracking-normal text-zinc-950">统一导入引擎</h1>
        <p className="mt-3 text-sm leading-6 text-zinc-500">
          导入的文件和单级文件夹默认保存在本机（不占云端空间），需要多设备同步时可在书架一键加入云端。
        </p>
      </div>

      {storageQuota ? (
        <div className="mt-6 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-zinc-200 bg-zinc-50/80 px-4 py-3 text-xs">
          <span className="inline-flex items-center gap-1.5 font-semibold text-zinc-700">
            <Cloud className="h-4 w-4 text-brand-600" aria-hidden />
            云端空间（{storageQuota.tierLabel}）：
            {formatQuotaSize(storageQuota.usedBytes)} / {storageQuota.unlimited ? "不限" : formatQuotaSize(storageQuota.maxBytes)}
          </span>
          <span className="inline-flex items-center gap-1 text-zinc-500">
            <HardDrive className="h-3.5 w-3.5" aria-hidden />
            默认存入本机 · 0 云端消耗
          </span>
        </div>
      ) : null}

      <div className="mt-4 rounded-[24px] border border-brand-200 bg-brand-50/50 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="flex items-center gap-1.5 text-sm font-semibold text-zinc-900">
              <FolderPlus className="h-4 w-4 text-brand-600" aria-hidden />
              导入单级文件夹（自动识别音频 + 文档）
            </p>
            <p className="mt-0.5 text-xs text-zinc-500">
              在书架创建同名文件夹，点开即可混合阅览 PDF/EPUB 与精听音频（仅识别顶层文件，忽略嵌套子文件夹）。
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => folderInputRef.current?.click()}
            className="inline-flex h-10 items-center gap-1.5 rounded-full bg-brand-600 px-4 text-xs font-semibold text-white shadow-sm transition hover:bg-brand-700 disabled:opacity-50"
          >
            {folderSubmitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <FolderPlus className="h-3.5 w-3.5" aria-hidden />}
            {folderSubmitting ? "导入中…" : "选择文件夹"}
          </button>
        </div>
        <input
          ref={folderInputRef}
          className="hidden"
          multiple
          type="file"
          // @ts-expect-error webkitdirectory is standard for folder selection
          webkitdirectory=""
          directory=""
          onChange={(event) => void submitLocalFolder(event.target.files)}
        />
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
            <div className="flex items-center justify-between gap-2">
              <p className="min-w-0 flex-1 truncate text-xs font-medium text-brand-700">
                {audioBatchLabel}
                {audioStageLabel ? ` · ${audioStageLabel}` : ""}
              </p>
              <div className="flex shrink-0 items-center gap-2">
                <span className="text-[11px] font-semibold tabular-nums text-brand-700">
                  {uploadProgress}%
                </span>
                <button
                  className="inline-flex items-center gap-1 rounded-full border border-zinc-200 bg-white px-2.5 py-0.5 text-[11px] font-medium text-zinc-600 transition hover:bg-zinc-50"
                  onClick={() => audioAbortRef.current?.abort()}
                  type="button"
                >
                  <X className="h-3 w-3" aria-hidden />
                  取消
                </button>
              </div>
            </div>
            <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-white">
              <div
                className="h-full rounded-full bg-brand-500 transition-all duration-200"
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
        <div className={`mt-4 rounded-2xl px-4 py-3 text-sm font-medium ${status.tone === "error" ? "bg-red-50 text-red-600" : "bg-zinc-50 text-zinc-600"}`}>
          <p>{status.message}</p>
          {status.showLibraryLink ? (
            <Link
              className="mt-2 inline-flex items-center rounded-full bg-brand-500 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-brand-600"
              href="/import/library"
            >
              前往导入库查看已导入音频
            </Link>
          ) : null}
        </div>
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
