// Timestamp: 2026-11-30 21:25
import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft, FileText, FolderOpen, Headphones } from "lucide-react";
import { getServerSession } from "next-auth";
import { SiteHeader } from "@/app/components/web/SiteHeader";
import { getAuthOptions } from "@/lib/auth";
import { listImportedDocumentsForUser } from "@/lib/import/service";
import { ImportDeleteButton } from "./ImportDeleteButton";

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

function formatClock(seconds?: number | null) {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return "";
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

function parseAudioPosSec(lastPosition: string): number {
  const m = /^audio:(\d+(?:\.\d+)?)$/.exec(lastPosition || "");
  return m ? Math.floor(Number(m[1])) : 0;
}

function groupAudioByFolder(audios: ImportedDocument[]) {
  const map = new Map<string, ImportedDocument[]>();
  for (const doc of audios) {
    const key = doc.folder?.trim() || "单条音频";
    const list = map.get(key) ?? [];
    list.push(doc);
    map.set(key, list);
  }
  return Array.from(map.entries()).map(([folderName, items]) => ({
    folderName,
    items: [...items].sort((a, b) => a.title.localeCompare(b.title, "zh-CN", { numeric: true })),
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

  const documents = await listImportedDocumentsForUser(userId);
  const audioDocs = documents.filter((document) => document.status !== "failed" && document.kind === "audio");
  const audioAlbums = groupAudioByFolder(audioDocs);
  const groups = groupImportedDocuments(documents);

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
            管理你导入的教材音频、PDF 与 EPUB。音频支持按专辑分组精听、断点续播与双端字幕同步。
          </p>
        </header>

        {documents.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-zinc-200 bg-white p-8 text-center shadow-card">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-brand-50 text-brand-600">
              <FileText className="h-6 w-6" aria-hidden />
            </div>
            <h2 className="mt-4 text-base font-semibold text-zinc-900">还没有导入内容</h2>
            <p className="mt-1 text-sm text-zinc-500">从导入入口上传教材音频、EPUB 或 PDF 后，会在这里出现。</p>
          </div>
        ) : (
          <div className="space-y-8">
            {audioAlbums.length > 0 ? (
              <section>
                <div className="mb-4 flex items-end justify-between gap-3">
                  <div>
                    <h2 className="flex items-center gap-2 text-base font-bold text-zinc-900">
                      <Headphones className="h-4 w-4 text-brand-600" aria-hidden />
                      音频精听
                    </h2>
                    <p className="mt-1 text-xs leading-5 text-zinc-500">
                      按教材 / 专辑归组，支持盲听、单句循环、AI 双语字幕与点击查词。
                    </p>
                  </div>
                  <span className="rounded-full bg-brand-50 px-2.5 py-1 text-[11px] font-semibold text-brand-700">
                    {audioDocs.length} 条音频
                  </span>
                </div>

                <div className="space-y-5">
                  {audioAlbums.map((album) => (
                    <div
                      className="rounded-2xl border border-zinc-200 bg-white/80 p-4 shadow-card md:p-5"
                      key={album.folderName}
                    >
                      <div className="mb-3 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <FolderOpen className="h-4 w-4 text-brand-600" aria-hidden />
                          <h3 className="text-sm font-bold text-zinc-900">{album.folderName}</h3>
                        </div>
                        <span className="text-xs font-medium text-zinc-400">{album.items.length} 曲</span>
                      </div>

                      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
                        {album.items.map((document) => {
                          const posSec = parseAudioPosSec(document.lastPosition);
                          const durLabel = formatClock(document.durationSec);
                          return (
                            <article className="relative" key={document.id}>
                              <Link
                                className="flex min-h-[136px] flex-col gap-2.5 overflow-hidden rounded-2xl border border-zinc-200 bg-white p-4 pr-14 transition-all hover:border-brand-300 active:scale-[0.98] md:hover:-translate-y-[1px] md:hover:shadow-elevated"
                                href={`/import/${document.id}`}
                              >
                                <h4 className="font-display text-base font-bold text-zinc-900 line-clamp-2">
                                  {document.title}
                                </h4>
                                <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-medium text-zinc-500">
                                  <span className="rounded-full bg-brand-50 px-2 py-0.5 text-[10px] font-semibold text-brand-700">
                                    {formatKind(document.kind)}
                                  </span>
                                  {durLabel ? <span>{durLabel}</span> : null}
                                  <span>{formatSize(document.sizeBytes)}</span>
                                  {document.unitCount > 0 ? (
                                    <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] text-zinc-600">
                                      字幕 {document.unitCount} 句
                                    </span>
                                  ) : (
                                    <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] text-zinc-400">
                                      待生成字幕
                                    </span>
                                  )}
                                </div>
                                <p className="text-xs text-zinc-400">
                                  {posSec > 0 ? `上次听到 ${formatClock(posSec)}` : "点击开始精听"}
                                </p>
                                <div className="mt-auto h-1 overflow-hidden rounded-full bg-zinc-100">
                                  <div
                                    className="h-full rounded-full bg-brand-500"
                                    style={{ width: progressWidth(document) }}
                                  />
                                </div>
                              </Link>
                              <div className="absolute right-3 top-3">
                                <ImportDeleteButton documentId={document.id} title={document.title} />
                              </div>
                            </article>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            ) : null}

            {groups.map((group) => (
              <section key={group.key}>
                <div className="mb-3 flex items-end justify-between gap-3">
                  <div>
                    <h2 className="text-base font-bold text-zinc-900">{group.title}</h2>
                    <p className="mt-1 text-xs leading-5 text-zinc-500">{group.description}</p>
                  </div>
                  <span className="rounded-full bg-zinc-100 px-2.5 py-1 text-[11px] font-semibold text-zinc-500">
                    {group.documents.length}
                  </span>
                </div>

                <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 md:gap-4 lg:grid-cols-3">
                  {group.documents.map((document) => {
                    if (document.status === "failed") {
                      return (
                        <article
                          className="relative flex min-h-[156px] flex-col gap-3 rounded-2xl border border-red-200 bg-red-50/30 p-4 shadow-card transition-all active:scale-[0.98] md:p-5"
                          key={document.id}
                        >
                          <div className="absolute right-4 top-4">
                            <ImportDeleteButton documentId={document.id} title={document.title} tone="danger" />
                          </div>
                          <div className="pr-12">
                            <h3 className="font-display text-lg font-bold text-zinc-900 line-clamp-2">
                              {document.title}
                            </h3>
                            <p className="mt-2 text-sm font-medium text-red-500">
                              {document.failReason ?? "导入失败"}
                            </p>
                          </div>
                        </article>
                      );
                    }

                    return (
                      <article className="relative" key={document.id}>
                        <Link
                          className="flex min-h-[178px] flex-col gap-3 overflow-hidden rounded-2xl border border-zinc-200 bg-white p-4 pr-14 shadow-card transition-all hover:border-brand-300 active:scale-[0.98] md:p-5 md:pr-14 md:hover:-translate-y-[2px] md:hover:shadow-elevated"
                          href={`/import/${document.id}`}
                        >
                          <h3 className="font-display text-lg font-bold text-zinc-900 line-clamp-2">
                            {document.title}
                          </h3>
                          <div className="flex flex-wrap items-center gap-2 text-[11px] font-medium text-zinc-500">
                            <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] font-medium text-zinc-600">
                              {formatKind(document.kind)}
                            </span>
                            <span>{formatSize(document.sizeBytes)}</span>
                            {document.unitCount > 0 ? <span>{document.unitCount} 页</span> : null}
                            {document.lastPosition ? <span>已保存进度</span> : null}
                          </div>
                          <p className="line-clamp-2 text-sm leading-6 text-zinc-500">
                            点击继续阅读。原件从 COS 安全加载，进度会自动保存。
                          </p>
                          <div className="mt-auto h-1 overflow-hidden rounded-full bg-zinc-100">
                            <div className="h-full rounded-full bg-brand-500" style={{ width: progressWidth(document) }} />
                          </div>
                        </Link>
                        <div className="absolute right-4 top-4">
                          <ImportDeleteButton documentId={document.id} title={document.title} />
                        </div>
                      </article>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        )}
      </section>
    </main>
  );
}
