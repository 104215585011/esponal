// Timestamp: 2026-11-30 23:34
"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import {
  ChevronDown,
  ChevronRight,
  FolderOpen,
  Play,
  Search,
  X
} from "lucide-react";
import { ImportDeleteButton } from "./ImportDeleteButton";

export type AudioLibraryItem = {
  id: string;
  title: string;
  sizeBytes: number;
  durationSec: number | null;
  unitCount: number;
  lastPosition: string;
  updatedAtIso: string;
};

export type AudioAlbumGroup = {
  folderName: string;
  items: AudioLibraryItem[];
};

const COLLAPSE_THRESHOLD = 6;
const PAGE_SIZE = 18;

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

function formatTotalDuration(totalSec: number) {
  if (totalSec <= 0) return "";
  const mins = Math.round(totalSec / 60);
  if (mins < 60) return `约 ${Math.max(1, mins)} 分钟`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m > 0 ? `约 ${h} 小时 ${m} 分钟` : `约 ${h} 小时`;
}

function parseAudioPosSec(lastPosition: string): number {
  const m = /^audio:(\d+(?:\.\d+)?)$/.exec(lastPosition || "");
  return m ? Math.floor(Number(m[1])) : 0;
}

function progressWidth(item: AudioLibraryItem) {
  const pos = parseAudioPosSec(item.lastPosition);
  if (pos <= 0) return "4%";
  if (item.durationSec && item.durationSec > 0) {
    return `${Math.min(100, Math.max(6, Math.round((pos / item.durationSec) * 100)))}%`;
  }
  return "35%";
}

