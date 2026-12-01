// Timestamp: 2026-12-01 15:42
import { NextResponse } from "next/server";
import { getAuthedUserId } from "@/lib/api-auth";
import { grammarGroups, grammarTopics } from "../../../../../content/grammar/topics";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const userId = await getAuthedUserId(request);
  if (!userId) {
    return NextResponse.json(
      { error: { code: "UNAUTHORIZED", message: "请先登录后再使用该功能" } },
      { status: 401 }
    );
  }

  return NextResponse.json(
    {
      groups: grammarGroups,
      topics: grammarTopics.map((topic) => ({
        slug: topic.slug,
        group: topic.group,
        title: topic.title,
        intro: topic.intro
      }))
    },
    { headers: { "Cache-Control": "private, max-age=300" } }
  );
}
