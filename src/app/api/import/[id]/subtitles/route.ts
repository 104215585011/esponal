// Timestamp: 2026-12-01 15:38
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { checkAdminFeature } from "@/lib/admin-policy";
import { getAuthedUserId } from "@/lib/api-auth";
import { withApiUsage } from "@/lib/api-usage";
import { getAuthOptions } from "@/lib/auth";
import { calculateAudioSubtitleCostMinor, toDisplay } from "@/lib/credits/config";
import { requireCredits } from "@/lib/credits/runtime";
import { spendCredits } from "@/lib/credits/service";
import { buildSignedAsrFileUrl } from "@/lib/import/asr-token";
import { aiHeavyLimiter, checkRateLimit, getRetryAfterSec } from "@/lib/ratelimit";
import {
  acquireUserAiLock,
  aiBudgetExceededResponse,
  aiBusyResponse,
  checkGlobalAiBudget
} from "@/lib/security/ai-guard";
import {
  AUDIO_DEFAULT_SLICE_BYTES,
  AUDIO_MAX_SLICE_BYTES,
  AUDIO_SLICE_WINDOW_SEC,
  inferAudioMimeType,
  mergeTranscriptWindowCues,
  parseSubtitleText,
  sanitizeTranscriptCues,
  sliceAudioBufferForWindow,
  transcribeAudioSliceWithDashScope,
  transcribeAudioUrlWithDashScopeAsr,
  type AudioTranscriptCue
} from "@/lib/import/audio-subtitles";
import {
  getImportedDocumentByIdForUser,
  getImportedDocumentFileByIdForUser,
  updateImportedDocumentTranscript
} from "@/lib/import/service";
import { parseId3v2Size } from "@/lib/podcast-transcript";
import { presignGet } from "@/lib/storage/cos";
import { translateTextToZh } from "@/lib/translate";

export const runtime = "nodejs";
export const maxDuration = 60;

async function resolveUserId(request: Request) {
  const fromBearer = await getAuthedUserId(request);
  if (fromBearer) return fromBearer;
  const session = await getServerSession(getAuthOptions());
  const id = (session?.user as { id?: unknown } | undefined)?.id;
  return typeof id === "string" ? id : null;
}

async function fetchCosSliceForWindow(
  ossKey: string,
  sizeBytes: number,
  windowStartSec: number,
  durationSec: number
): Promise<{ slice: Buffer; actualWindowSec: number; isWholeFile: boolean } | { error: string; status: number }> {
  const url = await presignGet({ key: ossKey, expiresSeconds: 300 });

  // Small audio files (<= 460KB, typical textbook tracks) can be fetched in one shot
  if (sizeBytes > 0 && sizeBytes <= AUDIO_MAX_SLICE_BYTES && windowStartSec === 0) {
    const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return { error: "audio_slice_failed", status: 502 };
    const buf = Buffer.from(await res.arrayBuffer());
    const id3Offset = parseId3v2Size(buf);
    const audioBytes = Math.max(0, buf.length - id3Offset);
    const actualWindowSec =
      durationSec > 0 ? Math.max(5, Math.min(90, Math.round(durationSec))) : Math.max(10, Math.round(audioBytes / 16_000));
    return { slice: buf, actualWindowSec, isWholeFile: true };
  }

  // Probe first 16 bytes for ID3v2 header size when starting from byte 0 or estimating offset
  let id3Offset = 0;
  try {
    const headRes = await fetch(url, {
      headers: { Range: "bytes=0-15" },
      cache: "no-store",
      signal: AbortSignal.timeout(8_000)
    });
    if (headRes.ok || headRes.status === 206) {
      const headBuf = Buffer.from(await headRes.arrayBuffer());
      id3Offset = parseId3v2Size(headBuf);
    }
  } catch {
    id3Offset = 0;
  }

  const audioBytes = Math.max(0, sizeBytes - id3Offset);
  const effectiveDuration = durationSec > 0 ? durationSec : Math.max(30, Math.round(audioBytes / 16_000));
  const bytesPerSec = Math.max(8_000, Math.min(48_000, Math.round(audioBytes / effectiveDuration)));
  const startByte = id3Offset + Math.floor(windowStartSec * bytesPerSec);
  if (sizeBytes > 0 && startByte >= sizeBytes) {
    return { slice: Buffer.alloc(0), actualWindowSec: 0, isWholeFile: false };
  }

  const sliceLen = Math.min(
    AUDIO_MAX_SLICE_BYTES,
    Math.max(AUDIO_DEFAULT_SLICE_BYTES, bytesPerSec * AUDIO_SLICE_WINDOW_SEC)
  );
  const endByte = sizeBytes > 0 ? Math.min(sizeBytes - 1, startByte + sliceLen) : startByte + sliceLen;

  const sliceRes = await fetch(url, {
    headers: { Range: `bytes=${startByte}-${endByte}` },
    cache: "no-store",
    signal: AbortSignal.timeout(15_000)
  });
  if (!sliceRes.ok && sliceRes.status !== 206) {
    return { error: "audio_slice_failed", status: 502 };
  }
  const buf = Buffer.from(await sliceRes.arrayBuffer());
  const actualWindowSec = Math.max(5, Math.min(45, Math.round(buf.length / bytesPerSec)));
  return { slice: buf, actualWindowSec, isWholeFile: false };
}

