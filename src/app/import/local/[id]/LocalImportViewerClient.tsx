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

  const handleGenerateLocalAiSubtitles = useCallback(async () => {
    if (!item || !blob) {
      return { error: "本机音频缺失，无法生成字幕。" };
    }

    try {
      let uploadErrorDetail = "";

      // Step 1: Try temporary OSS presign -> direct PUT -> DashScope full-track ASR -> auto-delete temp file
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
          const asrRes = await fetch("/api/import/local-subtitles", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              action: "transcribe",
              tmpOssKey: presign.tmpOssKey,
              language: item.language,
              durationSec: item.durationSec ?? undefined,
            }),
          });
          const data = (await asrRes.json().catch(() => ({}))) as {
            cues?: AudioTranscriptCue[];
            durationSec?: number;
            chargedCredits?: number;
            error?: string | { code?: string; message?: string };
            detail?: string;
          };
          if (!asrRes.ok) {
            const msg = typeof data.error === "object" ? data.error?.message : data.error;
            const suffix = data.detail ? `：${data.detail}` : "";
            return { error: `${msg || `生成字幕失败 (${asrRes.status})`}${suffix}` };
          }
          if (Array.isArray(data.cues) && data.cues.length > 0) {
            await updateLocalImportTranscript(userId, localId, data.cues, data.durationSec);
            return {
              cues: data.cues,
              durationSec: data.durationSec,
              chargedCredits: data.chargedCredits,
            };
          }
          return { error: "未识别出有效字幕内容。" };
        }
        uploadErrorDetail = putRes
          ? `对象存储拒绝上传 (HTTP ${putRes.status})`
          : "对象存储直传被拦截或网络中断（请确认 OSS 跨域 CORS 已放行 PUT）";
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

      // Step 2: Fallback FormData upload for <=4MB files when direct OSS PUT fails
      if (blob.size <= 4 * 1024 * 1024) {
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
  }, [blob, item, localId, userId]);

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
