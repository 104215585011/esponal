// Timestamp: 2026-12-01 15:42
import { NextResponse } from "next/server";
import { getAuthedUserId } from "@/lib/api-auth";
import { SPANISH_ALPHABET } from "../../../../../content/phonics/alphabet";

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
      letters: SPANISH_ALPHABET.map((item) => ({
        letter: item.letter,
        letterLower: item.letterLower,
        name: item.name,
        example: item.example,
        exampleZh: item.exampleZh,
        slug: item.slug,
        rules: item.rules ?? [],
      })),
    },
    { headers: { "Cache-Control": "private, max-age=300" } }
  );
}
