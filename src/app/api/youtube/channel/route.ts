// Timestamp: 2026-12-01 15:32
import { getAuthedUserId } from "@/lib/api-auth";
import { withApiUsage } from "@/lib/api-usage";
import { NextResponse } from "next/server";
import {
  channelLimiter,
  checkRateLimit,
  getRetryAfterSec
} from "@/lib/ratelimit";
import { clampMaxResults } from "@/lib/youtube";
import { fetchChannelVideosCached } from "@/lib/youtube-channel";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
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
  try {
    const rateLimit = await checkRateLimit(channelLimiter, request, userId);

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

    const { searchParams } = new URL(request.url);
    const channelId = searchParams.get("id")?.trim() ?? "";
    const maxResults = clampMaxResults(searchParams.get("maxResults"), 12);

    if (!channelId) {
      return NextResponse.json({ error: "id is required" }, { status: 400 });
    }

    const videos = await fetchChannelVideosCached(channelId, maxResults);

    return NextResponse.json(videos);
  } catch (error) {
    console.error("YouTube channel fetch failed", error);

    return NextResponse.json({ error: "youtube channel fetch failed" }, { status: 500 });
  }
}
