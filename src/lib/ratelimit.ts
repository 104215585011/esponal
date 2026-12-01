// Timestamp: 2026-12-01 15:50
import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";

type LimitResult = {
  success: boolean;
  reset: number;
};

type Limitable = {
  limit: (key: string) => Promise<LimitResult>;
};

const RATE_LIMIT_TIMEOUT_MS =
  process.env.VERCEL === "1" || process.env.NODE_ENV === "production" ? 350 : 60;

let cachedIoRedisPromise: Promise<{
  incr: (key: string) => Promise<number>;
  pexpire: (key: string, ms: number) => Promise<number>;
}> | null = null;

async function getIoRedisClient() {
  if (!cachedIoRedisPromise) {
    cachedIoRedisPromise = import("./redis.ts").then((m) => m.redis);
  }
  return cachedIoRedisPromise;
}

const upstashUrl =
  process.env.UPSTASH_REDIS_REST_URL ?? process.env.KV_REST_API_URL ?? "";
const upstashToken =
  process.env.UPSTASH_REDIS_REST_TOKEN ?? process.env.KV_REST_API_TOKEN ?? "";
const upstashRedis =
  upstashUrl && upstashToken
    ? new Redis({ url: upstashUrl, token: upstashToken })
    : null;

const hasIoRedisUrl = Boolean(process.env.REDIS_URL?.trim());

// In-process sliding-window fallback so a transient Redis outage never drops all protection.
const memoryWindows = new Map<string, { count: number; resetAt: number }>();

function limitInMemory(fullKey: string, maxRequests: number, windowMs: number): LimitResult {
  const now = Date.now();
  const current = memoryWindows.get(fullKey);
  if (!current || current.resetAt <= now) {
    const resetAt = now + windowMs;
    memoryWindows.set(fullKey, { count: 1, resetAt });
    // Prevent unbounded growth on long-lived containers.
    if (memoryWindows.size > 5000) {
      for (const [k, v] of memoryWindows) {
        if (v.resetAt <= now) memoryWindows.delete(k);
      }
    }
    return { success: true, reset: resetAt };
  }
  current.count += 1;
  return {
    success: current.count <= maxRequests,
    reset: current.resetAt,
  };
}

function parseWindowToMs(windowStr: `${number} ${"s" | "m" | "h" | "d"}`): number {
  const [rawNum, unit] = windowStr.split(" ");
  const num = Number(rawNum);
  const mult =
    unit === "s" ? 1000 : unit === "m" ? 60_000 : unit === "h" ? 3_600_000 : 86_400_000;
  return Math.max(1000, num * mult);
}

function createIoRedisLimiter(
  maxRequests: number,
  windowMs: number,
  prefix: string
): Limitable {
  return {
    async limit(key: string): Promise<LimitResult> {
      const now = Date.now();
      const bucket = Math.floor(now / windowMs);
      const reset = (bucket + 1) * windowMs;
      const redisKey = `${prefix}:${bucket}:${key}`;

      if (!hasIoRedisUrl) {
        return limitInMemory(redisKey, maxRequests, windowMs);
      }

      try {
        const ioRedis = await getIoRedisClient();
        const count = await ioRedis.incr(redisKey);
        if (count === 1) {
          await ioRedis.pexpire(redisKey, windowMs + 2000);
        }
        return {
          success: count <= maxRequests,
          reset,
        };
      } catch {
        return limitInMemory(redisKey, maxRequests, windowMs);
      }
    },
  };
}

function createLimiter(
  limit: number,
  prefix: string,
  window: `${number} ${"s" | "m" | "h" | "d"}` = "1 m"
): Limitable {
  if (upstashRedis) {
    return new Ratelimit({
      redis: upstashRedis,
      limiter: Ratelimit.slidingWindow(limit, window),
      prefix,
      analytics: false,
    });
  }

  return createIoRedisLimiter(limit, parseWindowToMs(window), prefix);
}

export const translateLimiter = createLimiter(60, "rl:translate");
export const lookupLimiter = createLimiter(30, "rl:lookup");
export const addLimiter = createLimiter(20, "rl:vocab:add");
export const searchLimiter = createLimiter(20, "rl:youtube:search");
export const channelLimiter = createLimiter(30, "rl:youtube:channel");
export const ttsLimiter = createLimiter(60, "rl:tts");
export const ingestLimiter = createLimiter(30, "rl:subtitle:ingest");
// PLATFORM-001: 原生 App 登录 —— 5 次/分钟，按 IP 计，防密码爆破
export const loginLimiter = createLimiter(5, "rl:mobile:login");
// Security hardening limiters:
export const registerLimiter = createLimiter(5, "rl:auth:register", "1 h");
export const dissectLimiter = createLimiter(20, "rl:dissect", "1 m");
export const talkLimiter = createLimiter(20, "rl:talk:message", "1 m");
export const talkSpeechLimiter = createLimiter(15, "rl:talk:speech", "1 m");
export const aiHeavyLimiter = createLimiter(10, "rl:ai:heavy", "1 m");
export const uploadLimiter = createLimiter(60, "rl:import:upload", "10 m");
export const audioProxyLimiter = createLimiter(60, "rl:listening:audio", "1 m");

export function getClientIp(request: Request) {
  const forwardedFor = request.headers.get("x-forwarded-for");

  if (forwardedFor) {
    return forwardedFor.split(",")[0]?.trim() || "unknown";
  }

  return request.headers.get("x-real-ip")?.trim() || "unknown";
}

async function limitWithTimeout(limiter: Limitable, key: string): Promise<LimitResult> {
  return await Promise.race([
    limiter.limit(key),
    new Promise<LimitResult>((_, reject) => {
      setTimeout(() => reject(new Error("rate limit timeout")), RATE_LIMIT_TIMEOUT_MS);
    }),
  ]);
}

export async function checkRateLimit(
  limiter: Limitable,
  request: Request,
  userId: string | null
): Promise<{ allowed: boolean; reset: number }> {
  try {
    const ipResult = await limitWithTimeout(limiter, `ip:${getClientIp(request)}`);

    if (!ipResult.success) {
      return { allowed: false, reset: ipResult.reset };
    }

    if (userId) {
      const userResult = await limitWithTimeout(limiter, `user:${userId}`);

      if (!userResult.success) {
        return { allowed: false, reset: userResult.reset };
      }
    }

    return { allowed: true, reset: 0 };
  } catch {
    return { allowed: true, reset: 0 };
  }
}

export function getRetryAfterSec(reset: number) {
  return Math.max(1, Math.ceil((reset - Date.now()) / 1000));
}
