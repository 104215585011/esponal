// Timestamp: 2026-12-03 18:16
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { getAdminAccess } from "@/lib/admin";
import {
  getStoragePublicDiagnostics,
  presignDelete,
  presignGet,
  presignPut,
} from "@/lib/storage/cos";

export const dynamic = "force-dynamic";

function respond(value: unknown, status = 200) {
  return NextResponse.json(value, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

function parseOssXmlError(body: string) {
  const code = /<Code>([^<]+)<\/Code>/i.exec(body)?.[1]?.trim();
  const message = /<Message>([^<]+)<\/Message>/i.exec(body)?.[1]?.trim();
  if (!code && !message) return body.trim().slice(0, 160);
  return [code, message].filter(Boolean).join(": ");
}

export async function POST(request: Request) {
  const access = await getAdminAccess(request);
  if (!access.user) {
    return respond({ error: "需要管理员权限" }, access.signedIn ? 403 : 401);
  }

  const body = (await request.json().catch(() => ({}))) as {
    action?: unknown;
    key?: unknown;
  };

  if (body.action === "cleanup" && typeof body.key === "string" && body.key.startsWith("tmp-asr/_admin-test/")) {
    try {
      const delUrl = await presignDelete({ key: body.key, expiresSeconds: 60 });
      await fetch(delUrl, { method: "DELETE", signal: AbortSignal.timeout(8_000) });
    } catch {
      // best effort
    }
    return respond({ ok: true });
  }

  const diagnostics = getStoragePublicDiagnostics();
  if (diagnostics.provider === "none") {
    return respond({
      ok: false,
      diagnostics,
      error: "未检测到 OSS / COS 环境变量（需配置 OSS_BUCKET / OSS_REGION / OSS_ACCESS_KEY_ID / OSS_ACCESS_KEY_SECRET）",
    });
  }

  const key = `tmp-asr/_admin-test/${randomUUID().replace(/-/g, "")}.txt`;
  const contentType = "text/plain";
  const payload = "oss-ping-ok";

  const result: {
    ok: boolean;
    diagnostics: typeof diagnostics;
    serverPut: { ok: boolean; status: number; ms: number; error?: string };
    serverGet: { ok: boolean; status: number; ms: number; error?: string };
    serverDelete: { ok: boolean; status: number; ms: number };
    browserTestUrl?: string;
    browserTestKey?: string;
    browserTestContentType?: string;
  } = {
    ok: false,
    diagnostics,
    serverPut: { ok: false, status: 0, ms: 0 },
    serverGet: { ok: false, status: 0, ms: 0 },
    serverDelete: { ok: false, status: 0, ms: 0 },
  };

  const tPut = Date.now();
  try {
    const putUrl = await presignPut({ key, contentType, expiresSeconds: 120 });
    const putRes = await fetch(putUrl, {
      method: "PUT",
      headers: { "Content-Type": contentType },
      body: payload,
      signal: AbortSignal.timeout(12_000),
    });
    const text = putRes.ok ? "" : await putRes.text().catch(() => "");
    result.serverPut = {
      ok: putRes.ok,
      status: putRes.status,
      ms: Date.now() - tPut,
      ...(putRes.ok ? {} : { error: parseOssXmlError(text) }),
    };
  } catch (err) {
    result.serverPut = {
      ok: false,
      status: 0,
      ms: Date.now() - tPut,
      error: err instanceof Error ? err.message : "network error",
    };
  }

  if (result.serverPut.ok) {
    const tGet = Date.now();
    try {
      const getUrl = await presignGet({ key, expiresSeconds: 120 });
      const getRes = await fetch(getUrl, { signal: AbortSignal.timeout(12_000) });
      const text = await getRes.text().catch(() => "");
      const ok = getRes.ok && text === payload;
      result.serverGet = {
        ok,
        status: getRes.status,
        ms: Date.now() - tGet,
        ...(ok ? {} : { error: parseOssXmlError(text) }),
      };
    } catch (err) {
      result.serverGet = {
        ok: false,
        status: 0,
        ms: Date.now() - tGet,
        error: err instanceof Error ? err.message : "network error",
      };
    }

    const tDel = Date.now();
    try {
      const delUrl = await presignDelete({ key, expiresSeconds: 120 });
      const delRes = await fetch(delUrl, {
        method: "DELETE",
        signal: AbortSignal.timeout(10_000),
      });
      result.serverDelete = {
        ok: delRes.ok,
        status: delRes.status,
        ms: Date.now() - tDel,
      };
    } catch {
      result.serverDelete = { ok: false, status: 0, ms: Date.now() - tDel };
    }

    try {
      const browserKey = `tmp-asr/_admin-test/browser-${randomUUID().replace(/-/g, "")}.txt`;
      result.browserTestUrl = await presignPut({
        key: browserKey,
        contentType,
        expiresSeconds: 120,
      });
      result.browserTestKey = browserKey;
      result.browserTestContentType = contentType;
    } catch {
      // ignore
    }
  }

  result.ok = result.serverPut.ok && result.serverGet.ok;
  return respond(result);
}
