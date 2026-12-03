// Timestamp: 2026-12-03 17:18
"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft, HardDrive, Loader2 } from "lucide-react";
import { AudioIntensivePlayer } from "@/app/import/[id]/AudioIntensivePlayer";
import { ImportReaderClient } from "@/app/import/[id]/ImportReaderClient";
import type { AudioTranscriptCue } from "@/lib/import/audio-parser";
import {
  getLocalImportBlob,
  getLocalImportItem,
  listLocalAudioSiblings,
  updateLocalImportProgress,
  updateLocalImportTranscript,
  type LocalImportItem
} from "@/lib/import/local-store";

export function LocalImportViewerClient({
  userId,
  localId,
}: {
  userId: string;
  localId: string;
}) {
  const [item, setItem] = useState<LocalImportItem | null>(null);
  const [blob, setBlob] = useState<Blob | null>(null);
  const [audioUrl, setAudioUrl] = useState<string>("");
  const [siblings, setSiblings] = useState<
    Array<{ id: string; title: string; folder: string | null; durationSec: number | null; unitCount: number }>
  >([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    let objectUrl = "";

    async function load() {
      setLoading(true);
      setError("");
      try {
        const [meta, fileBlob] = await Promise.all([
          getLocalImportItem(userId, localId),
          getLocalImportBlob(userId, localId),
        ]);
        if (!active) return;
        if (!meta || !fileBlob) {
          setError("本机未找到该文件（该文件仅保存在导入它的原设备浏览器中）。");
          return;
        }
        setItem(meta);
        setBlob(fileBlob);
        if (meta.kind === "audio") {
          objectUrl = URL.createObjectURL(fileBlob);
          setAudioUrl(objectUrl);
          const localSibs = await listLocalAudioSiblings(userId, meta.folder);
          if (active) {
            setSiblings(
              localSibs.map((s) => ({
                id: s.id,
                title: s.title,
                folder: s.folder,
                durationSec: s.durationSec,
                unitCount: s.unitCount,
              }))
            );
          }
        }
      } catch {
        if (active) setError("读取本机文件失败，请返回书架重试。");
      } finally {
        if (active) setLoading(false);
      }
    }

    void load();
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [localId, userId]);

  const handleSaveReaderProgress = useCallback(
    (patch: { lastPosition: string; unitCount?: number }) => {
      void updateLocalImportProgress(userId, localId, patch);
    },
    [localId, userId]
  );

  const handleSaveAudioProgress = useCallback(
    (sec: number, dur?: number) => {
      void updateLocalImportProgress(userId, localId, {
        lastPosition: `audio:${Math.max(0, Math.floor(sec))}`,
        ...(dur && dur > 0 ? { durationSec: Math.round(dur) } : {}),
      });
    },
    [localId, userId]
  );

  const handleSaveLocalTranscript = useCallback(
    (cues: AudioTranscriptCue[], durationSec?: number) => {
      void updateLocalImportTranscript(userId, localId, cues, durationSec);
    },
    [localId, userId]
  );

  const handleGenerateLocalAiSubtitles = useCallback(
    async (
      _force: boolean,
      callbacks?: {
        onProgress?: (text: string) => void;
        onPartialCues?: (cues: AudioTranscriptCue[]) => void;
      }
    ) => {
      if (!item || !blob) {
        return { error: "本机音频缺失，无法生成字幕。" };
      }

      const report = (text: string) => callbacks?.onProgress?.(text);

      try {
        let tmpOssKey = "";
        let uploadErrorDetail = "";

        // Step 1A: For >= 3MB audio, try OSS Multipart chunked upload (3-way parallel + retry)
        if (blob.size >= 3 * 1024 * 1024) {
          report("正在初始化分片上传…");
          const initRes = await fetch("/api/import/multipart", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              action: "init",
              scope: "tmp-asr",
              kind: "audio",
              filename: item.filename,
              mimeType: item.mimeType,
              sizeBytes: blob.size,
            }),
          }).catch(() => null);

          if (initRes?.ok) {
            const init = (await initRes.json()) as {
              ossKey: string;
              uploadId: string;
              partSize: number;
              partContentType: string;
              partUrls: Array<{ partNumber: number; url: string }>;
            };
            const totalParts = init.partUrls.length;
            const completedParts: Array<{ partNumber: number; etag: string }> = [];
            let doneCount = 0;
            let cursor = 0;
            let aborted = false;

            const uploadOnePart = async (part: { partNumber: number; url: string }) => {
              const start = (part.partNumber - 1) * init.partSize;
              const end = Math.min(blob.size, start + init.partSize);
              const slice = blob.slice(start, end);
              for (let attempt = 1; attempt <= 3; attempt += 1) {
                try {
                  const putRes = await fetch(part.url, {
                    method: "PUT",
                    headers: { "Content-Type": init.partContentType || "application/octet-stream" },
                    body: slice,
                  });
                  if (!putRes.ok) {
                    if (attempt === 3) throw new Error(`HTTP ${putRes.status}`);
                    continue;
                  }
                  const etag = putRes.headers.get("etag")?.trim();
                  if (!etag) {
                    // CORS ExposeHeaders does not expose ETag; fall back cleanly to single PUT
                    throw new Error("NO_ETAG_EXPOSED");
                  }
                  completedParts.push({ partNumber: part.partNumber, etag });
                  doneCount += 1;
                  report(
                    `正在分片上传音频 ${Math.round((doneCount / totalParts) * 100)}% (${doneCount}/${totalParts})…`
                  );
                  return;
                } catch (err) {
                  if (err instanceof Error && err.message === "NO_ETAG_EXPOSED") throw err;
                  if (attempt === 3) throw err;
                  await new Promise((r) => setTimeout(r, 800 * attempt));
                }
              }
            };

            try {
              const workers = Array.from({ length: Math.min(3, totalParts) }, async () => {
                while (cursor < totalParts && !aborted) {
                  const idx = cursor;
                  cursor += 1;
                  await uploadOnePart(init.partUrls[idx]!);
                }
              });
              await Promise.all(workers);

              report("正在合并音频分片…");
              const compRes = await fetch("/api/import/multipart", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  action: "complete",
                  ossKey: init.ossKey,
                  uploadId: init.uploadId,
                  parts: completedParts,
                }),
              });
              if (compRes.ok) {
                tmpOssKey = init.ossKey;
              } else {
                uploadErrorDetail = `合并分片失败 (${compRes.status})`;
              }
            } catch (err) {
              aborted = true;
              void fetch("/api/import/multipart", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  action: "abort",
                  ossKey: init.ossKey,
                  uploadId: init.uploadId,
                }),
              }).catch(() => undefined);
              if (!(err instanceof Error && err.message === "NO_ETAG_EXPOSED")) {
                uploadErrorDetail = err instanceof Error ? err.message : "分片上传中断";
              }
            }
          }
        }

        // Step 1B: Single presigned PUT fallback (for < 3MB or when CORS does not expose ETag)
        if (!tmpOssKey) {
          report("正在上传临时音频（不占云端空间）…");
          const presignRes = await fetch("/api/import/local-subtitles", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              action: "presign",
              filename: item.filename,
              mimeType: item.mimeType,
              sizeBytes: blob.size,
            }),
          });
          if (presignRes.ok) {
            const presign = (await presignRes.json()) as {
              uploadUrl: string;
              tmpOssKey: string;
              contentType: string;
            };
            const putRes = await fetch(presign.uploadUrl, {
              method: "PUT",
              headers: { "Content-Type": presign.contentType || item.mimeType },
              body: blob,
            }).catch(() => null);
            if (putRes?.ok) {
              tmpOssKey = presign.tmpOssKey;
            } else {
              uploadErrorDetail = putRes
                ? `对象存储拒绝上传 (HTTP ${putRes.status})`
                : "对象存储直传被拦截或网络中断（请确认 OSS 跨域 CORS 已放行 PUT）";
            }
          } else {
            const errData = (await presignRes.json().catch(() => ({}))) as {
              error?: string | { message?: string };
            };
            const errMsg = typeof errData.error === "object" ? errData.error?.message : errData.error;
            if (presignRes.status === 401 || presignRes.status === 402 || presignRes.status === 429) {
              return { error: errMsg || `请求受限 (${presignRes.status})` };
            }
            uploadErrorDetail = `获取上传签名失败 (${presignRes.status}${errMsg ? ` ${errMsg}` : ""})`;
          }
        }

        // Step 2: Async submit + poll ASR (never hits Vercel 60s limit) + batched parallel translation
        if (tmpOssKey) {
          report("正在提交高精度语音识别任务…");
          const startRes = await fetch("/api/import/local-subtitles", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              action: "start-asr",
              tmpOssKey,
              language: item.language,
              durationSec: item.durationSec ?? undefined,
            }),
          });
          const startData = (await startRes.json().catch(() => ({}))) as {
            taskId?: string;
            model?: string;
            error?: string | { message?: string };
            detail?: string;
          };
          if (!startRes.ok || !startData.taskId) {
            const msg = typeof startData.error === "object" ? startData.error?.message : startData.error;
            return { error: `${msg || `提交识别失败 (${startRes.status})`}${startData.detail ? `：${startData.detail}` : ""}` };
          }

          let activeTaskId = startData.taskId;
          let activeModel = startData.model || "qwen3-asr-flash-filetrans";
          let recognizedCues: AudioTranscriptCue[] = [];
          let finalDurationSec = item.durationSec ?? undefined;
          let chargedCredits = 0;

          const pollDeadline = Date.now() + 240_000;
          let tick = 0;
          while (Date.now() < pollDeadline) {
            await new Promise((r) => setTimeout(r, tick === 0 ? 1500 : 2200));
            tick += 1;
            report(`AI 正在高精度听写语音（已耗时 ${Math.round(tick * 2)} 秒）…`);
            const pollRes = await fetch("/api/import/local-subtitles", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                action: "poll-asr",
                taskId: activeTaskId,
                model: activeModel,
                tmpOssKey,
                language: item.language,
                durationSec: item.durationSec ?? undefined,
              }),
            });
            const pollData = (await pollRes.json().catch(() => ({}))) as {
              status?: "running" | "succeeded";
              taskId?: string;
              model?: string;
              cues?: AudioTranscriptCue[];
              durationSec?: number;
              chargedCredits?: number;
              error?: string | { message?: string };
              detail?: string;
            };
            if (!pollRes.ok) {
              const msg = typeof pollData.error === "object" ? pollData.error?.message : pollData.error;
              return { error: `${msg || `识别失败 (${pollRes.status})`}${pollData.detail ? `：${pollData.detail}` : ""}` };
            }
            if (pollData.status === "succeeded" && Array.isArray(pollData.cues)) {
              recognizedCues = pollData.cues;
              finalDurationSec = pollData.durationSec ?? finalDurationSec;
              chargedCredits = pollData.chargedCredits ?? 0;
              break;
            }
            if (pollData.taskId) activeTaskId = pollData.taskId;
            if (pollData.model) activeModel = pollData.model;
          }

          if (recognizedCues.length === 0) {
            return { error: "语音识别耗时过长或未识别出有效语音，请重试。" };
          }

          // Immediately display & persist original timestamped cues before translation finishes
          const workingCues = recognizedCues.map((c) => ({ ...c }));
          callbacks?.onPartialCues?.(workingCues);
          await updateLocalImportTranscript(userId, localId, workingCues, finalDurationSec);

          const BATCH_SIZE = 45;
          const totalBatches = Math.ceil(workingCues.length / BATCH_SIZE);
          let translatedBatches = 0;
          let batchIdx = 0;
          report(`原文已就绪，正在补齐中文翻译 (0/${totalBatches})…`);

          const transWorkers = Array.from({ length: Math.min(3, totalBatches) }, async () => {
            while (batchIdx < totalBatches) {
              const current = batchIdx;
              batchIdx += 1;
              const offset = current * BATCH_SIZE;
              const slice = workingCues.slice(offset, offset + BATCH_SIZE);
              try {
                const trRes = await fetch("/api/import/local-subtitles", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    action: "translate-cues",
                    language: item.language,
                    texts: slice.map((c) => c.text),
                  }),
                });
                if (trRes.ok) {
                  const trData = (await trRes.json()) as { translations?: string[] };
                  if (Array.isArray(trData.translations)) {
                    for (let i = 0; i < slice.length; i += 1) {
                      const zh = trData.translations[i]?.trim();
                      if (zh) workingCues[offset + i].zh = zh;
                    }
                    callbacks?.onPartialCues?.([...workingCues]);
                  }
                }
              } catch {
                // keep partial translations
              } finally {
                translatedBatches += 1;
                report(`原文已就绪，正在补齐中文翻译 (${translatedBatches}/${totalBatches})…`);
              }
            }
          });
          await Promise.all(transWorkers);

          await updateLocalImportTranscript(userId, localId, workingCues, finalDurationSec);
          return {
            cues: workingCues,
            durationSec: finalDurationSec,
            chargedCredits,
          };
        }

        // Step 3: Fallback FormData upload for <=4MB files when direct OSS PUT fails
        if (blob.size <= 4 * 1024 * 1024) {
          report("正在通过备用通道识别小音频…");
          const form = new FormData();
          form.append("file", new File([blob], item.filename, { type: item.mimeType }));
          form.append("language", item.language);
          if (item.durationSec) form.append("durationSec", String(item.durationSec));
          const res = await fetch("/api/import/local-subtitles", {
            method: "POST",
            body: form,
          });
          const data = (await res.json().catch(() => ({}))) as {
            cues?: AudioTranscriptCue[];
            durationSec?: number;
            chargedCredits?: number;
            error?: string | { code?: string; message?: string };
          };
          if (!res.ok) {
            const msg = typeof data.error === "object" ? data.error?.message : data.error;
            return { error: msg || `生成字幕失败 (${res.status})` };
          }
          if (Array.isArray(data.cues) && data.cues.length > 0) {
            await updateLocalImportTranscript(userId, localId, data.cues, data.durationSec);
            return {
              cues: data.cues,
              durationSec: data.durationSec,
              chargedCredits: data.chargedCredits,
            };
          }
        }

        return {
          error: uploadErrorDetail
            ? `临时上传音频失败：${uploadErrorDetail}`
            : "临时上传音频失败，请检查网络连接后重试。",
        };
      } catch {
        return { error: "网络异常，生成字幕失败，请稍后重试。" };
      }
    },
    [blob, item, localId, userId]
  );

  if (loading) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-app text-sm font-medium text-zinc-500">
        <Loader2 className="mr-2 h-4 w-4 animate-spin text-brand-500" aria-hidden />
        正在从本机读取文件…
      </main>
    );
  }

  if (error || !item || !blob) {
    return (
      <main className="flex min-h-screen flex-col items-center justify-center bg-app px-4 text-center">
        <div className="max-w-md rounded-3xl border border-zinc-200 bg-white p-8 shadow-card">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-zinc-100 text-zinc-500">
            <HardDrive className="h-6 w-6" aria-hidden />
          </div>
          <h1 className="mt-4 text-lg font-bold text-zinc-900">未找到本机文件</h1>
          <p className="mt-2 text-sm leading-6 text-zinc-500">{error || "文件不存在。"}</p>
          <Link
            href="/import/library"
            className="mt-5 inline-flex h-10 items-center gap-1.5 rounded-full bg-brand-600 px-5 text-sm font-semibold text-white hover:bg-brand-700"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden />
            返回导入书架
          </Link>
        </div>
      </main>
    );
  }

  if (item.kind === "audio") {
    return (
      <AudioIntensivePlayer
        customAudioSrc={audioUrl}
        documentId={item.id}
        durationSec={item.durationSec}
        folder={item.folder}
        initialTranscript={item.transcript ?? []}
        language={item.language}
        lastPosition={item.lastPosition}
        onGenerateLocalAiSubtitles={handleGenerateLocalAiSubtitles}
        onSaveLocalProgress={handleSaveAudioProgress}
        onSaveLocalTranscript={handleSaveLocalTranscript}
        siblingHrefPrefix="/import/local/"
        siblings={siblings}
        title={item.title}
      />
    );
  }

  return (
    <main className="h-[100dvh] w-screen overflow-hidden bg-[#f9f9f9] dark:bg-[#121212]">
      <ImportReaderClient
        documentId={item.id}
        kind={item.kind}
        lastPosition={item.lastPosition}
        localBlob={blob}
        onSaveLocalProgress={handleSaveReaderProgress}
        title={item.title}
        unitCount={item.unitCount}
      />
    </main>
  );
}
