// Timestamp: 2026-12-01 15:38
import { NextResponse } from "next/server";
import { getAuthedUserId } from "@/lib/api-auth";
import { normalizeLanguage } from "@/lib/languages";
import { getLecturaFeedForUser } from "@/lib/lectura/catalog";

export const dynamic = "force-dynamic";

/**
 * GET /api/lectura/stories
 *
 * 读取已核验的文章库（跨来源混排、支持继续阅读、中文标题与看点、难度/题材/时长元信息）。
 */
export async function GET(request: Request) {
  const userId = await getAuthedUserId(request);
  if (!userId) {
    return NextResponse.json(
      { error: { code: "UNAUTHORIZED", message: "请先登录后再使用该功能" } },
      { status: 401 }
    );
  }
  const { searchParams } = new URL(request.url);
  const forceRefresh = searchParams.get("refresh") === "1";
  const onlyCurated = searchParams.get("source") === "curated";
  const langParam = searchParams.get("lang") ?? searchParams.get("language");
  const filterLang = langParam ? normalizeLanguage(langParam) : "es";

  const feed = await getLecturaFeedForUser({
    language: filterLang,
    userId,
    forceRefresh,
    onlyCurated
  });

  return NextResponse.json({
    language: feed.language,
    items: feed.items,
    continueReading: feed.continueReading,
    sources: feed.sources,
    total: feed.items.length,
    crawledCount: feed.items.filter((i) => i.sourceType === "rss").length
  });
}
