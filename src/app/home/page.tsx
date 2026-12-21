// Timestamp: 2026-12-21 14:57
import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

type HomeSearchParams = Record<string, string | string[] | undefined>;

/**
 * `/home` 仅保留作旧链接兼容，统一重定向至主仪表盘 `/` 并保留合法查询参数，避免维护两份首页逻辑。
 */
export default async function LegacyHomeRedirectPage({
  searchParams
}: {
  searchParams?: Promise<HomeSearchParams> | HomeSearchParams;
}) {
  const resolved = searchParams ? await searchParams : {};
  const qs = new URLSearchParams();
  for (const [key, val] of Object.entries(resolved)) {
    if (typeof val === "string" && val.trim()) {
      qs.set(key, val.trim());
    } else if (Array.isArray(val)) {
      for (const v of val) {
        if (typeof v === "string" && v.trim()) qs.append(key, v.trim());
      }
    }
  }
  const query = qs.toString();
  redirect(query ? `/?${query}` : "/");
}
