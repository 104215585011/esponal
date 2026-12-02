// Timestamp: 2026-12-02 09:06
import Constants from "expo-constants";

import { apiFetch } from "@/api/client";

export type AppVersionInfo = {
  latestVersion: string;
  downloadUrl: string | null;
  notes: string;
  publishedAt: string | null;
  releaseUrl: string | null;
  channel?: "stable" | "beta";
  isPrerelease?: boolean;
};

/** 当前安装的版本(来自 app.json 的 version,构建时写死进包) */
export function currentVersion(): string {
  return Constants.expoConfig?.version ?? "0.0.0";
}

/**
 * 比较 SemVer 版本号（支持 -beta.N / -rc.N 预发布后缀）：
 * 1.1.0 > 1.1.0-rc.1 > 1.1.0-beta.10 > 1.1.0-beta.2 > 1.1.0-beta.1 > 1.0.41。
 * 返回 1 表示 a 更新，0 表示相同，-1 表示 a 更旧。
 */
export function compareVersion(a: string, b: string): number {
  const [coreA = "", preA = ""] = a.split("-", 2);
  const [coreB = "", preB = ""] = b.split("-", 2);
  const pa = coreA.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = coreB.split(".").map((n) => Number.parseInt(n, 10) || 0);

  for (let i = 0; i < 3; i += 1) {
    const na = pa[i] ?? 0;
    const nb = pb[i] ?? 0;
    if (na > nb) return 1;
    if (na < nb) return -1;
  }

  if (!preA && !preB) return 0;
  if (!preA) return 1;
  if (!preB) return -1;

  const idsA = preA.split(".");
  const idsB = preB.split(".");
  const len = Math.max(idsA.length, idsB.length);
  for (let i = 0; i < len; i += 1) {
    const segA = idsA[i];
    const segB = idsB[i];
    if (segA === undefined) return -1;
    if (segB === undefined) return 1;
    const numA = /^\d+$/.test(segA) ? Number(segA) : null;
    const numB = /^\d+$/.test(segB) ? Number(segB) : null;
    if (numA !== null && numB !== null) {
      if (numA > numB) return 1;
      if (numA < numB) return -1;
    } else if (segA !== segB) {
      return segA > segB ? 1 : -1;
    }
  }
  return 0;
}

export async function fetchLatestVersion(): Promise<AppVersionInfo> {
  return apiFetch<AppVersionInfo>("/api/mobile/app-version");
}

export type UpdateCheckResult = {
  hasUpdate: boolean;
  current: string;
  latest: AppVersionInfo;
};

export async function checkForUpdate(): Promise<UpdateCheckResult> {
  const current = currentVersion();
  const latest = await fetchLatestVersion();

  return {
    hasUpdate: compareVersion(latest.latestVersion, current) > 0,
    current,
    latest
  };
}
