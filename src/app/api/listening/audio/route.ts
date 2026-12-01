// Timestamp: 2026-12-01 15:30
import { NextResponse } from "next/server";
import { getAuthedUserId, verifyBearerToken } from "@/lib/api-auth";
import { isAllowedPodcastAudioUrl } from "@/lib/listening-audio";
import { audioProxyLimiter, checkRateLimit, getRetryAfterSec } from "@/lib/ratelimit";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * GET /api/listening/audio?url=...
 * 播客 MP3 服务器代理（支持 Range 断点拖拽，解决海外播客 CDN 国内直连超时的痛点）。
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const queryToken = searchParams.get("token")?.trim() ?? "";
  const userId = (await getAuthedUserId(request)) ?? (queryToken ? await verifyBearerToken(queryToken) : null);
  if (!userId) {
    return NextResponse.json(
      { error: { code: "UNAUTHORIZED", message: "请先登录后再使用该功能" } },
      { status: 401 }
    );
  }

  const rateLimit = await checkRateLimit(audioProxyLimiter, request, userId);
  if (!rateLimit.allowed) {
    const retryAfterSec = getRetryAfterSec(rateLimit.reset);
    return NextResponse.json(
      { error: "rate limited", retryAfterSec },
      { status: 429, headers: { "Retry-After": String(retryAfterSec) } }
    );
  }

  const rawUrl = searchParams.get("url")?.trim() ?? "";
  const target = isAllowedPodcastAudioUrl(rawUrl);

  if (!target) {
    return NextResponse.json({ error: "unsupported_audio_url" }, { status: 400 });
  }

  const forwardHeaders: Record<string, string> = {
    "User-Agent": "EsponalPodcastProxy/1.0 (+https://www.pcmuz.cn)",
    Accept: "audio/*,*/*;q=0.8"
  };

  const range = request.headers.get("range");
  if (range) {
    forwardHeaders.Range = range;
  }

  try {
    const upstream = await fetch(target.toString(), {
      headers: forwardHeaders,
      redirect: "follow",
      signal: AbortSignal.timeout(25_000)
    });

    if (!upstream.ok && upstream.status !== 206) {
      return NextResponse.json(
        { error: "audio_upstream_error", status: upstream.status },
        { status: 502 }
      );
    }

    const headers = new Headers();
    headers.set("Content-Type", upstream.headers.get("content-type") || "audio/mpeg");
    headers.set("Accept-Ranges", upstream.headers.get("accept-ranges") || "bytes");
    headers.set("Cache-Control", "private, max-age=3600");

    const contentLength = upstream.headers.get("content-length");
    if (contentLength) headers.set("Content-Length", contentLength);

    const contentRange = upstream.headers.get("content-range");
    if (contentRange) headers.set("Content-Range", contentRange);

    return new NextResponse(upstream.body, {
      status: upstream.status,
      headers
    });
  } catch (error) {
    return NextResponse.json(
      { error: "audio_proxy_failed", detail: error instanceof Error ? error.message : "timeout" },
      { status: 502 }
    );
  }
}
