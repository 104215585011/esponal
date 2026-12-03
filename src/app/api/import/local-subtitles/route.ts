// Timestamp: 2026-12-03 18:36
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { checkAdminFeature } from "@/lib/admin-policy";
import { getAuthedUserId } from "@/lib/api-auth";
import { withApiUsage } from "@/lib/api-usage";
import { getAuthOptions } from "@/lib/auth";
import { calculateAudioSubtitleCostMinor, toDisplay } from "@/lib/credits/config";
import { requireCredits } from "@/lib/credits/runtime";
import { spendCredits } from "@/lib/credits/service";
import {
  inferAudioExtension,
  inferAudioMimeType,
  pollDashScopeAsrTaskOnce,
  submitDashScopeAsrTask,
  transcribeAudioSliceWithDashScope,
  transcribeAudioUrlWithDashScopeAsr,
  translateCueTextsBatch
} from "@/lib/import/audio-subtitles";
import { normalizeLanguage } from "@/lib/languages";
import { aiHeavyLimiter, checkRateLimit, getRetryAfterSec } from "@/lib/ratelimit";
import {
  acquireUserAiLock,
  aiBudgetExceededResponse,
  aiBusyResponse,
  checkGlobalAiBudget
} from "@/lib/security/ai-guard";
import { presignDelete, presignGet, presignPut } from "@/lib/storage/cos";

export const runtime = "nodejs";
export const maxDuration = 60;

const MAX_LOCAL_ASR_BYTES = 100 * 1024 * 1024;
const MAX_INLINE_ASR_BYTES = 4 * 1024 * 1024;

async function resolveUserId(request: Request) {
  const fromBearer = await getAuthedUserId(request);
  if (fromBearer) return fromBearer;
  const session = await getServerSession(getAuthOptions());
  const id = (session?.user as { id?: unknown } | undefined)?.id;
  return typeof id === "string" ? id : null;
}

/**
 * POST /api/import/local-subtitles
 * 为纯本地音频提供临时高精度 AI 双语字幕：
 * 1) JSON { action: "presign", filename, mimeType, sizeBytes } -> 签发 tmp-asr/<userId>/... 临时 PUT URL（不计入用户云端配额）
 * 2) JSON { action: "transcribe", tmpOssKey, language, durationSec } -> 整轨 DashScope ASR + DeepSeek 翻译，完成后立即删除临时文件
 * 3) FormData(file, language, durationSec) -> ≤4MB 小音频兜底直传识别（不落库、不占 OSS）
 */
