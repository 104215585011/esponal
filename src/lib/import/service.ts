// Timestamp: 2026-12-01 20:38
import type { ImportKind, Prisma } from "@prisma/client";
import { normalizeLanguage } from "@/lib/languages";
import { prisma } from "@/lib/prisma";
import type { AudioTranscriptCue } from "./audio-subtitles";

const importedDocumentSelect = {
  id: true,
  language: true,
  title: true,
  kind: true,
  ossKey: true,
  sizeBytes: true,
  unitCount: true,
  lastPosition: true,
  status: true,
  failReason: true,
  folder: true,
  mimeType: true,
  durationSec: true,
  createdAt: true,
  updatedAt: true,
} as const;

const importedDocumentDetailSelect = {
  ...importedDocumentSelect,
  transcript: true,
} as const;

const importedDocumentFileSelect = {
  ...importedDocumentDetailSelect,
  inlineContent: true,
} as const;

function normalizeFolder(folder?: string | null): string | null {
  const trimmed = typeof folder === "string" ? folder.trim().slice(0, 80) : "";
  return trimmed || null;
}

export async function createImportedDocument(input: {
  userId: string;
  language?: string;
  title: string;
  kind: ImportKind;
  ossKey: string;
  sizeBytes: number;
  inlineContent?: Buffer;
  unitCount?: number;
  folder?: string | null;
  mimeType?: string | null;
  durationSec?: number | null;
  lastPosition?: string | null;
  transcript?: AudioTranscriptCue[] | null;
}) {
  const safeTranscript = Array.isArray(input.transcript) && input.transcript.length > 0 ? input.transcript : undefined;
  return prisma.importedDocument.create({
    data: {
      userId: input.userId,
      language: normalizeLanguage(input.language),
      title: input.title,
      kind: input.kind,
      ossKey: input.ossKey,
      sizeBytes: input.sizeBytes,
      inlineContent: input.inlineContent,
      unitCount: safeTranscript ? safeTranscript.length : (input.unitCount ?? 0),
      lastPosition: typeof input.lastPosition === "string" && input.lastPosition.trim() ? input.lastPosition.trim().slice(0, 120) : "",
      folder: normalizeFolder(input.folder),
      mimeType: input.mimeType?.trim() || null,
      durationSec:
        typeof input.durationSec === "number" && Number.isFinite(input.durationSec) && input.durationSec > 0
          ? Math.round(input.durationSec)
          : null,
      ...(safeTranscript ? { transcript: safeTranscript as unknown as Prisma.InputJsonValue } : {}),
      status: "ready",
    },
    select: importedDocumentSelect,
  });
}

export async function getImportedDocumentFileByIdForUser(userId: string, documentId: string) {
  return prisma.importedDocument.findFirst({
    where: { id: documentId, userId },
    select: importedDocumentFileSelect,
  });
}

export async function listImportedDocumentsForUser(userId: string, language?: string) {
  return prisma.importedDocument.findMany({
    where: {
      userId,
      ...(language ? { language: normalizeLanguage(language) } : {})
    },
    orderBy: { createdAt: "desc" },
    select: importedDocumentSelect,
  });
}

export async function listImportedArticlesForUser(userId: string, language?: string) {
  const rows = await prisma.importedDocument.findMany({
    where: {
      userId,
      ...(language ? { language: normalizeLanguage(language) } : {}),
      status: "ready",
      kind: { in: ["pdf", "epub"] },
    },
    orderBy: { createdAt: "desc" },
    select: importedDocumentSelect,
  });
  return rows.map((row) => ({
    ...row,
    kind: row.kind === "epub" ? ("epub" as const) : ("pdf" as const),
  }));
}

export async function listImportedAudioSiblingsForUser(
  userId: string,
  folder: string | null | undefined,
  language?: string
) {
  return prisma.importedDocument.findMany({
    where: {
      userId,
      kind: "audio",
      status: "ready",
      ...(folder ? { folder } : { folder: null }),
      ...(language ? { language: normalizeLanguage(language) } : {})
    },
    orderBy: [{ title: "asc" }, { createdAt: "asc" }],
    select: {
      id: true,
      title: true,
      folder: true,
      durationSec: true,
      unitCount: true,
      lastPosition: true,
      language: true,
    },
  });
}

export async function getImportedDocumentByIdForUser(userId: string, documentId: string) {
  return prisma.importedDocument.findFirst({
    where: { id: documentId, userId },
    select: importedDocumentDetailSelect,
  });
}

export async function deleteImportedDocumentForUser(userId: string, documentId: string) {
  const document = await prisma.importedDocument.findFirst({
    where: { id: documentId, userId },
    select: importedDocumentSelect,
  });

  if (!document) {
    return null;
  }

  await prisma.importedDocument.delete({
    where: { id: document.id },
  });

  return document;
}

export async function updateImportedDocumentProgress(input: {
  userId: string;
  documentId: string;
  lastPosition: string;
  unitCount?: number;
  durationSec?: number;
}) {
  const document = await prisma.importedDocument.findFirst({
    where: { id: input.documentId, userId: input.userId },
    select: { id: true },
  });

  if (!document) {
    return null;
  }

  return prisma.importedDocument.update({
    where: { id: document.id },
    data: {
      lastPosition: input.lastPosition,
      ...(typeof input.unitCount === "number" ? { unitCount: input.unitCount } : {}),
      ...(typeof input.durationSec === "number" && Number.isFinite(input.durationSec) && input.durationSec > 0
        ? { durationSec: Math.round(input.durationSec) }
        : {}),
    },
    select: importedDocumentSelect,
  });
}

export async function updateImportedDocumentTranscript(input: {
  userId: string;
  documentId: string;
  transcript: AudioTranscriptCue[];
  durationSec?: number;
}) {
  const document = await prisma.importedDocument.findFirst({
    where: { id: input.documentId, userId: input.userId },
    select: { id: true },
  });

  if (!document) {
    return null;
  }

  return prisma.importedDocument.update({
    where: { id: document.id },
    data: {
      transcript: input.transcript as unknown as Prisma.InputJsonValue,
      unitCount: input.transcript.length,
      ...(typeof input.durationSec === "number" && Number.isFinite(input.durationSec) && input.durationSec > 0
        ? { durationSec: Math.round(input.durationSec) }
        : {}),
    },
    select: importedDocumentDetailSelect,
  });
}

export async function updateImportedDocumentMeta(input: {
  userId: string;
  documentId: string;
  title?: string;
  folder?: string | null;
  durationSec?: number;
}) {
  const document = await prisma.importedDocument.findFirst({
    where: { id: input.documentId, userId: input.userId },
    select: { id: true },
  });

  if (!document) {
    return null;
  }

  const data: Prisma.ImportedDocumentUpdateInput = {};
  if (typeof input.title === "string" && input.title.trim()) {
    data.title = input.title.trim().slice(0, 120);
  }
  if (input.folder !== undefined) {
    data.folder = normalizeFolder(input.folder);
  }
  if (typeof input.durationSec === "number" && Number.isFinite(input.durationSec) && input.durationSec > 0) {
    data.durationSec = Math.round(input.durationSec);
  }

  return prisma.importedDocument.update({
    where: { id: document.id },
    data,
    select: importedDocumentDetailSelect,
  });
}
