// Timestamp: 2026-12-01 15:28
import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { prisma } from "@/lib/prisma";
import { checkRateLimit, getRetryAfterSec, registerLimiter } from "@/lib/ratelimit";
import {
  canonicalizeEmail,
  hasPlusAlias,
  isDisposableEmailDomain,
} from "@/lib/security/email-guard";

export const dynamic = "force-dynamic";

const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function findExistingCanonicalEmail(email: string): Promise<boolean> {
  const exact = await prisma.user.findUnique({
    where: { email },
    select: { id: true },
  });
  if (exact) return true;

  const canonical = canonicalizeEmail(email);
  if (canonical !== email) {
    const canonicalHit = await prisma.user.findUnique({
      where: { email: canonical },
      select: { id: true },
    });
    if (canonicalHit) return true;
  }

  // Prevent Gmail dot-trick multi-account abuse (e.g. a.b@gmail.com vs ab@gmail.com)
  const [canonicalLocal, canonicalDomain] = canonical.split("@");
  if (canonicalDomain === "gmail.com" && canonicalLocal) {
    const rows = await prisma.$queryRawUnsafe<Array<{ id: string }>>(
      `SELECT id FROM "User"
       WHERE lower(split_part(email, '@', 2)) IN ('gmail.com', 'googlemail.com')
         AND lower(replace(split_part(split_part(email, '@', 1), '+', 1), '.', '')) = $1
       LIMIT 1`,
      canonicalLocal
    );
    if (rows.length > 0) return true;
  }

  return false;
}

export async function POST(request: Request) {
  const rateLimit = await checkRateLimit(registerLimiter, request, null);
  if (!rateLimit.allowed) {
    const retryAfterSec = getRetryAfterSec(rateLimit.reset);
    return NextResponse.json(
      { error: "注册操作过于频繁，请稍后再试", retryAfterSec },
      { status: 429, headers: { "Retry-After": String(retryAfterSec) } }
    );
  }

  try {
    const body = (await request.json()) as {
      name?: unknown;
      email?: unknown;
      password?: unknown;
    };

    const name = typeof body.name === "string" ? body.name.trim().slice(0, 60) : "";
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const password = typeof body.password === "string" ? body.password : "";

    if (!emailRegex.test(email) || email.length > 160) {
      return NextResponse.json({ error: "请输入有效邮箱" }, { status: 400 });
    }

    if (hasPlusAlias(email)) {
      return NextResponse.json({ error: "不支持含 + 号别名的邮箱注册，请使用主邮箱" }, { status: 400 });
    }

    if (isDisposableEmailDomain(email)) {
      return NextResponse.json({ error: "不支持临时邮箱注册，请使用常用邮箱" }, { status: 400 });
    }

    if (password.length < 8) {
      return NextResponse.json({ error: "密码至少需要 8 位" }, { status: 400 });
    }

    if (password.length > 128) {
      return NextResponse.json({ error: "密码过长" }, { status: 400 });
    }

    const exists = await findExistingCanonicalEmail(email);
    if (exists) {
      return NextResponse.json({ error: "该邮箱已注册" }, { status: 400 });
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    await prisma.user.create({
      data: {
        name: name || null,
        email,
        password: hashedPassword,
        lastRefillAt: new Date(),
      },
    });

    return NextResponse.json({ ok: true }, { status: 201 });
  } catch {
    return NextResponse.json({ error: "注册失败，请稍后重试" }, { status: 500 });
  }
}
