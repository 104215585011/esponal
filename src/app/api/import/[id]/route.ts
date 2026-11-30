// Timestamp: 2026-11-30 21:21
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { getAuthedUserId } from "@/lib/api-auth";
import { getAuthOptions } from "@/lib/auth";
import {
  deleteImportedDocumentForUser,
  getImportedDocumentByIdForUser,
  listImportedAudioSiblingsForUser,
  updateImportedDocumentMeta
} from "@/lib/import/service";
import { presignDelete, presignGet } from "@/lib/storage/cos";

function getUserId(session: unknown) {
  const maybeSession = session as { user?: { id?: unknown } } | null;
  return maybeSession?.user && typeof maybeSession.user.id === "string"
    ? maybeSession.user.id
    : null;
}

export async function GET(
  request: Request,
  context: { params: { id: string } },
) {
  const userId =
    (await getAuthedUserId(request)) ??
    getUserId(await getServerSession(getAuthOptions()));

  if (!userId) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const document = await getImportedDocumentByIdForUser(userId, context.params.id);

  if (!document) {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }

  let streamUrl: string | null = null;
  let siblings: Awaited<ReturnType<typeof listImportedAudioSiblingsForUser>> = [];

  if (document.kind === "audio") {
    if (!document.ossKey.startsWith("inline/")) {
      try {
        streamUrl = await presignGet({
          key: document.ossKey,
          responseContentType: document.mimeType || "audio/mpeg",
          expiresSeconds: 7200,
        });
      } catch {
        streamUrl = `/api/import/${document.id}/file`;
      }
    } else {
      streamUrl = `/api/import/${document.id}/file`;
    }
    siblings = await listImportedAudioSiblingsForUser(userId, document.folder, document.language);
  }

  return NextResponse.json({
    document,
    streamUrl,
    siblings,
  });
}

export async function PATCH(
  request: Request,
  context: { params: { id: string } },
) {
  const userId =
    (await getAuthedUserId(request)) ??
    getUserId(await getServerSession(getAuthOptions()));

  if (!userId) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  let body: { title?: unknown; folder?: unknown; durationSec?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const updated = await updateImportedDocumentMeta({
    userId,
    documentId: context.params.id,
    title: typeof body.title === "string" ? body.title : undefined,
    folder:
      body.folder === null
        ? null
        : typeof body.folder === "string"
          ? body.folder
          : undefined,
    durationSec:
      typeof body.durationSec === "number" && Number.isFinite(body.durationSec)
        ? body.durationSec
        : undefined,
  });

  if (!updated) {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }

  return NextResponse.json({ document: updated });
}

export async function DELETE(
  request: Request,
  context: { params: { id: string } },
) {
  const userId =
    (await getAuthedUserId(request)) ??
    getUserId(await getServerSession(getAuthOptions()));

  if (!userId) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const document = await getImportedDocumentByIdForUser(userId, context.params.id);

  if (!document) {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }

  let storageDeleted = document.ossKey.startsWith("inline/");
  if (!storageDeleted) {
    try {
      const url = await presignDelete({ key: document.ossKey });
      const response = await fetch(url, { method: "DELETE", cache: "no-store" });
      storageDeleted = response.ok || response.status === 404;
    } catch (error) {
      console.warn("Imported document storage delete failed; removing metadata only", error);
    }
  }

  const deleted = await deleteImportedDocumentForUser(userId, context.params.id);

  return NextResponse.json({
    deleted: Boolean(deleted),
    storageDeleted,
  });
}
