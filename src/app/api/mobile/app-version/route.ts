// Timestamp: 2026-12-02 09:05
import { NextResponse } from "next/server";
import { findAdminUser } from "@/lib/admin";
import { getOptionalUserId } from "@/lib/api-auth";
import { redis } from "@/lib/redis";

/**
 * GET /api/mobile/app-version
 *
 * 给 App 做「检查更新」用。数据直接从 GitHub Releases 读,不做人工维护
 * ——只要发新版 release,App 就能感知到。
 *
 * 通道策略：
 * - 普通用户 / 未登录：走 stable 通道，严格跳过 draft 和 prerelease；
 * - 管理员账号：走 beta 通道，包含 prerelease（内测包）和正式版，按 SemVer 取最高版本。
 *
 * GitHub 匿名 API 限流 60 次/小时，单次请求同时计算 stable 与 beta 结果并缓存 5 分钟。
 */

const REPO = "104215585011/esponal";
const CACHE_KEY = "mobile:app-version:v2";
const CACHE_TTL_SEC = 60 * 5;

type ReleaseChannel = "stable" | "beta";

type VersionPayload = {
  latestVersion: string;
  downloadUrl: string | null;
  notes: string;
  publishedAt: string | null;
  releaseUrl: string | null;
  channel: ReleaseChannel;
  isPrerelease: boolean;
};

type CachedChannels = {
  at: number;
  stable: VersionPayload | null;
  beta: VersionPayload | null;
};

type GitHubRelease = {
  tag_name?: string;
  name?: string;
  body?: string;
  draft?: boolean;
  prerelease?: boolean;
  published_at?: string;
  html_url?: string;
  assets?: Array<{ browser_download_url?: string; name?: string }>;
};

/** "mobile-v1.1.0-beta.1" → "1.1.0-beta.1"，"mobile-v1.0.41" → "1.0.41" */
function parseVersion(tagName: string) {
  const match = /v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(tagName);
  if (!match) return null;
  return match[4]
    ? `${match[1]}.${match[2]}.${match[3]}-${match[4]}`
    : `${match[1]}.${match[2]}.${match[3]}`;
}

/**
 * 数值比较 SemVer 版本号（降序）：
 * 1.1.0 > 1.1.0-rc.1 > 1.1.0-beta.10 > 1.1.0-beta.2 > 1.0.10 > 1.0.9。
 * 不能拿字符串比，"1.0.10" < "1.0.9" 是字典序陷阱。
 */
function compareVersionDesc(a: string, b: string) {
  const [coreA = "", preA = ""] = a.split("-", 2);
  const [coreB = "", preB = ""] = b.split("-", 2);
  const pa = coreA.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = coreB.split(".").map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i += 1) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pb[i] ?? 0) - (pa[i] ?? 0);
  }
  if (!preA && !preB) return 0;
  if (!preA) return -1;
  if (!preB) return 1;
  const idsA = preA.split(".");
  const idsB = preB.split(".");
  const len = Math.max(idsA.length, idsB.length);
  for (let i = 0; i < len; i += 1) {
    const segA = idsA[i];
    const segB = idsB[i];
    if (segA === undefined) return 1;
    if (segB === undefined) return -1;
    const numA = /^\d+$/.test(segA) ? Number(segA) : null;
    const numB = /^\d+$/.test(segB) ? Number(segB) : null;
    if (numA !== null && numB !== null) {
      if (numA !== numB) return numB - numA;
    } else if (segA !== segB) {
      return segA < segB ? 1 : -1;
    }
  }
  return 0;
}

function toVersionPayload(
  candidate: GitHubRelease | undefined,
  channel: ReleaseChannel
): VersionPayload | null {
  if (!candidate) return null;
  const version = parseVersion(candidate.tag_name ?? "");
  if (!version) return null;

  const apk = candidate.assets?.find((asset) =>
    asset.name?.toLowerCase().endsWith(".apk")
  );

  /**
   * 发布脚本是"先建 release,再传 apk",这中间有几秒到几十秒的空窗。
   * 如果这期间有人点了「检查更新」,assets 还是空的,会缓存一个 downloadUrl:null,
   * App 端点了下载就报"没有下载地址"。这里按约定文件名兜一个直链出来。
   */
  const tag = candidate.tag_name ?? "";
  const fallbackUrl = `https://github.com/${REPO}/releases/download/${tag}/esponal-v${version}.apk`;

  return {
    latestVersion: version,
    downloadUrl: apk?.browser_download_url ?? fallbackUrl,
    notes: (candidate.body ?? candidate.name ?? "").trim().slice(0, 500),
    publishedAt: candidate.published_at ?? null,
    releaseUrl: candidate.html_url ?? null,
    channel,
    isPrerelease: Boolean(candidate.prerelease) || version.includes("-")
  };
}

