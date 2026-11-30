// Timestamp: 2026-11-30 22:25
export type TimedCue = {
  start: number;
  dur: number;
};

/**
 * 严格按 [start, end) 区间匹配当前正在播放的字幕句：
 * 1. 优先命中 `start <= timeSec < start + dur` 的发声区间；
 * 2. 若当前落在句间静音停顿中，停留在刚说完的上一句，绝不提前抢跳到下一句；
 * 3. 尚未到达第 1 句开头（如片头音乐）时返回 -1。
 */
export function findActiveCueIndex(
  cues: ReadonlyArray<TimedCue>,
  timeSec: number
): number {
  if (cues.length === 0 || !Number.isFinite(timeSec)) return -1;

  for (let i = 0; i < cues.length; i += 1) {
    const start = cues[i].start;
    const end = start + Math.max(0.2, cues[i].dur);
    if (timeSec >= start && timeSec < end) {
      return i;
    }
  }

  for (let i = cues.length - 1; i >= 0; i -= 1) {
    const end = cues[i].start + Math.max(0.2, cues[i].dur);
    if (timeSec >= end) {
      return i;
    }
  }

  return -1;
}