function AudioAlbumCard({ album }: { album: AudioAlbumGroup }) {
  const [expanded, setExpanded] = useState(album.items.length <= COLLAPSE_THRESHOLD);
  const [query, setQuery] = useState("");
  const [onlySubtitled, setOnlySubtitled] = useState(false);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);

  const stats = useMemo(() => {
    let totalSec = 0;
    let subtitled = 0;
    let resumeItem: AudioLibraryItem | null = null;

    for (const item of album.items) {
      if (item.durationSec && item.durationSec > 0) totalSec += item.durationSec;
      if (item.unitCount > 0) subtitled += 1;
      if (parseAudioPosSec(item.lastPosition) > 0) {
        if (!resumeItem || item.updatedAtIso > resumeItem.updatedAtIso) {
          resumeItem = item;
        }
      }
    }

    return {
      totalSec,
      subtitled,
      quickTrack: resumeItem ?? album.items[0] ?? null,
      hasResume: Boolean(resumeItem),
    };
  }, [album.items]);

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    return album.items.filter((item) => {
      if (onlySubtitled && item.unitCount <= 0) return false;
      if (q && !item.title.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [album.items, onlySubtitled, query]);

  const displayedItems =
    query.trim() || onlySubtitled ? filteredItems : filteredItems.slice(0, visibleCount);
  const remaining = Math.max(0, filteredItems.length - displayedItems.length);

  return (
    <div className="overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-card">
      {/* Album Header — click to expand / collapse */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 md:px-5 md:py-4">
        <button
          aria-expanded={expanded}
          className="group flex min-w-0 flex-1 items-center gap-3 text-left"
          onClick={() => setExpanded((prev) => !prev)}
          type="button"
        >
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-600 transition group-hover:bg-brand-100">
            {expanded ? (
              <ChevronDown className="h-4 w-4" aria-hidden />
            ) : (
              <ChevronRight className="h-4 w-4" aria-hidden />
            )}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <FolderOpen className="h-4 w-4 shrink-0 text-brand-600" aria-hidden />
              <h3 className="truncate text-sm font-bold text-zinc-900 md:text-[15px]">
                {album.folderName}
              </h3>
              <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-[11px] font-semibold text-zinc-600">
                {album.items.length} 曲
              </span>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-zinc-500">
              {stats.totalSec > 0 ? <span>{formatTotalDuration(stats.totalSec)}</span> : null}
              <span>
                已生成字幕 {stats.subtitled} / {album.items.length}
              </span>
              {!expanded ? (
                <span className="text-brand-600">点击展开全部曲目</span>
              ) : null}
            </div>
          </div>
        </button>

        <div className="flex shrink-0 items-center gap-2">
          {stats.quickTrack ? (
            <Link
              className="inline-flex h-9 items-center gap-1.5 rounded-full bg-brand-500 px-3.5 text-xs font-semibold text-white shadow-sm transition hover:bg-brand-600 active:scale-[0.98]"
              href={`/import/${stats.quickTrack.id}`}
            >
              <Play className="h-3.5 w-3.5 fill-current" aria-hidden />
              {stats.hasResume ? "继续精听" : "开始第 1 曲"}
            </Link>
          ) : null}
          <button
            className="inline-flex h-9 items-center gap-1 rounded-full border border-zinc-200 bg-white px-3 text-xs font-semibold text-zinc-600 transition hover:border-brand-300 hover:text-zinc-900"
            onClick={() => setExpanded((prev) => !prev)}
            type="button"
          >
            {expanded ? "收起" : "展开"}
          </button>
        </div>
      </div>

      {/* Expanded Track List */}
      {expanded ? (
        <div className="border-t border-zinc-100 bg-zinc-50/40 px-4 py-4 md:px-5">
          {album.items.length > COLLAPSE_THRESHOLD ? (
            <div className="mb-3.5 flex flex-wrap items-center gap-2">
              <div className="relative min-w-[200px] flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" aria-hidden />
                <input
                  className="h-9 w-full rounded-full border border-zinc-200 bg-white pl-8 pr-8 text-xs text-zinc-900 outline-none transition placeholder:text-zinc-400 focus:border-brand-500 focus:ring-2 focus:ring-brand-500/15"
                  placeholder="快速定位曲目，如 Unidad 2、Actividad 5…"
                  type="text"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
                {query ? (
                  <button
                    aria-label="清空搜索"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-600"
                    onClick={() => setQuery("")}
                    type="button"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden />
                  </button>
                ) : null}
              </div>
              {stats.subtitled > 0 ? (
                <button
                  className={`h-9 rounded-full border px-3 text-xs font-semibold transition ${
                    onlySubtitled
                      ? "border-brand-500 bg-brand-50 text-brand-700"
                      : "border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300"
                  }`}
                  onClick={() => setOnlySubtitled((prev) => !prev)}
                  type="button"
                >
                  仅看有字幕 ({stats.subtitled})
                </button>
              ) : null}
            </div>
          ) : null}

          {displayedItems.length === 0 ? (
            <p className="py-6 text-center text-xs text-zinc-400">没有匹配的曲目。</p>
          ) : (
            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2 lg:grid-cols-3">
              {displayedItems.map((document) => {
                const posSec = parseAudioPosSec(document.lastPosition);
                const durLabel = formatClock(document.durationSec);
                return (
                  <article className="relative" key={document.id}>
                    <Link
                      className="flex min-h-[104px] flex-col gap-2 overflow-hidden rounded-xl border border-zinc-200 bg-white p-3.5 pr-12 transition-all hover:border-brand-300 active:scale-[0.98] md:hover:-translate-y-[1px] md:hover:shadow-card"
                      href={`/import/${document.id}`}
                    >
                      <h4 className="font-display text-sm font-bold text-zinc-900 line-clamp-2">
                        {document.title}
                      </h4>
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-medium text-zinc-500">
                        {durLabel ? <span>{durLabel}</span> : null}
                        <span>{formatSize(document.sizeBytes)}</span>
                        {document.unitCount > 0 ? (
                          <span className="rounded-full bg-brand-50 px-2 py-0.5 text-[10px] font-semibold text-brand-700">
                            字幕 {document.unitCount} 句
                          </span>
                        ) : (
                          <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] text-zinc-400">
                            待生成字幕
                          </span>
                        )}
                        {posSec > 0 ? (
                          <span className="text-[10px] text-brand-600">
                            听到 {formatClock(posSec)}
                          </span>
                        ) : null}
                      </div>
                      <div className="mt-auto h-1 overflow-hidden rounded-full bg-zinc-100">
                        <div
                          className="h-full rounded-full bg-brand-500"
                          style={{ width: progressWidth(document) }}
                        />
                      </div>
                    </Link>
                    <div className="absolute right-2.5 top-2.5">
                      <ImportDeleteButton documentId={document.id} title={document.title} />
                    </div>
                  </article>
                );
              })}
            </div>
          )}

          {remaining > 0 ? (
            <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
              <button
                className="inline-flex h-9 items-center rounded-full border border-zinc-200 bg-white px-4 text-xs font-semibold text-zinc-700 transition hover:border-brand-300 hover:text-brand-700"
                onClick={() => setVisibleCount((prev) => prev + PAGE_SIZE)}
                type="button"
              >
                再显示 {Math.min(PAGE_SIZE, remaining)} 曲（剩余 {remaining} 曲）
              </button>
              <button
                className="inline-flex h-9 items-center rounded-full bg-zinc-100 px-4 text-xs font-semibold text-zinc-600 transition hover:bg-zinc-200"
                onClick={() => setVisibleCount(filteredItems.length)}
                type="button"
              >
                展开全部 {filteredItems.length} 曲
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function AudioAlbumShelf({ albums }: { albums: AudioAlbumGroup[] }) {
  return (
    <div className="space-y-4">
      {albums.map((album) => (
        <AudioAlbumCard album={album} key={album.folderName} />
      ))}
    </div>
  );
}
