// Timestamp: 2026-12-01 15:35
import { checkAdminFeature } from "@/lib/admin-policy";
import { withApiUsage } from "@/lib/api-usage";
import { checkRateLimit, getRetryAfterSec, talkSpeechLimiter } from "@/lib/ratelimit";
import { aiBudgetExceededResponse, checkGlobalAiBudget } from "@/lib/security/ai-guard";
import { getTalkCharacterById } from "@/lib/talk/characters";
import { synthesizeSpeech } from "@/lib/talk/speech";
import { getAuthedUserId } from "@/lib/api-auth";

type Body = { characterId?: unknown; text?: unknown };

export async function POST(request: Request) {
  const userId = await getAuthedUserId(request);
  return withApiUsage(userId, () => handleRequest(request, userId));
}

async function handleRequest(request: Request, userId: string | null) {
  if (!userId) {
    return new Response(JSON.stringify({ error: "unauthorized" }), {
      status: 401,
      headers: { "content-type": "application/json" }
    });
  }

  const rateLimit = await checkRateLimit(talkSpeechLimiter, request, userId);
  if (!rateLimit.allowed) {
    const retryAfterSec = getRetryAfterSec(rateLimit.reset);
    return new Response(JSON.stringify({ error: "rate limited", retryAfterSec }), {
      status: 429,
      headers: { "content-type": "application/json", "Retry-After": String(retryAfterSec) }
    });
  }

  const body = (await request.json().catch(() => ({}))) as Body;
  const characterId = typeof body.characterId === "string" ? body.characterId : "";
  const text = typeof body.text === "string" ? body.text.trim() : "";

  if (!getTalkCharacterById(characterId)) {
    return new Response(JSON.stringify({ error: "character_not_found" }), {
      status: 404,
      headers: { "content-type": "application/json" }
    });
  }
  if (!text) {
    return new Response(JSON.stringify({ error: "empty_text" }), {
      status: 400,
      headers: { "content-type": "application/json" }
    });
  }
  if (text.length > 2000) {
    return new Response(JSON.stringify({ error: "text_too_long" }), {
      status: 400,
      headers: { "content-type": "application/json" }
    });
  }

  const denied = await checkAdminFeature(userId, "talk", false);
  if (denied) return denied;

  const budget = await checkGlobalAiBudget("fish", userId, 1);
  if (!budget.allowed) {
    return aiBudgetExceededResponse();
  }

  const result = await synthesizeSpeech({ characterId, text });

  return new Response(result.stream, {
    headers: {
      "content-type": result.contentType,
      "cache-control": "private, max-age=3600",
      "x-tts-provider": result.provider
    }
  });
}
