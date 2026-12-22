// Timestamp: 2026-12-22 09:24
"use client";

import { useEffect, useRef } from "react";

type WaveMode = "bilingual" | "target" | "blind" | "loop";

type AudioWaterWaveProps = {
  playing: boolean;
  mode?: WaveMode;
  enabled?: boolean;
  rippleTrigger?: number;
  rippleOriginU?: number;
};

const COLS = 78;
const ROWS = 6;
const FRAME_INTERVAL_MS = 33; // ~30fps low-power target (05-motion.md & B3 higher fluid density)

function colorForColumn(u: number, mode: WaveMode, dark: boolean): string {
  if (!dark) {
    // 浅色背景按本地背景调深点色，保证视觉柔和且清晰
    if (mode === "blind") return u < 0.5 ? "#0284C7" : "#4F46E5";
    if (mode === "loop") return u < 0.5 ? "#0D9488" : "#4F46E5";
    if (mode === "target") return u < 0.6 ? "#0284C7" : "#0D9488";
    if (u < 0.35) return "#0284C7";
    if (u < 0.72) return "#0D9488";
    return "#4F46E5";
  }

  if (mode === "blind") return u < 0.5 ? "#38BDF8" : "#818CF8";
  if (mode === "loop") return u < 0.45 ? "#38BDF8" : u < 0.75 ? "#6EE7B7" : "#818CF8";
  if (mode === "target") return u < 0.55 ? "#38BDF8" : u < 0.85 ? "#2DD4BF" : "#818CF8";
  if (u < 0.32) return "#38BDF8";
  if (u < 0.64) return "#2DD4BF";
  if (u < 0.82) return "#6EE7B7";
  return "#818CF8";
}

/**
 * P7-W · Web 音频精听流动粒子水波（单 Canvas + 单 rAF，DPR 上限 2，后台/减少动效立即停绘）。
 * 严格遵循 docs/linguamind-ui/05-motion.md 参数方程。
 */
