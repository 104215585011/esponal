// Timestamp: 2026-12-01 15:25
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { findAdminUser } from "@/lib/admin";
import { redis } from "@/lib/redis";

export type AiBudgetProvider = "deepseek" | "dashscope" | "fish" | "supadata";

const DEFAULT_DAILY_LIMITS: Record<AiBudgetProvider, number> = {
  deepseek: 5000,
  dashscope: 1000,
  fish: 600,
  supadata: 500,
};

const ENV_LIMIT_KEYS: Record<AiBudgetProvider, string> = {
  deepseek: "AI_DAILY_LIMIT_DEEPSEEK",
  dashscope: "AI_DAILY_LIMIT_DASHSCOPE",
  fish: "AI_DAILY_LIMIT_FISH",
  supadata: "AI_DAILY_LIMIT_SUPADATA",
};

const hasRedis = Boolean(process.env.REDIS_URL?.trim());
const localLocks = new Map<string, { token: string; expiresAt: number }>();

function getDailyLimit(provider: AiBudgetProvider): number {
  const raw = process.env[ENV_LIMIT_KEYS[provider]]?.trim();
  if (raw) {
    const parsed = Number.parseInt(raw, 10);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return DEFAULT_DAILY_LIMITS[provider];
}

function getUtcDateKey(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Per-user distributed concurrency lock for expensive AI routes.
 * Prevents the same account from sending parallel requests to bypass credit checks (TOCTOU double-spend).
 */
export async function acquireUserAiLock(
  userId: string,
  scope: string,
  ttlSec = 60
): Promise<{ acquired: boolean; release: () => Promise<void> }> {
  const lockKey = `lock:ai:${scope}:${userId}`;
  const token = randomUUID();
  const ttlMs = Math.max(5, ttlSec) * 1000;

  if (hasRedis) {
    try {
      const ok = await Promise.race([
        redis.set(lockKey, token, "EX", Math.max(5, ttlSec), "NX"),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 400)),
      ]);
      if (ok === "OK") {
        return {
          acquired: true,
          async release() {
            try {
              const current = await redis.get(lockKey);
              if (current === token) {
                await redis.del(lockKey);
              }
            } catch {
              // Lock will auto-expire via TTL.
            }
          },
        };
      }
      // If Redis explicitly returned null (already locked) vs timeout, verify if locked.
      const existing = await Promise.race([
        redis.get(lockKey),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 200)),
      ]);
      if (existing) {
        return { acquired: false, async release() {} };
      }
    } catch {
      // Fall through to in-process lock below.
    }
  }

  const now = Date.now();
  const prev = localLocks.get(lockKey);
  if (prev && prev.expiresAt > now) {
    return { acquired: false, async release() {} };
  }
  localLocks.set(lockKey, { token, expiresAt: now + ttlMs });
  return {
    acquired: true,
    async release() {
      const cur = localLocks.get(lockKey);
      if (cur?.token === token) {
        localLocks.delete(lockKey);
      }
    },
  };
}

/**
 * Global daily AI budget circuit-breaker to protect upstream API bills against sudden attacks.
 * Admin account is always exempt.
 */
export async function checkGlobalAiBudget(
  provider: AiBudgetProvider,
  userId: string | null,
  units = 1
): Promise<{ allowed: boolean; current: number; limit: number }> {
  const limit = getDailyLimit(provider);
  const admin = await findAdminUser(userId).catch(() => null);
  if (admin) {
    return { allowed: true, current: 0, limit };
  }

  if (!hasRedis) {
    return { allowed: true, current: 0, limit };
  }

  const key = `budget:ai:daily:${provider}:${getUtcDateKey()}`;
  const increment = Math.max(1, Math.floor(units));

  try {
    const current = await Promise.race([
      redis.incrby(key, increment),
      new Promise<number>((resolve) => setTimeout(() => resolve(0), 350)),
    ]);
    if (current > 0 && current === increment) {
      void redis.expire(key, 48 * 3600).catch(() => {});
    }
    if (current > limit) {
      return { allowed: false, current, limit };
    }
    return { allowed: true, current, limit };
  } catch {
    return { allowed: true, current: 0, limit };
  }
}

export function aiBusyResponse() {
  return NextResponse.json(
    {
      error: {
        code: "CONCURRENT_REQUEST",
        message: "上一条 AI 请求仍在处理中，请稍候片刻再试",
      },
    },
    { status: 429 }
  );
}

export function aiBudgetExceededResponse() {
  return NextResponse.json(
    {
      error: {
        code: "DAILY_BUDGET_EXCEEDED",
        message: "全站今日 AI 服务配额已达保护阈值，请稍后或明日再试",
      },
    },
    { status: 503 }
  );
}