/**
 * POST /api/import/[id]/subtitles
 * 增量 AI 双语转写（DashScope qwen3-omni-flash，30 秒切片，每片识别完立即持久化进数据库 `transcript`）。
 */
export async function POST(
  request: Request,
  context: { params: { id: string } }
) {
  const userId = await resolveUserId(request);
  if (!userId) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  let body: { startSec?: unknown; durationSec?: unknown; force?: unknown } = {};
  try {
    const raw = await request.text();
    if (raw.trim()) body = JSON.parse(raw) as typeof body;
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const document = await getImportedDocumentFileByIdForUser(userId, context.params.id);
  if (!document) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }
  if (document.kind !== "audio") {
    return NextResponse.json({ error: "not_audio_document" }, { status: 400 });
  }

  const existing = sanitizeTranscriptCues(document.transcript);
  const force = body.force === true;
  const requestedStart =
    typeof body.startSec === "number" && Number.isFinite(body.startSec)
      ? Math.max(0, Math.floor(body.startSec))
      : 0;
  const windowStartSec = Math.floor(requestedStart / AUDIO_SLICE_WINDOW_SEC) * AUDIO_SLICE_WINDOW_SEC;
  const durationSec =
    typeof body.durationSec === "number" && Number.isFinite(body.durationSec) && body.durationSec > 0
      ? Math.round(body.durationSec)
      : document.durationSec ?? 0;

  // If this window already has persisted cues and caller didn't force regenerate, return cached immediately
  if (!force && existing.length > 0) {
    const hasWindow = existing.some(
      (cue) => cue.start >= windowStartSec - 1 && cue.start < windowStartSec + AUDIO_SLICE_WINDOW_SEC
    );
    if (hasWindow) {
      return NextResponse.json({
        cues: existing,
        windowStartSec,
        windowEndSec: windowStartSec + AUDIO_SLICE_WINDOW_SEC,
        done: durationSec > 0 ? windowStartSec + AUDIO_SLICE_WINDOW_SEC >= durationSec : true,
        cached: true
      });
    }
  }

  const denied = await checkAdminFeature(userId, "subtitle");
  if (denied) return denied;

  const rateLimit = await checkRateLimit(aiHeavyLimiter, request, userId);
  if (!rateLimit.allowed) {
    const retryAfterSec = getRetryAfterSec(rateLimit.reset);
    return NextResponse.json(
      { error: "rate limited", retryAfterSec },
      { status: 429, headers: { "Retry-After": String(retryAfterSec) } }
    );
  }

  const budget = await checkGlobalAiBudget("dashscope", userId, 1);
  if (!budget.allowed) {
    return aiBudgetExceededResponse();
  }

  const lock = await acquireUserAiLock(userId, "import-sub", 120);
  if (!lock.acquired) {
    return aiBusyResponse();
  }

  try {
    return await generateImportAudioSubtitles({
      request,
      userId,
      document,
      existing,
      force,
      windowStartSec,
      durationSec
    });
  } finally {
    await lock.release();
  }
}

