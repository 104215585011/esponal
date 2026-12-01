// Timestamp: 2026-12-01 15:25
import { findAdminUser } from "@/lib/admin";
import { activePlan } from "@/lib/credits/runtime";
import { prisma } from "@/lib/prisma";

const MB = 1024 * 1024;

function readPositiveIntEnv(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export type StorageQuotaCheckResult = {
  allowed: boolean;
  reason?: "storage_quota_exceeded" | "file_count_exceeded";
  message?: string;
  usedBytes: number;
  maxBytes: number;
  usedFiles: number;
  maxFiles: number;
};

function formatMb(bytes: number): string {
  return `${(bytes / MB).toFixed(1)} MB`;
}

export async function checkUserImportStorageQuota(
  userId: string,
  incomingBytes: number
): Promise<StorageQuotaCheckResult> {
  const admin = await findAdminUser(userId).catch(() => null);
  if (admin) {
    return {
      allowed: true,
      usedBytes: 0,
      maxBytes: Number.MAX_SAFE_INTEGER,
      usedFiles: 0,
      maxFiles: Number.MAX_SAFE_INTEGER,
    };
  }

  const [user, usage] = await Promise.all([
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

  const currentPlan = user ? activePlan(user) : "free";
  const isPaid = currentPlan !== "free";

  const maxBytes =
    readPositiveIntEnv(
      isPaid ? "IMPORT_QUOTA_PAID_MB" : "IMPORT_QUOTA_FREE_MB",
      isPaid ? 1024 : 100
    ) * MB;
  const maxFiles = readPositiveIntEnv(
    isPaid ? "IMPORT_QUOTA_PAID_FILES" : "IMPORT_QUOTA_FREE_FILES",
    isPaid ? 500 : 50
  );

  const usedBytes = usage._sum.sizeBytes ?? 0;
  const usedFiles = usage._count.id ?? 0;
  const safeIncoming = Number.isFinite(incomingBytes) && incomingBytes > 0 ? incomingBytes : 0;

  if (usedFiles + 1 > maxFiles) {
    return {
      allowed: false,
      reason: "file_count_exceeded",
      message: `云端文件数量已达上限（${usedFiles}/${maxFiles}），请先删除旧文件后再上传`,
      usedBytes,
      maxBytes,
      usedFiles,
      maxFiles,
    };
  }

  if (usedBytes + safeIncoming > maxBytes) {
    return {
      allowed: false,
      reason: "storage_quota_exceeded",
      message: `云端空间不足（已用 ${formatMb(usedBytes)} / ${formatMb(maxBytes)}），请先删除旧文件或升级方案`,
      usedBytes,
      maxBytes,
      usedFiles,
      maxFiles,
    };
  }

  return {
    allowed: true,
    usedBytes,
    maxBytes,
    usedFiles,
    maxFiles,
  };
}
