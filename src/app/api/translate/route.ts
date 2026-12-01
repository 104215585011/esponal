// Timestamp: 2026-12-01 15:28
import { withApiUsage } from "@/lib/api-usage";
import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { getAuthedUserId } from "@/lib/api-auth";
import { reportTranslateFailure } from "@/lib/monitor";
import {
  checkRateLimit,
  getRetryAfterSec,
  translateLimiter
} from "@/lib/ratelimit";
import { redis } from "@/lib/redis";
import { aiBudgetExceededResponse, checkGlobalAiBudget } from "@/lib/security/ai-guard";
import { resolveRequestLanguage } from "@/lib/languages";
import { translateEsToZh, translateTextToZh } from "@/lib/translate";

const TRANSLATION_CACHE_TTL = 60 * 60 * 24 * 7;

type TranslateResponsePayload = {
  translation: string;
  cached: boolean;
  degraded?: boolean;
};

function sha256Hex(data: string): string {
  return createHash("sha256").update(data).digest("hex");
}

async function safeCacheGet(cacheKey: string) {
  try {
    return await redis.get(cacheKey);
  } catch (error) {
    console.warn("Translate cache read failed", error);
    return null;
  }
}

async function safeCacheSet(cacheKey: string, translation: string) {
  try {
    await redis.set(cacheKey, translation, "EX", TRANSLATION_CACHE_TTL);
  } catch (error) {
    console.warn("Translate cache write failed", error);
  }
}

export async function POST(request: Request) {
  const userId = await getAuthedUserId(request);
  if (!userId) {
    return NextResponse.json(
      { error: { code: "UNAUTHORIZED", message: "请先登录后再使用该功能" } },
      { status: 401 }
    );
  }
  return withApiUsage(userId, () => handleRequest(request, userId));
}

async function handleRequest(request: Request, userId: string) {
  const rateLimit = await checkRateLimit(translateLimiter, request, userId);

  if (!rateLimit.allowed) {
    const retryAfterSec = getRetryAfterSec(rateLimit.reset);

    return NextResponse.json(
      { error: "rate limited", retryAfterSec },
      {
        status: 429,
        headers: { "Retry-After": String(retryAfterSec) }
      }
    );
  }

  try {
    const body = (await request.json()) as {
      text?: unknown;
      lang?: unknown;
      language?: unknown;
      sourceLang?: unknown;
    };
    const text = typeof body.text === "string" ? body.text.trim() : "";
    const sourceLang = await resolveRequestLanguage(
      request,
      body.sourceLang ?? body.lang ?? body.language,
      userId
    );

    if (!text) {
      return NextResponse.json({ error: "text is required" }, { status: 400 });
    }

    if (text.length > 1000) {
      return NextResponse.json({ error: "text is too long" }, { status: 400 });
    }

    const cacheKey =
      sourceLang === "es"
        ? `translate:v3:${sha256Hex(text)}`
        : `translate:v4:${sourceLang}:${sha256Hex(text)}`;
    const cached = await safeCacheGet(cacheKey);

    if (cached) {
      return NextResponse.json({ translation: cached, cached: true });
    }

    const budget = await checkGlobalAiBudget("deepseek", userId, 1);
    if (!budget.allowed) {
      return aiBudgetExceededResponse();
    }

    try {
      const result =
        sourceLang === "es"
          ? await translateEsToZh(text)
          : await translateTextToZh(text, sourceLang);

      if (!result) {
        throw new Error("No translation provider is configured or available");
      }

      await safeCacheSet(cacheKey, result.translation);

      return NextResponse.json({
        translation: result.translation,
        cached: false
      } satisfies TranslateResponsePayload);
    } catch (error) {
      console.error("Subtitle translation failed, falling back to source text", error);
      reportTranslateFailure(text, error);

      return NextResponse.json({
        translation: text,
        cached: false,
        degraded: true
      } satisfies TranslateResponsePayload);
    }
  } catch (error) {
    console.error("Subtitle translation request failed", error);
    reportTranslateFailure("", error);

    return NextResponse.json({ error: "translation failed" }, { status: 400 });
  }
}