export async function POST(request: Request) {
  const userId = await resolveUserId(request);
  if (!userId) {
    return NextResponse.json(
      { error: { code: "UNAUTHORIZED", message: "请先登录后再生成字幕" } },
      { status: 401 }
    );
  }

  const contentTypeHeader = (request.headers.get("content-type") ?? "").toLowerCase();

  // Fallback direct FormData path for small local audio files (<= 4MB)
  if (contentTypeHeader.includes("multipart/form-data")) {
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
    let formData: FormData;
    try {
      formData = await request.formData();
    } catch {
      return NextResponse.json({ error: "invalid_form_data" }, { status: 400 });
    }
    const file = formData.get("file");
    if (!file || typeof file === "string" || typeof (file as Blob).arrayBuffer !== "function") {
      return NextResponse.json({ error: "missing_file" }, { status: 400 });
    }
    const blob = file as Blob & { name?: unknown };
    const filename = typeof blob.name === "string" ? blob.name : "audio.mp3";
    const mimeType = inferAudioMimeType(filename, blob.type || "");
    const buffer = Buffer.from(await blob.arrayBuffer());
    if (buffer.byteLength <= 0 || buffer.byteLength > MAX_INLINE_ASR_BYTES) {
      return NextResponse.json({ error: "invalid_file_size" }, { status: 413 });
    }
    const language = normalizeLanguage(String(formData.get("language") ?? "es"));
    const rawDur = Number(formData.get("durationSec"));
    const durationSec =
      Number.isFinite(rawDur) && rawDur > 0 ? Math.round(rawDur) : Math.max(30, Math.round(buffer.byteLength / 16_000));

    const budget = await checkGlobalAiBudget("dashscope", userId, 1);
    if (!budget.allowed) return aiBudgetExceededResponse();

    const estCostMinor = calculateAudioSubtitleCostMinor(durationSec);
    const guard = await requireCredits(userId, estCostMinor);
    if (!guard.ok) {
      const status = guard.code === "UNAUTHORIZED" ? 401 : 402;
      return NextResponse.json(
        { error: { code: guard.code, message: guard.code === "UNAUTHORIZED" ? "请先登录" : "配额不足，请先充值或等待下月刷新" } },
        { status }
      );
    }

    const lock = await acquireUserAiLock(userId, "local-sub", 120);
    if (!lock.acquired) return aiBusyResponse();

    const tmpKey = `tmp-asr/${userId}/${randomUUID().replace(/-/g, "")}${inferAudioExtension(filename, mimeType)}`;
    let uploadedTmp = false;
    try {
      try {
        const putUrl = await presignPut({ key: tmpKey, contentType: mimeType, expiresSeconds: 300 });
        const putRes = await fetch(putUrl, {
          method: "PUT",
          headers: { "Content-Type": mimeType },
          body: buffer,
        });
        uploadedTmp = putRes.ok;
      } catch {
        uploadedTmp = false;
      }

      if (uploadedTmp) {
        const getUrl = await presignGet({ key: tmpKey, expiresSeconds: 300 });
        const fullAsr = await withApiUsage(userId, () =>
          transcribeAudioUrlWithDashScopeAsr({ fileUrl: getUrl, language, translate: true })
        );
        if (fullAsr.ok && fullAsr.cues.length > 0) {
          const finalDurationSec = fullAsr.durationSec > 0 ? fullAsr.durationSec : durationSec;
          const actualCost = calculateAudioSubtitleCostMinor(finalDurationSec);
          const spend = await spendCredits(userId, actualCost, "audio_subtitle", `local:${tmpKey.slice(-16)}`);
          return NextResponse.json({
            cues: fullAsr.cues,
            durationSec: finalDurationSec,
            done: true,
            chargedCredits: spend.ok ? toDisplay(actualCost) : 0,
            ...(spend.ok ? { balanceDisplay: toDisplay(spend.balanceMinor) } : {}),
          });
        }
      }

      // If OSS is unavailable, fall back to direct omni transcription on the buffer
      const sliceRes = await withApiUsage(userId, () =>
        transcribeAudioSliceWithDashScope({
          audioSlice: buffer,
          mimeType,
          filename,
          language,
          windowStartSec: 0,
          actualWindowSec: Math.min(90, Math.max(10, durationSec)),
        })
      );
      if (!sliceRes.ok) {
        return NextResponse.json({ error: sliceRes.error }, { status: sliceRes.status });
      }
      const spend = await spendCredits(userId, estCostMinor, "audio_subtitle", `local:inline:${Date.now()}`);
      return NextResponse.json({
        cues: sliceRes.cues,
        durationSec,
        done: true,
        chargedCredits: spend.ok ? toDisplay(estCostMinor) : 0,
        ...(spend.ok ? { balanceDisplay: toDisplay(spend.balanceMinor) } : {}),
      });
    } finally {
      if (uploadedTmp) {
        try {
          const delUrl = await presignDelete({ key: tmpKey, expiresSeconds: 120 });
          await fetch(delUrl, { method: "DELETE" });
        } catch {
          // Best-effort temp cleanup
        }
      }
      await lock.release();
    }
  }

  let body: {
    action?: unknown;
    filename?: unknown;
    mimeType?: unknown;
    sizeBytes?: unknown;
    tmpOssKey?: unknown;
    taskId?: unknown;
    model?: unknown;
    language?: unknown;
    durationSec?: unknown;
    texts?: unknown;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const isContinuationAction = body.action === "poll-asr" || body.action === "translate-cues";
  const denied = await checkAdminFeature(userId, "subtitle", !isContinuationAction);
  if (denied) return denied;

  if (!isContinuationAction) {
    const rateLimit = await checkRateLimit(aiHeavyLimiter, request, userId);
    if (!rateLimit.allowed) {
      const retryAfterSec = getRetryAfterSec(rateLimit.reset);
      return NextResponse.json(
        { error: "rate limited", retryAfterSec },
        { status: 429, headers: { "Retry-After": String(retryAfterSec) } }
      );
    }
  }

  if (body.action === "presign") {
    const filename = typeof body.filename === "string" ? body.filename : "audio.mp3";
    const sizeBytes = typeof body.sizeBytes === "number" ? body.sizeBytes : Number(body.sizeBytes);
    if (!Number.isFinite(sizeBytes) || sizeBytes <= 0 || sizeBytes > MAX_LOCAL_ASR_BYTES) {
      return NextResponse.json({ error: "invalid_size" }, { status: 400 });
    }
    const contentType = inferAudioMimeType(
      filename,
      typeof body.mimeType === "string" ? body.mimeType : ""
    );
    const ext = inferAudioExtension(filename, contentType);
    const tmpOssKey = `tmp-asr/${userId}/${randomUUID().replace(/-/g, "")}${ext}`;
    try {
      const uploadUrl = await presignPut({ key: tmpOssKey, contentType, expiresSeconds: 300 });
      return NextResponse.json({ uploadUrl, tmpOssKey, contentType });
    } catch {
      return NextResponse.json({ error: "storage_unconfigured" }, { status: 503 });
    }
  }

  if (body.action === "transcribe") {
    const tmpOssKey = typeof body.tmpOssKey === "string" ? body.tmpOssKey.trim() : "";
    if (!tmpOssKey.startsWith(`tmp-asr/${userId}/`)) {
      return NextResponse.json({ error: "invalid_tmp_key" }, { status: 400 });
    }
    const language = normalizeLanguage(typeof body.language === "string" ? body.language : "es");
    const rawDur = typeof body.durationSec === "number" ? body.durationSec : Number(body.durationSec);
    const estDurationSec = Number.isFinite(rawDur) && rawDur > 0 ? Math.round(rawDur) : 60;

    const budget = await checkGlobalAiBudget("dashscope", userId, 1);
    if (!budget.allowed) return aiBudgetExceededResponse();

    const estCostMinor = calculateAudioSubtitleCostMinor(estDurationSec);
    const guard = await requireCredits(userId, estCostMinor);
    if (!guard.ok) {
      const status = guard.code === "UNAUTHORIZED" ? 401 : 402;
      return NextResponse.json(
        { error: { code: guard.code, message: guard.code === "UNAUTHORIZED" ? "请先登录" : "配额不足，请先充值或等待下月刷新" } },
        { status }
      );
    }

    const lock = await acquireUserAiLock(userId, "local-sub", 120);
    if (!lock.acquired) return aiBusyResponse();

    try {
      const signedGetUrl = await presignGet({ key: tmpOssKey, expiresSeconds: 300 });
      const fullAsr = await withApiUsage(userId, () =>
        transcribeAudioUrlWithDashScopeAsr({
          fileUrl: signedGetUrl,
          language,
          translate: true,
        })
      );
      if (!fullAsr.ok || fullAsr.cues.length === 0) {
        return NextResponse.json(
          {
            error: fullAsr.ok ? "empty_transcript" : fullAsr.error,
            ...(!fullAsr.ok && fullAsr.detail ? { detail: fullAsr.detail } : {}),
          },
          { status: fullAsr.ok ? 502 : fullAsr.status }
        );
      }

      const finalDurationSec = fullAsr.durationSec > 0 ? fullAsr.durationSec : estDurationSec;
      const actualCostMinor = calculateAudioSubtitleCostMinor(finalDurationSec);
      const spend = await spendCredits(
        userId,
        actualCostMinor,
        "audio_subtitle",
        `local:${tmpOssKey.slice(-16)}`
      );

      return NextResponse.json({
        cues: fullAsr.cues,
        durationSec: finalDurationSec,
        done: true,
        chargedCredits: spend.ok ? toDisplay(actualCostMinor) : 0,
        ...(spend.ok ? { balanceDisplay: toDisplay(spend.balanceMinor) } : {}),
      });
    } finally {
      try {
        const delUrl = await presignDelete({ key: tmpOssKey, expiresSeconds: 120 });
        await fetch(delUrl, { method: "DELETE" });
      } catch {
        // Best-effort cleanup of temp ASR object
      }
      await lock.release();
    }
  }

  if (body.action === "start-asr") {
    const tmpOssKey = typeof body.tmpOssKey === "string" ? body.tmpOssKey.trim() : "";
    if (!tmpOssKey.startsWith(`tmp-asr/${userId}/`)) {
      return NextResponse.json({ error: "invalid_tmp_key" }, { status: 400 });
    }
    const language = normalizeLanguage(typeof body.language === "string" ? body.language : "es");
    const rawDur = typeof body.durationSec === "number" ? body.durationSec : Number(body.durationSec);
    const estDurationSec = Number.isFinite(rawDur) && rawDur > 0 ? Math.round(rawDur) : 60;

    const budget = await checkGlobalAiBudget("dashscope", userId, 1);
    if (!budget.allowed) return aiBudgetExceededResponse();

    const estCostMinor = calculateAudioSubtitleCostMinor(estDurationSec);
    const guard = await requireCredits(userId, estCostMinor);
    if (!guard.ok) {
      const status = guard.code === "UNAUTHORIZED" ? 401 : 402;
      return NextResponse.json(
        {
          error: {
            code: guard.code,
            message: guard.code === "UNAUTHORIZED" ? "请先登录" : "配额不足，请先充值或等待下月刷新"
          }
        },
        { status }
      );
    }

    const signedGetUrl = await presignGet({ key: tmpOssKey, expiresSeconds: 1800 });
    const submitted = await withApiUsage(userId, () =>
      submitDashScopeAsrTask({ fileUrl: signedGetUrl, language })
    );
    if (!submitted.ok) {
      try {
        const delUrl = await presignDelete({ key: tmpOssKey, expiresSeconds: 120 });
        await fetch(delUrl, { method: "DELETE" });
      } catch {
        // best effort cleanup
      }
      return NextResponse.json(
        {
          error: submitted.error,
          ...(submitted.detail ? { detail: submitted.detail } : {}),
        },
        { status: submitted.status }
      );
    }
    return NextResponse.json({
      taskId: submitted.taskId,
      model: submitted.model,
      tmpOssKey,
    });
  }

  if (body.action === "poll-asr") {
    const tmpOssKey = typeof body.tmpOssKey === "string" ? body.tmpOssKey.trim() : "";
    const taskId = typeof body.taskId === "string" ? body.taskId.trim() : "";
    const model = typeof body.model === "string" ? body.model.trim() : "qwen3-asr-flash-filetrans";
    if (!taskId || !tmpOssKey.startsWith(`tmp-asr/${userId}/`)) {
      return NextResponse.json({ error: "invalid_poll_params" }, { status: 400 });
    }
    const language = normalizeLanguage(typeof body.language === "string" ? body.language : "es");
    const rawDur = typeof body.durationSec === "number" ? body.durationSec : Number(body.durationSec);
    const estDurationSec = Number.isFinite(rawDur) && rawDur > 0 ? Math.round(rawDur) : 60;

    const polled = await pollDashScopeAsrTaskOnce({ taskId, model });
    if (polled.status === "running") {
      return NextResponse.json({ status: "running", taskId, model });
    }

    if (polled.status === "failed") {
      if (model !== "fun-asr") {
        const signedGetUrl = await presignGet({ key: tmpOssKey, expiresSeconds: 1800 });
        const fallback = await withApiUsage(userId, () =>
          submitDashScopeAsrTask({ fileUrl: signedGetUrl, language, model: "fun-asr" })
        );
        if (fallback.ok) {
          return NextResponse.json({
            status: "running",
            taskId: fallback.taskId,
            model: fallback.model,
          });
        }
      }
      try {
        const delUrl = await presignDelete({ key: tmpOssKey, expiresSeconds: 120 });
        await fetch(delUrl, { method: "DELETE" });
      } catch {
        // best effort cleanup
      }
      return NextResponse.json(
        { error: polled.error, ...(polled.detail ? { detail: polled.detail } : {}) },
        { status: polled.code }
      );
    }

    // Succeeded: clean up temp OSS file immediately & charge credits
    try {
      const delUrl = await presignDelete({ key: tmpOssKey, expiresSeconds: 120 });
      await fetch(delUrl, { method: "DELETE" });
    } catch {
      // best effort cleanup
    }

    if (polled.cues.length === 0) {
      return NextResponse.json({ error: "empty_transcript" }, { status: 502 });
    }

    const finalDurationSec = polled.durationSec > 0 ? polled.durationSec : estDurationSec;
    const actualCostMinor = calculateAudioSubtitleCostMinor(finalDurationSec);
    const spend = await spendCredits(
      userId,
      actualCostMinor,
      "audio_subtitle",
      `local:${tmpOssKey.slice(-16)}`
    );

    return NextResponse.json({
      status: "succeeded",
      cues: polled.cues,
      durationSec: finalDurationSec,
      chargedCredits: spend.ok ? toDisplay(actualCostMinor) : 0,
      ...(spend.ok ? { balanceDisplay: toDisplay(spend.balanceMinor) } : {}),
    });
  }

  if (body.action === "translate-cues") {
    const rawTexts = Array.isArray(body.texts) ? body.texts : [];
    const texts = rawTexts
      .slice(0, 60)
      .map((item) => (typeof item === "string" ? item.trim().slice(0, 500) : ""));
    if (texts.length === 0) {
      return NextResponse.json({ translations: [] });
    }
    const language = normalizeLanguage(typeof body.language === "string" ? body.language : "es");
    const translations = await withApiUsage(userId, () =>
      translateCueTextsBatch(texts, language)
    );
    return NextResponse.json({ translations });
  }

  return NextResponse.json({ error: "unsupported_action" }, { status: 400 });
}