export function AudioWaterWave({
  playing,
  mode = "bilingual",
  enabled = true,
  rippleTrigger = 0,
  rippleOriginU = 0.5
}: AudioWaterWaveProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const playingRef = useRef(playing);
  const modeRef = useRef(mode);
  const timeSecRef = useRef(0);
  const energyRef = useRef(playing ? 1 : 0);
  const ripplesRef = useRef<Array<{ startMs: number; u0: number }>>([]);

  playingRef.current = playing;
  modeRef.current = mode;

  useEffect(() => {
    if (!enabled || rippleTrigger <= 0) return;
    const now = performance.now();
    ripplesRef.current = [
      ...ripplesRef.current.slice(-1),
      { startMs: now, u0: Math.max(0.05, Math.min(0.95, rippleOriginU)) }
    ];
  }, [rippleTrigger, rippleOriginU, enabled]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !enabled) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const mql =
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)")
        : null;
    let reducedMotion = Boolean(mql?.matches);

    let rafId: number | null = null;
    let lastTickMs = performance.now();
    let hidden = typeof document !== "undefined" && document.hidden;

    const drawFrame = (nowMs: number) => {
      const rect = canvas.getBoundingClientRect();
      const W = Math.max(200, Math.floor(rect.width));
      const H = Math.max(72, Math.floor(rect.height));
      const dpr = Math.min(2, window.devicePixelRatio || 1);

      if (canvas.width !== Math.floor(W * dpr) || canvas.height !== Math.floor(H * dpr)) {
        canvas.width = Math.floor(W * dpr);
        canvas.height = Math.floor(H * dpr);
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);

      const dtSec = Math.min(0.08, Math.max(0, (nowMs - lastTickMs) / 1000));
      lastTickMs = nowMs;

      const isPlaying = playingRef.current && !reducedMotion && !hidden;
      const targetEnergy = isPlaying ? 1 : 0;
      const step = Math.min(1, dtSec / 0.2);
      energyRef.current += (targetEnergy - energyRef.current) * step;
      if (isPlaying) {
        timeSecRef.current += dtSec;
      }

      const t = timeSecRef.current;
      const e = energyRef.current;
      const currentMode = modeRef.current;
      const isDark = document.documentElement.classList.contains("dark");

      // Prune ripples older than 1.7s
      ripplesRef.current = ripplesRef.current.filter((r) => (nowMs - r.startMs) / 1000 < 1.7);
      const activeRipples = ripplesRef.current;

      for (let r = 0; r < ROWS; r += 1) {
        const v = ROWS > 1 ? r / (ROWS - 1) - 0.5 : 0;
        const rowDepth = 1 - Math.abs(v) * 0.55;

        for (let c = 0; c < COLS; c += 1) {
          const u = c / (COLS - 1);
          const edge = 0.2 + 0.8 * Math.sin(Math.PI * u);
          const q = Math.PI * 2 * 1.48 * u - 1.36 * t;
          const phase = q + 0.26 * Math.sin(4.3 * u - 0.51 * t) + 2.45 * v;
          const amp = H * (0.07 + 0.17 * e) * edge;
          const x = W * u + 1.8 * Math.cos(q) * edge;
          let y =
            H * 0.51 +
            amp * (Math.sin(phase) + 0.18 * Math.sin(Math.PI * 2 * 2.44 * u - 2.13 * t - 2 * v));

          for (const rip of activeRipples) {
            const elapsed = (nowMs - rip.startMs) / 1000;
            const d = Math.abs(u - rip.u0) - 0.66 * elapsed;
            y += 0.1 * H * Math.exp(-1.52 * elapsed - 63 * d * d) * Math.cos(34 * d);
          }

          const radius = (0.9 + 0.75 * edge * rowDepth) * (0.85 + 0.2 * e);
          const edgeFactor = currentMode === "blind" ? edge * edge : edge;
          const crest = (Math.sin(phase) + 1) * 0.5;
          const alpha = Math.max(
            0.08,
            Math.min(0.9, (0.16 + 0.66 * edgeFactor * rowDepth) * (0.55 + 0.45 * crest))
          );

          ctx.globalAlpha = alpha;
          ctx.fillStyle = colorForColumn(u, currentMode, isDark);
          ctx.beginPath();
          ctx.arc(x, y, radius, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.globalAlpha = 1;
    };

    // Always draw one frame immediately (idle or active)
    drawFrame(performance.now());

    let lastRender = performance.now();
    const loop = (now: number) => {
      if (hidden || reducedMotion) {
        rafId = null;
        return;
      }
      if (now - lastRender >= FRAME_INTERVAL_MS) {
        lastRender = now;
        drawFrame(now);
      }
      const needsMore =
        playingRef.current || energyRef.current > 0.02 || ripplesRef.current.length > 0;
      if (needsMore) {
        rafId = window.requestAnimationFrame(loop);
      } else {
        rafId = null;
      }
    };

    const startIfNeeded = () => {
      if (hidden || reducedMotion || rafId !== null) return;
      lastTickMs = performance.now();
      rafId = window.requestAnimationFrame(loop);
    };

    const onVisibilityChange = () => {
      hidden = document.hidden;
      if (hidden && rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      } else if (!hidden && playingRef.current && !reducedMotion) {
        startIfNeeded();
      }
    };

    // B3：动态监听系统「减少动态效果」切换，播放途中开启也立即停帧并落静帧
    const onMotionChange = (e: MediaQueryListEvent) => {
      reducedMotion = e.matches;
      if (reducedMotion) {
        if (rafId !== null) {
          window.cancelAnimationFrame(rafId);
          rafId = null;
        }
        energyRef.current = 0;
        drawFrame(performance.now());
      } else if (!hidden && playingRef.current) {
        startIfNeeded();
      }
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    mql?.addEventListener?.("change", onMotionChange);
    if (!reducedMotion && (playing || ripplesRef.current.length > 0 || energyRef.current > 0.02)) {
      startIfNeeded();
    }

    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      mql?.removeEventListener?.("change", onMotionChange);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [enabled, playing, mode, rippleTrigger]);

  if (!enabled) {
    return null;
  }

  return (
    <div
      aria-hidden="true"
      className="mb-3 overflow-hidden rounded-2xl border border-zinc-200/70 bg-zinc-50/70 px-2 py-1 dark:border-emerald-500/20 dark:bg-[#0B1426]"
    >
      <canvas ref={canvasRef} className="block h-[88px] w-full" />
    </div>
  );
}
