// Timestamp: 2026-12-01 15:42
import { NextResponse } from "next/server";
import { getAuthedUserId } from "@/lib/api-auth";
import { grammarTopics } from "../../../../../../content/grammar/topics";

export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: { slug: string } }) {
  const userId = await getAuthedUserId(request);
  if (!userId) {
    return NextResponse.json(
      { error: { code: "UNAUTHORIZED", message: "请先登录后再使用该功能" } },
      { status: 401 }
    );
  }

  const slug = context.params.slug;
  const topic = grammarTopics.find((item) => item.slug === slug);

  if (!topic) {
    return NextResponse.json({ error: "topic not found", code: "NOT_FOUND" }, { status: 404 });
  }

  return NextResponse.json(
    { topic },
    { headers: { "Cache-Control": "private, max-age=300" } }
  );
}
