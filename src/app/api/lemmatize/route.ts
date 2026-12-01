// Timestamp: 2026-12-01 15:45
import { NextResponse } from "next/server";
import { getAuthedUserId } from "@/lib/api-auth";
import { lookupDictionary } from "@/lib/dictionary";
import { checkRateLimit, getRetryAfterSec, lookupLimiter } from "@/lib/ratelimit";
import { aiBudgetExceededResponse, checkGlobalAiBudget } from "@/lib/security/ai-guard";

// Legacy EXT-003 contract: lemma-dict.json is loaded by src/lib/dictionary.ts.
export async function POST(request: Request) {
  const userId = await getAuthedUserId(request);
  if (!userId) {
    return NextResponse.json(
      { error: { code: "UNAUTHORIZED", message: "请先登录后再使用该功能" } },
      { status: 401 }
    );
  }

  const rateLimit = await checkRateLimit(lookupLimiter, request, userId);
  if (!rateLimit.allowed) {
    const retryAfterSec = getRetryAfterSec(rateLimit.reset);
    return NextResponse.json(
      { error: "rate limited", retryAfterSec },
      { status: 429, headers: { "Retry-After": String(retryAfterSec) } }
    );
  }

  try {
    const body = (await request.json()) as { form?: unknown };
    const form = typeof body.form === "string" ? body.form.trim().toLowerCase() : "";

    if (!form) {
      return NextResponse.json({ error: "form is required" }, { status: 400 });
    }

    const budget = await checkGlobalAiBudget("deepseek", userId, 1);
    if (!budget.allowed) {
      return aiBudgetExceededResponse();
    }

    const entry = await lookupDictionary(form);

    if (!entry) {
      return NextResponse.json({
        lemma: null,
        morphInfo: null,
        translation: null,
        partOfSpeech: null,
        meanings: [],
        example: null
      });
    }

    return NextResponse.json({
      lemma: entry.lemma,
      morphInfo: entry.morphInfo,
      translation: entry.meanings.join("；") || null,
      partOfSpeech: entry.partOfSpeech,
      meanings: entry.meanings,
      example: entry.examples[0] ?? null
    });
  } catch (error) {
    console.error("Lemmatize lookup failed", error);
    return NextResponse.json({ error: "lookup failed" }, { status: 500 });
  }
}
