// Timestamp: 2026-12-01 20:38
import { findAdminUser } from "@/lib/admin";
import type { Plan } from "@/lib/credits/config";
import { activePlan } from "@/lib/credits/runtime";
import { prisma } from "@/lib/prisma";

const MB = 1024 * 1024;

function readPositiveIntEnv(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export type StorageQuotaTier = "admin" | "ultra" | "premium" | "free";

export type PlanStorageLimits = {
  tier: StorageQuotaTier;
  tierLabel: string;
  unlimited: boolean;
  /** null means unlimited bytes (admin only). */
  maxBytes: number | null;
  /** null means unlimited file count (ultra & admin). */
  maxFiles: number | null;
};

export type StorageQuotaSummary = PlanStorageLimits & {
  usedBytes: number;
  usedFiles: number;
};

export type StorageQuotaCheckResult = {
  allowed: boolean;
  reason?: "storage_quota_exceeded" | "file_count_exceeded";
  message?: string;
  usedBytes: number;
  maxBytes: number | null;
  usedFiles: number;
  maxFiles: number | null;
};

export function getQuotaLimitsForPlan(plan: Plan, isAdmin = false): PlanStorageLimits {
  if (isAdmin) {
    return {
      tier: "admin",
      tierLabel: "管理员",
      unlimited: true,
      maxBytes: null,
      maxFiles: null,
    };
  }

  if (plan === "ultra_m" || plan === "ultra_y" || plan === "lifetime_ultra") {
    const ultraMb = readPositiveIntEnv("IMPORT_QUOTA_ULTRA_MB", 5120); // 5 GB
    return {
      tier: "ultra",
      tierLabel: "高级会员",
      unlimited: false,
      maxBytes: ultraMb * MB,
      maxFiles: null, // 高级付费用户不限文件数
    };
  }

  if (plan === "premium_m" || plan === "premium_y" || plan === "lifetime_premium") {
    const premiumMb = readPositiveIntEnv("IMPORT_QUOTA_PREMIUM_MB", 2048); // 2 GB
    const premiumFiles = readPositiveIntEnv("IMPORT_QUOTA_PREMIUM_FILES", 1000);
    return {
      tier: "premium",
      tierLabel: "标准会员",
      unlimited: false,
      maxBytes: premiumMb * MB,
      maxFiles: premiumFiles,
    };
  }

  const freeMb = readPositiveIntEnv("IMPORT_QUOTA_FREE_MB", 300); // 300 MB
  const freeFiles = readPositiveIntEnv("IMPORT_QUOTA_FREE_FILES", 200);
  return {
    tier: "free",
    tierLabel: "免费版",
    unlimited: false,
    maxBytes: freeMb * MB,
    maxFiles: freeFiles,
  };
}

function formatCapacity(bytes: number): string {
  if (bytes >= 1024 * MB) {
    return `${(bytes / (1024 * MB)).toFixed(bytes % (1024 * MB) === 0 ? 0 : 2)} GB`;
  }
  return `${(bytes / MB).toFixed(1)} MB`;
}

export async function getUserImportStorageQuotaSummary(userId: string): Promise<StorageQuotaSummary> {
  const [admin, user, usage] = await Promise.all([
    findAdminUser(userId).catch(() => null),
    prisma.user.findUnique({
      where: { id: userId },
      select: {
        plan: true,
        creditSource: true,
        creditBalanceMinor: true,
        planExpiresAt: true,
        lastRefillAt: true,
      },
    }),
    prisma.importedDocument.aggregate({
      where: { userId },
      _sum: { sizeBytes: true },
      _count: { id: true },
    }),
  ]);

  const currentPlan: Plan = user ? activePlan(user) : "free";
  const limits = getQuotaLimitsForPlan(currentPlan, Boolean(admin));

  return {
    ...limits,
    usedBytes: usage._sum.sizeBytes ?? 0,
    usedFiles: usage._count.id ?? 0,
  };
}

export async function checkUserImportStorageQuota(
  userId: string,
  incomingBytes: number
): Promise<StorageQuotaCheckResult> {
  const summary = await getUserImportStorageQuotaSummary(userId);
  if (summary.unlimited) {
    return {
      allowed: true,
      usedBytes: summary.usedBytes,
      maxBytes: null,
      usedFiles: summary.usedFiles,
      maxFiles: null,
    };
  }

  const safeIncoming = Number.isFinite(incomingBytes) && incomingBytes > 0 ? incomingBytes : 0;

  if (summary.maxFiles !== null && summary.usedFiles + 1 > summary.maxFiles) {
    return {
      allowed: false,
      reason: "file_count_exceeded",
      message: `云端文件数量已达上限（${summary.usedFiles}/${summary.maxFiles}），请移出部分云端文件或升级方案`,
      usedBytes: summary.usedBytes,
      maxBytes: summary.maxBytes,
      usedFiles: summary.usedFiles,
      maxFiles: summary.maxFiles,
    };
  }

  if (summary.maxBytes !== null && summary.usedBytes + safeIncoming > summary.maxBytes) {
    return {
      allowed: false,
      reason: "storage_quota_exceeded",
      message: `云端空间不足（已用 ${formatCapacity(summary.usedBytes)} / ${formatCapacity(summary.maxBytes)}），请将部分文件移出云端或升级方案`,
      usedBytes: summary.usedBytes,
      maxBytes: summary.maxBytes,
      usedFiles: summary.usedFiles,
      maxFiles: summary.maxFiles,
    };
  }

  return {
    allowed: true,
    usedBytes: summary.usedBytes,
    maxBytes: summary.maxBytes,
    usedFiles: summary.usedFiles,
    maxFiles: summary.maxFiles,
  };
}