async function generateImportAudioSubtitles(params: {
  request: Request;
  userId: string;
  document: NonNullable<Awaited<ReturnType<typeof getImportedDocumentFileByIdForUser>>>;
  existing: AudioTranscriptCue[];
  force: boolean;
  windowStartSec: number;
  durationSec: number;
}) {
  const { request, userId, document, existing, force, windowStartSec, durationSec } = params;

  // 优先走整轨高精度 ASR（qwen3-asr-flash-filetrans + DeepSeek 上下文翻译）：
  // 真实毫秒级声学时间戳，不切碎 MP3 帧，一条 1–3 分钟教材音频约 5–10 秒一次完成。
  if (windowStartSec === 0) {
    const reqOrigin = new URL(request.url).origin;
    const publicOrigin = !/^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d+)?$/i.test(reqOrigin)
      ? reqOrigin
      : (process.env.NEXTAUTH_URL?.trim() || "");
    const signedFileUrl = publicOrigin
      ? buildSignedAsrFileUrl({
          origin: publicOrigin,
          documentId: document.id,
          userId
        })
      : null;

    if (signedFileUrl) {
      const estDurationSec =
        durationSec > 0
          ? durationSec
          : Math.max(30, Math.round(document.sizeBytes / 16_000));
      const estCostMinor = calculateAudioSubtitleCostMinor(estDurationSec);
      const fullGuard = await requireCredits(userId, estCostMinor);
      if (!fullGuard.ok) {
        const code = fullGuard.code;
        const status = code === "UNAUTHORIZED" ? 401 : 402;
        return NextResponse.json(
          {
            error: {
              code,
              message:
                code === "UNAUTHORIZED"
                  ? "请先登录后再生成字幕"
                  : "配额不足，请先充值或等待下月刷新"
            }
          },
          { status }
        );
      }

      const fullAsr = await withApiUsage(userId, () =>
        transcribeAudioUrlWithDashScopeAsr({
          fileUrl: signedFileUrl,
          language: document.language,
          translate: true
        })
      );

      if (fullAsr.ok && fullAsr.cues.length > 0) {
        const finalDurationSec =
          fullAsr.durationSec > 0
            ? fullAsr.durationSec
            : durationSec > 0
              ? durationSec
              : estDurationSec;
        const finalCostMinor = calculateAudioSubtitleCostMinor(finalDurationSec);

        await updateImportedDocumentTranscript({
          userId,
          documentId: document.id,
          transcript: fullAsr.cues,
          durationSec: finalDurationSec
        });

        let chargedCredits = 0;
        let balanceDisplay: number | undefined;
        if (finalCostMinor > 0) {
          const spendResult = await spendCredits(
            userId,
            finalCostMinor,
            "audio_subtitle",
            `${document.id}:full`
          );
          if (spendResult.ok) {
            chargedCredits = toDisplay(finalCostMinor);
            balanceDisplay = toDisplay(spendResult.balanceMinor);
          }
        }

        return NextResponse.json({
          cues: fullAsr.cues,
          windowStartSec: 0,
          windowEndSec: finalDurationSec,
          nextStartSec: null,
          done: true,
          cached: false,
          engine: fullAsr.engine,
          chargedCredits,
          ...(balanceDisplay !== undefined ? { balanceDisplay } : {})
        });
      }

      if (!fullAsr.ok && fullAsr.error === "subtitle_ai_unconfigured") {
        return NextResponse.json(
          { error: fullAsr.error, detail: fullAsr.detail },
          { status: fullAsr.status }
        );
      }
      console.warn(
        "[import/subtitles] full ASR fallback to slice mode:",
        fullAsr.ok ? "empty_cues" : `${fullAsr.error}:${fullAsr.detail ?? ""}`
      );
    }
  }

  const mimeType = inferAudioMimeType(document.ossKey, document.mimeType ?? "");
  const sliceResult = document.inlineContent
    ? sliceAudioBufferForWindow(Buffer.from(document.inlineContent), windowStartSec, durationSec)
    : await fetchCosSliceForWindow(document.ossKey, document.sizeBytes, windowStartSec, durationSec);

  if ("error" in sliceResult) {
    return NextResponse.json({ error: sliceResult.error }, { status: sliceResult.status });
  }

  if (sliceResult.slice.length === 0) {
    return NextResponse.json({
      cues: existing,
      windowStartSec,
      windowEndSec: windowStartSec,
      done: true,
      cached: false
    });
  }

  const sliceCostMinor = calculateAudioSubtitleCostMinor(sliceResult.actualWindowSec);
  const creditGuard = await requireCredits(userId, sliceCostMinor);
  if (!creditGuard.ok) {
    const code = creditGuard.code;
    const status = code === "UNAUTHORIZED" ? 401 : 402;
    return NextResponse.json(
      {
        error: {
          code,
          message:
            code === "UNAUTHORIZED"
              ? "请先登录后再生成字幕"
              : "配额不足，请先充值或等待下月刷新"
        }
      },
      { status }
    );
  }

  const aiResult = await withApiUsage(userId, () =>
    transcribeAudioSliceWithDashScope({
      audioSlice: sliceResult.slice,
      mimeType,
      filename: document.ossKey,
      windowStartSec,
      actualWindowSec: sliceResult.actualWindowSec,
      language: document.language
    })
  );

  if (!aiResult.ok) {
    return NextResponse.json(
      { error: aiResult.error, detail: aiResult.detail },
      { status: aiResult.status }
    );
  }

  const windowEndSec = windowStartSec + sliceResult.actualWindowSec;
  const merged = sliceResult.isWholeFile
    ? sanitizeTranscriptCues(aiResult.cues)
    : mergeTranscriptWindowCues(existing, aiResult.cues, windowStartSec, windowEndSec);

  await updateImportedDocumentTranscript({
    userId,
    documentId: document.id,
    transcript: merged,
    durationSec: durationSec > 0 ? durationSec : undefined
  });

  let chargedCredits = 0;
  let balanceDisplay: number | undefined;
  if (aiResult.cues.length > 0 && sliceCostMinor > 0) {
    const spendResult = await spendCredits(
      userId,
      sliceCostMinor,
      "audio_subtitle",
      `${document.id}:${windowStartSec}-${windowEndSec}`
    );
    if (spendResult.ok) {
      chargedCredits = toDisplay(sliceCostMinor);
      balanceDisplay = toDisplay(spendResult.balanceMinor);
    } else {
      console.warn("[import/subtitles] credit spend skipped after transcription", {
        userId,
        documentId: document.id,
        sliceCostMinor,
        balanceMinor: spendResult.balanceMinor
      });
    }
  }

  const done =
    sliceResult.isWholeFile ||
    (durationSec > 0 ? windowEndSec >= durationSec - 1 : aiResult.cues.length === 0);

  return NextResponse.json({
    cues: merged,
    windowStartSec,
    windowEndSec,
    nextStartSec: done ? null : windowStartSec + AUDIO_SLICE_WINDOW_SEC,
    done,
    cached: false,
    chargedCredits,
    ...(balanceDisplay !== undefined ? { balanceDisplay } : {})
  });
}

