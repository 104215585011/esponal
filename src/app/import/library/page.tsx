// Timestamp: 2026-12-01 20:50
import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft, FileText, Headphones } from "lucide-react";
import { getServerSession } from "next-auth";
import { SiteHeader } from "@/app/components/web/SiteHeader";
import { getAuthOptions } from "@/lib/auth";
import { getUserImportStorageQuotaSummary } from "@/lib/import/quota";
import { listImportedDocumentsForUser } from "@/lib/import/service";
import { AudioAlbumShelf, type AudioAlbumGroup } from "./AudioAlbumShelf";
import { ImportDeleteButton } from "./ImportDeleteButton";
import { UnifiedFolderBookshelf, type CloudShelfDocument } from "./UnifiedFolderBookshelf";

export const dynamic = "force-dynamic";

type ImportedDocument = Awaited<ReturnType<typeof listImportedDocumentsForUser>>[number];

function getUserId(session: unknown) {
  const maybeSession = session as { user?: { id?: unknown } } | null;
  return maybeSession?.user && typeof maybeSession.user.id === "string"
    ? maybeSession.user.id
    : null;
}

function formatKind(kind: string) {
  if (kind === "audio") return "音频";
  return kind === "epub" ? "EPUB" : "PDF";
}

function formatSize(sizeBytes: number) {
  if (sizeBytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(sizeBytes / 1024))} KB`;
  }
  return `${(sizeBytes / 1024 / 1024).toFixed(1)} MB`;
}

function parseAudioPosSec(lastPosition: string): number {
  const m = /^audio:(\d+(?:\.\d+)?)$/.exec(lastPosition || "");
  return m ? Math.floor(Number(m[1])) : 0;
}

function groupAudioByFolder(audios: ImportedDocument[]): AudioAlbumGroup[] {
  const map = new Map<string, ImportedDocument[]>();
  for (const doc of audios) {
    const key = doc.folder?.trim() || "单条音频";
    const list = map.get(key) ?? [];
    list.push(doc);
    map.set(key, list);
  }
  return Array.from(map.entries()).map(([folderName, items]) => ({
    folderName,
    items: [...items]
      .sort((a, b) => a.title.localeCompare(b.title, "zh-CN", { numeric: true }))
      .map((doc) => ({
        id: doc.id,
        title: doc.title,
        sizeBytes: doc.sizeBytes,
        durationSec: doc.durationSec,
        unitCount: doc.unitCount,
        lastPosition: doc.lastPosition,
        updatedAtIso: doc.updatedAt.toISOString(),
      })),
  }));
}

function groupImportedDocuments(documents: ImportedDocument[]) {
  return [
    {
      key: "failed",
      title: "导入失败",
      description: "这些记录没有可读原件，可以删除后重新导入。",
      documents: documents.filter((document) => document.status === "failed"),
    },
    {
      key: "pdf",
      title: "PDF 文件",
      description: "保留原版页面，适合教材、讲义和扫描版资料。",
      documents: documents.filter((document) => document.status !== "failed" && document.kind === "pdf"),
    },
    {
      key: "epub",
      title: "EPUB 文件",
      description: "适合电子书和长篇文本阅读。",
      documents: documents.filter((document) => document.status !== "failed" && document.kind === "epub"),
    },
  ].filter((group) => group.documents.length > 0);
}

function progressWidth(document: ImportedDocument) {
  if (document.kind === "audio") {
    const pos = parseAudioPosSec(document.lastPosition);
    if (pos <= 0) return "4%";
    if (document.durationSec && document.durationSec > 0) {
      return `${Math.min(100, Math.max(6, Math.round((pos / document.durationSec) * 100)))}%`;
    }
    return "35%";
  }
  return document.lastPosition ? "35%" : "6%";
}

export default async function ImportLibraryPage() {
  const session = await getServerSession(getAuthOptions());
  const userId = getUserId(session);

  if (!userId) {
    redirect("/auth/sign-in?callbackUrl=/import/library");
  }

  const [documents, storageQuota] = await Promise.all([
    listImportedDocumentsForUser(userId),
    getUserImportStorageQuotaSummary(userId),
  ]);
  const failedGroups = groupImportedDocuments(documents).filter((group) => group.key === "failed");
  const cloudShelfDocs: CloudShelfDocument[] = documents
    .filter((document) => document.status !== "failed")
    .map((doc) => ({
      id: doc.id,
      title: doc.title,
      kind: doc.kind,
      status: doc.status,
      failReason: doc.failReason,
      sizeBytes: doc.sizeBytes,
      unitCount: doc.unitCount,
      lastPosition: doc.lastPosition,
      folder: doc.folder,
      mimeType: doc.mimeType,
      durationSec: doc.durationSec,
      language: doc.language,
      updatedAtIso: doc.updatedAt.toISOString(),
    }));
  void groupAudioByFolder;
  void formatKind;
  void formatSize;
  void progressWidth;
  void AudioAlbumShelf;
  void FileText;
  void Headphones;

  return (
    <main className="min-h-screen bg-app pb-24">
      <SiteHeader />
      <section className="mx-auto max-w-app-shell px-4 py-5 md:py-8">
        <header className="mb-6 md:mb-7">
          <Link
            className="inline-flex min-h-[44px] items-center gap-2 rounded-full text-sm font-semibold text-zinc-600 active:text-zinc-900"
            href="/import"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden />
            返回导入入口
          </Link>
          <p className="mt-2 text-xs font-semibold uppercase tracking-[0.16em] text-brand-600">
            Import Library
          </p>
          <h1 className="mt-2 text-[30px] font-semibold leading-tight tracking-tight text-zinc-900 md:text-[32px]">
            我的导入库
          </h1>
          <p className="mt-1.5 max-w-2xl text-sm leading-6 text-zinc-500">
            导入的文件与单级文件夹默认保存在本机（不占云端空间）；你可以随时将任意文件一键加入云端实现跨设备同步，或移出云端释放空间。
          </p>
        </header>

        <UnifiedFolderBookshelf
          userId={userId}
          initialCloudDocuments={cloudShelfDocs}
          initialQuota={storageQuota}
        />

        {failedGroups.map((group) => (
          <section className="mt-8" key={group.key}>
            <h2 className="mb-3 text-base font-bold text-zinc-900">{group.title}</h2>
            <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 lg:grid-cols-3">
              {group.documents.map((document) => (
                <article
                  className="relative flex min-h-[120px] flex-col gap-2 rounded-2xl border border-red-200 bg-red-50/30 p-4 shadow-card hover:border-brand-300"
                  key={document.id}
                >
                  <div className="absolute right-4 top-4">
                    <ImportDeleteButton documentId={document.id} title={document.title} tone="danger" />
                  </div>
                  <div className="pr-12">
                    <Link className="font-display text-base font-bold text-zinc-900 line-clamp-2" href={`/import/${document.id}`}>
                      {document.title}
                    </Link>
                    <p className="mt-1 text-xs font-medium text-red-500">
                      {document.status === "failed" ? (document.failReason ?? "导入失败") : formatSize(document.sizeBytes)}
                    </p>
                  </div>
                </article>
              ))}
            </div>
          </section>
        ))}
      </section>
    </main>
  );
}