async function fetchFromGitHub(): Promise<{
  stable: VersionPayload | null;
  beta: VersionPayload | null;
} | null> {
  try {
    const res = await fetch(
      `https://api.github.com/repos/${REPO}/releases?per_page=20`,
      {
        headers: {
          Accept: "application/vnd.github+json",
          "User-Agent": "esponal-app-version-check"
        },
        // 自己管缓存,不用 Next 的 fetch 缓存
        cache: "no-store"
      }
    );

    if (!res.ok) return null;

    const releases = (await res.json()) as GitHubRelease[];

    // 不能只取列表第一条:GitHub 的 releases 排序按 tag 字典序,
    // "1.0.10" 会被排在 "1.0.9" 后面,这里自己按数值取最大。
    const mobileReleases = releases
      .map((release) => ({
        release,
        version: parseVersion(release.tag_name ?? "")
      }))
      .filter(
        (item) =>
          item.version !== null &&
          !item.release.draft &&
          // 只认移动端 tag,避免将来 Web 端的 release 被误当成 App 版本
          (item.release.tag_name ?? "").startsWith("mobile-v")
      )
      .sort((a, b) => compareVersionDesc(a.version!, b.version!));

    const stableCandidate = mobileReleases.find(
      (item) => !item.release.prerelease && !item.version!.includes("-")
    )?.release;
    const betaCandidate = mobileReleases[0]?.release;

    return {
      stable: toVersionPayload(stableCandidate, "stable"),
      beta: toVersionPayload(betaCandidate, "beta")
    };
  } catch {
    return null;
  }
}

/**
 * 版本号必须是最新的,且不同身份(管理员 vs 普通用户)可能拿到不同通道,
 * 因此显式禁掉边缘缓存并声明 Vary。
 */
export const dynamic = "force-dynamic";
export const revalidate = 0;

const NO_STORE = {
  "Cache-Control": "no-store, max-age=0, must-revalidate",
  Vary: "Authorization, Cookie"
};

export async function GET(request: Request) {
  let channel: ReleaseChannel = "stable";
  try {
    const userId = await getOptionalUserId(request);
    if (userId && (await findAdminUser(userId))) {
      channel = "beta";
    }
  } catch {
    channel = "stable";
  }

  // 1. 先看缓存(缓存值自带写入时间,超过 TTL 就当没有——不依赖 Redis 的 EX 语义)
  try {
    const cached = await redis.get(CACHE_KEY);
    if (typeof cached === "string") {
      const entry = JSON.parse(cached) as Partial<CachedChannels>;
      const age = Date.now() - (entry.at ?? 0);
      if (age >= 0 && age < CACHE_TTL_SEC * 1000) {
        const payload = channel === "beta" ? (entry.beta ?? entry.stable) : entry.stable;
        if (payload) {
          return NextResponse.json(payload, {
            headers: {
              ...NO_STORE,
              "X-Version-Source": "cache",
              "X-Version-Channel": channel
            }
          });
        }
      }
    }
  } catch {
    // Redis 异常不阻断
  }

  // 2. 读 GitHub
  const fromGithub = await fetchFromGitHub();

  if (fromGithub && (fromGithub.stable || fromGithub.beta)) {
    try {
      await redis.set(
        CACHE_KEY,
        JSON.stringify({
          at: Date.now(),
          stable: fromGithub.stable,
          beta: fromGithub.beta
        } satisfies CachedChannels),
        "EX",
        CACHE_TTL_SEC
      );
    } catch {
      // 写入失败不影响返回
    }

    const payload =
      channel === "beta" ? (fromGithub.beta ?? fromGithub.stable) : fromGithub.stable;
    if (payload) {
      return NextResponse.json(payload, {
        headers: {
          ...NO_STORE,
          "X-Version-Source": "github",
          "X-Version-Channel": channel
        }
      });
    }
  }

  // 3. 兜底:GitHub 不可用时返回已知最新正式版,避免 App 端「检查更新」直接报错
  return NextResponse.json(
    {
      latestVersion: "1.0.41",
      downloadUrl:
        "https://github.com/104215585011/esponal/releases/download/mobile-v1.0.41/esponal-v1.0.41.apk",
      notes: "",
      publishedAt: null,
      releaseUrl: "https://github.com/104215585011/esponal/releases",
      channel: "stable",
      isPrerelease: false
    } satisfies VersionPayload,
    {
      headers: {
        ...NO_STORE,
        "X-Version-Source": "fallback",
        "X-Version-Channel": "stable"
      }
    }
  );
}