/**
 * PUT /api/import/[id]/subtitles
 * 支持导入/粘贴 `.srt` / `.vtt` / `.lrc` / 纯文本原文，或手动编辑单句字幕并永久持久化。
 */
export async function PUT(
  request: Request,
  context: { params: { id: string } }
) {
  const userId = await resolveUserId(request);
  if (!userId) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const document = await getImportedDocumentByIdForUser(userId, context.params.id);
  if (!document) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }
  if (document.kind !== "audio") {
    return NextResponse.json({ error: "not_audio_document" }, { status: 400 });
  }

  let body: {
    rawText?: unknown;
    cues?: unknown;
    durationSec?: unknown;
    translateMissing?: unknown;
  };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const durationSec =
    typeof body.durationSec === "number" && Number.isFinite(body.durationSec) && body.durationSec > 0
      ? Math.round(body.durationSec)
      : document.durationSec ?? undefined;

  let cues: AudioTranscriptCue[] = [];
  if (Array.isArray(body.cues)) {
    cues = sanitizeTranscriptCues(body.cues);
  } else if (typeof body.rawText === "string" && body.rawText.trim()) {
    cues = parseSubtitleText(body.rawText, durationSec);
  } else {
    return NextResponse.json({ error: "empty_subtitles" }, { status: 400 });
  }

  if (cues.length === 0) {
    return NextResponse.json({ error: "no_valid_cues" }, { status: 400 });
  }

  // Optional: fill missing Chinese translations for imported plain text / SRT (capped at 40 per request to stay fast)
  if (body.translateMissing === true) {
    const missingIndexes = cues
      .map((cue, idx) => (!cue.zh ? idx : -1))
      .filter((idx) => idx >= 0)
      .slice(0, 40);

    await withApiUsage(userId, async () => {
      let cursor = 0;
      const workers = Array.from({ length: Math.min(4, missingIndexes.length) }, async () => {
        while (cursor < missingIndexes.length) {
          const i = missingIndexes[cursor];
          cursor += 1;
          try {
            const tr = await translateTextToZh(cues[i].text, document.language);
            if (tr?.translation) {
              cues[i] = { ...cues[i], zh: tr.translation };
            }
          } catch {
            // keep cue without zh if single translation fails
          }
        }
      });
      await Promise.all(workers);
    });
  }

  const updated = await updateImportedDocumentTranscript({
    userId,
    documentId: document.id,
    transcript: cues,
    durationSec
  });

  return NextResponse.json({
    document: updated,
    cues
  });
}
