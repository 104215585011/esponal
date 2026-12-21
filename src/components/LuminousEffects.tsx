// Timestamp: 2026-12-21 15:20
import { memo, useEffect, useState } from "react";
import {
  AppState,
  Pressable,
  StyleSheet,
  View,
  type LayoutChangeEvent,
  type StyleProp,
  type ViewStyle
} from "react-native";
import Animated, {
  Easing,
  cancelAnimation,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withSpring,
  withTiming,
  type SharedValue
} from "react-native-reanimated";

import { AppIcon } from "@/components/AppIcon";
import { colors } from "@/theme";

/**
 * 深空极光 · 多层柔光漂移光球 + 呼吸波点矩阵（纯 UI 线程 60fps 驱动）。
 * 采用标准强度：既具有灵动的星尘/波点光炫质感，又不影响正文与字幕的专注阅读。
 */
const DOT_GRID = (() => {
  const cols = 7;
  const rows = 4;
  const pts: Array<{ key: string; leftPct: number; topPct: number; phase: number; accent: boolean; size: number }> = [];
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const idx = r * cols + c;
      pts.push({
        key: `${r}-${c}`,
        leftPct: 6 + (c * 88) / (cols - 1),
        topPct: 10 + (r * 78) / (rows - 1),
        phase: (c * 0.55 + r * 0.85) % (Math.PI * 2),
        accent: idx % 4 === 0,
        size: idx % 3 === 0 ? 4.5 : 3.2
      });
    }
  }
  return pts;
})();

const LuminousDotNode = memo(function LuminousDotNode({
  leftPct,
  topPct,
  phase,
  size,
  color,
  pulse
}: {
  leftPct: number;
  topPct: number;
  phase: number;
  size: number;
  color: string;
  pulse: SharedValue<number>;
}) {
  const animStyle = useAnimatedStyle(() => {
    const wave = (Math.sin(pulse.value * Math.PI * 2 + phase) + 1) * 0.5;
    const sparkle = wave * wave;
    return {
      opacity: 0.14 + sparkle * 0.58,
      transform: [{ scale: 0.72 + sparkle * 0.72 }]
    };
  });

  return (
    <Animated.View
      style={[
        {
          position: "absolute",
          left: `${leftPct}%`,
          top: `${topPct}%`,
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: color
        },
        animStyle
      ]}
    />
  );
});

export const LuminousDotField = memo(function LuminousDotField({
  accent = "emerald",
  height = 280,
  style
}: {
  accent?: "emerald" | "indigo" | "amber";
  height?: number;
  style?: StyleProp<ViewStyle>;
}) {
  const pulse = useSharedValue(0);
  const drift = useSharedValue(0);

  useEffect(() => {
    pulse.value = withRepeat(
      withTiming(1, { duration: 4800, easing: Easing.linear }),
      -1,
      false
    );
    drift.value = withRepeat(
      withSequence(
        withTiming(1, { duration: 5200, easing: Easing.inOut(Easing.sin) }),
        withTiming(0, { duration: 5200, easing: Easing.inOut(Easing.sin) })
      ),
      -1,
      false
    );
    return () => {
      cancelAnimation(pulse);
      cancelAnimation(drift);
    };
  }, [pulse, drift]);

  const primaryColor =
    accent === "indigo" ? "#818CF8" : accent === "amber" ? "#FBBF24" : "#34D399";
  const secondaryColor =
    accent === "indigo" ? "#C084FC" : accent === "amber" ? "#34D399" : "#38BDF8";

  const orb1Style = useAnimatedStyle(() => ({
    transform: [
      { translateX: -14 + drift.value * 28 },
      { translateY: -8 + drift.value * 16 },
      { scale: 0.94 + drift.value * 0.14 }
    ]
  }));

  const orb2Style = useAnimatedStyle(() => ({
    transform: [
      { translateX: 16 - drift.value * 30 },
      { translateY: 12 - drift.value * 20 },
      { scale: 1.06 - drift.value * 0.14 }
    ]
  }));

  return (
    <View pointerEvents="none" style={[styles.dotFieldWrap, { height }, style]}>
      {/* Concentric soft aurora orbs (zero native blur dependency, silky 60fps) */}
      <Animated.View style={[styles.orbWrap1, orb1Style]}>
        <View style={[styles.orbOuter, { backgroundColor: primaryColor, opacity: 0.08 }]} />
        <View style={[styles.orbMid, { backgroundColor: primaryColor, opacity: 0.11 }]} />
        <View style={[styles.orbCore, { backgroundColor: primaryColor, opacity: 0.14 }]} />
      </Animated.View>

      <Animated.View style={[styles.orbWrap2, orb2Style]}>
        <View style={[styles.orbOuter, { backgroundColor: secondaryColor, opacity: 0.07 }]} />
        <View style={[styles.orbMid, { backgroundColor: secondaryColor, opacity: 0.10 }]} />
        <View style={[styles.orbCore, { backgroundColor: secondaryColor, opacity: 0.12 }]} />
      </Animated.View>

      {/* Breathing luminous polka dot-matrix */}
      {DOT_GRID.map((pt) => (
        <LuminousDotNode
          key={pt.key}
          color={pt.accent ? secondaryColor : primaryColor}
          leftPct={pt.leftPct}
          phase={pt.phase}
          pulse={pulse}
          size={pt.size}
          topPct={pt.topPct}
        />
      ))}
    </View>
  );
});

/**
 * P7 · 音频精听主舞台 · 28×4 流动粒子水波（单共享时钟，Reanimated UI 线程 60fps）。
 * 严格遵循 docs/linguamind-ui/05-motion.md 建议算法：
 * - 播放时推进相位（~4.6s 主周期），暂停时 ~200ms 收束至低幅静帧并从原相位恢复；
 * - 后台 / 系统「减少动态效果」时立即停动，无残余帧回调；
 * - 触发播放/重听时从按钮对应横坐标向外扩散 1.7s 衰减涟漪。
 */
const WAVE_COLS = 28;
const WAVE_ROWS = 4;
const WAVE_HEIGHT = 96;

type WaveParticleSpec = {
  key: string;
  u: number;
  v: number;
  row: number;
  edge: number;
  baseRadius: number;
};

const WAVE_PARTICLES: WaveParticleSpec[] = (() => {
  const out: WaveParticleSpec[] = [];
  for (let r = 0; r < WAVE_ROWS; r += 1) {
    const v = WAVE_ROWS > 1 ? r / (WAVE_ROWS - 1) - 0.5 : 0;
    for (let c = 0; c < WAVE_COLS; c += 1) {
      const u = c / (WAVE_COLS - 1);
      const edge = 0.2 + 0.8 * Math.sin(Math.PI * u);
      const depthBoost = 1 - Math.abs(v) * 0.55;
      out.push({
        key: `${r}-${c}`,
        u,
        v,
        row: r,
        edge,
        baseRadius: 1.0 + 0.65 * edge * depthBoost
      });
    }
  }
  return out;
})();

function pickWaveParticleColor(
  u: number,
  mode: "bilingual" | "target" | "blind" | "loop"
): string {
  if (mode === "blind") {
    return u < 0.5 ? "#38BDF8" : "#818CF8";
  }
  if (mode === "loop") {
    if (u < 0.35) return "#38BDF8";
    if (u < 0.72) return "#6EE7B7";
    return "#818CF8";
  }
  if (mode === "target") {
    if (u < 0.55) return "#38BDF8";
    if (u < 0.85) return "#2DD4BF";
    return "#818CF8";
  }
  // bilingual: 左蓝 #38BDF8 -> 中青 #2DD4BF / #6EE7B7 -> 右靛 #818CF8
  if (u < 0.3) return "#38BDF8";
  if (u < 0.6) return "#2DD4BF";
  if (u < 0.78) return "#6EE7B7";
  return "#818CF8";
}

const WaterWaveDot = memo(function WaterWaveDot({
  spec,
  color,
  widthVal,
  clockSec,
  energy,
  rippleElapsed,
  rippleOriginU,
  dimEdges
}: {
  spec: WaveParticleSpec;
  color: string;
  widthVal: SharedValue<number>;
  clockSec: SharedValue<number>;
  energy: SharedValue<number>;
  rippleElapsed: SharedValue<number>;
  rippleOriginU: SharedValue<number>;
  dimEdges: boolean;
}) {
  const { u, v, edge, baseRadius } = spec;
  const diameter = baseRadius * 2.1;

  const animStyle = useAnimatedStyle(() => {
    const W = widthVal.value;
    const H = WAVE_HEIGHT;
    const t = clockSec.value;
    const e = energy.value;

    const q = Math.PI * 2 * 1.48 * u - 1.36 * t;
    const phase = q + 0.26 * Math.sin(4.3 * u - 0.51 * t) + 2.45 * v;
    // 暂停时收束至低幅静帧（0.07H），播放时舒展至标准幅（0.24H）
    const amp = H * (0.07 + 0.17 * e) * edge;
    const x = W * u + 1.8 * Math.cos(q) * edge;
    let y =
      H * 0.51 +
      amp * (Math.sin(phase) + 0.18 * Math.sin(Math.PI * 2 * 2.44 * u - 2.13 * t - 2 * v));

    // 点击播放/重听扩散涟漪（1.7 秒内有效）
    const rel = rippleElapsed.value;
    if (rel > 0 && rel < 1.7) {
      const d = Math.abs(u - rippleOriginU.value) - 0.66 * rel;
      y += 0.1 * H * Math.exp(-1.52 * rel - 63 * d * d) * Math.cos(34 * d);
    }

    const rowDepth = 1 - Math.abs(v) * 0.55;
    const edgeFactor = dimEdges ? edge * edge : edge;
    const waveCrest = (Math.sin(phase) + 1) * 0.5;
    const opacity = (0.16 + 0.68 * edgeFactor * rowDepth) * (0.55 + 0.45 * waveCrest);
    const scale = 0.78 + 0.36 * e * waveCrest;

    return {
      opacity: Math.max(0.08, Math.min(0.95, opacity)),
      transform: [
        { translateX: x - diameter * 0.5 },
        { translateY: y - diameter * 0.5 },
        { scale }
      ]
    };
  });

  return (
    <Animated.View
      style={[
        {
          position: "absolute",
          top: 0,
          left: 0,
          width: diameter,
          height: diameter,
          borderRadius: diameter * 0.5,
          backgroundColor: color
        },
        animStyle
      ]}
    />
  );
});

export const AcousticDotVisualizer = memo(function AcousticDotVisualizer({
  playing,
  mode = "bilingual",
  enabled = true,
  rippleTrigger = 0,
  rippleOrigin = 0.5
}: {
  playing: boolean;
  mode?: "bilingual" | "target" | "blind" | "loop";
  enabled?: boolean;
  rippleTrigger?: number;
  rippleOrigin?: number;
}) {
  const reducedMotion = useReducedMotion();
  const [appActive, setAppActive] = useState(
    () => (AppState.currentState ?? "active") === "active"
  );
  const widthVal = useSharedValue(300);
  const clockSec = useSharedValue(0);
  const energy = useSharedValue(playing ? 1 : 0);
  const rippleElapsed = useSharedValue(2);
  const rippleOriginU = useSharedValue(0.5);

  useEffect(() => {
    const sub = AppState.addEventListener("change", (next) => {
      setAppActive(next === "active");
    });
    return () => sub.remove();
  }, []);

  const shouldAnimate = enabled && !reducedMotion && appActive && playing;

  useEffect(() => {
    if (shouldAnimate) {
      // 从当前相位继续推进，不重置回 0（约 4.62s 一个完整 2π/1.36 周期）
      const start = clockSec.value % 462;
      clockSec.value = start;
      clockSec.value = withRepeat(
        withTiming(start + 462, { duration: 462_000, easing: Easing.linear }),
        -1,
        false
      );
      energy.value = withTiming(1, { duration: 220, easing: Easing.out(Easing.cubic) });
    } else {
      cancelAnimation(clockSec);
      energy.value = withTiming(0, { duration: 200, easing: Easing.out(Easing.cubic) });
    }
    return () => {
      cancelAnimation(clockSec);
    };
  }, [shouldAnimate, clockSec, energy]);

  useEffect(() => {
    if (!enabled || reducedMotion || rippleTrigger <= 0) return;
    rippleOriginU.value = Math.max(0.05, Math.min(0.95, rippleOrigin));
    rippleElapsed.value = 0.01;
    rippleElapsed.value = withTiming(1.75, { duration: 1700, easing: Easing.linear });
  }, [rippleTrigger, rippleOrigin, enabled, reducedMotion, rippleElapsed, rippleOriginU]);

  const handleLayout = (e: LayoutChangeEvent) => {
    const w = e.nativeEvent.layout.width;
    if (w > 40) widthVal.value = w;
  };

  if (!enabled) {
    return (
      <View
        accessible={false}
        importantForAccessibility="no-hide-descendants"
        pointerEvents="none"
        style={styles.staticWaveBar}
      >
        <View style={[styles.staticWaveLine, playing && styles.staticWaveLineActive]} />
      </View>
    );
  }

  return (
    <View
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      onLayout={handleLayout}
      pointerEvents="none"
      style={styles.waterWaveCanvas}
    >
      {WAVE_PARTICLES.map((spec) => (
        <WaterWaveDot
          key={spec.key}
          clockSec={clockSec}
          color={pickWaveParticleColor(spec.u, mode)}
          dimEdges={mode === "blind"}
          energy={energy}
          rippleElapsed={rippleElapsed}
          rippleOriginU={rippleOriginU}
          spec={spec}
          widthVal={widthVal}
        />
      ))}
    </View>
  );
});

/**
 * 带呼吸脉冲光环（Pulse Halo）+ 弹簧按压的主播放按钮。
 */
export const PulsePlayButton = memo(function PulsePlayButton({
  playing,
  loading = false,
  size = 46,
  onPress
}: {
  playing: boolean;
  loading?: boolean;
  size?: number;
  onPress: () => void;
}) {
  const pressScale = useSharedValue(1);
  const halo1 = useSharedValue(0);
  const halo2 = useSharedValue(0);

  useEffect(() => {
    if (playing && !loading) {
      halo1.value = 0;
      halo2.value = 0;
      halo1.value = withRepeat(
        withTiming(1, { duration: 1650, easing: Easing.out(Easing.cubic) }),
        -1,
        false
      );
      halo2.value = withDelay(
        680,
        withRepeat(
          withTiming(1, { duration: 1650, easing: Easing.out(Easing.cubic) }),
          -1,
          false
        )
      );
    } else {
      cancelAnimation(halo1);
      cancelAnimation(halo2);
      halo1.value = withTiming(0, { duration: 180 });
      halo2.value = withTiming(0, { duration: 180 });
    }
    return () => {
      cancelAnimation(halo1);
      cancelAnimation(halo2);
    };
  }, [playing, loading, halo1, halo2]);

  const btnStyle = useAnimatedStyle(() => ({
    transform: [{ scale: pressScale.value }]
  }));

  const halo1Style = useAnimatedStyle(() => ({
    opacity: playing && !loading ? (1 - halo1.value) * 0.65 : 0,
    transform: [{ scale: 1 + halo1.value * 0.48 }]
  }));

  const halo2Style = useAnimatedStyle(() => ({
    opacity: playing && !loading ? (1 - halo2.value) * 0.48 : 0,
    transform: [{ scale: 1 + halo2.value * 0.48 }]
  }));

  return (
    <View style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}>
      <Animated.View
        pointerEvents="none"
        style={[
          styles.pulseHalo,
          { width: size, height: size, borderRadius: size / 2 },
          halo1Style
        ]}
      />
      <Animated.View
        pointerEvents="none"
        style={[
          styles.pulseHalo,
          { width: size, height: size, borderRadius: size / 2 },
          halo2Style
        ]}
      />
      <Animated.View style={btnStyle}>
        <Pressable
          onPress={onPress}
          onPressIn={() => {
            pressScale.value = withSpring(0.91, { damping: 14, stiffness: 280 });
          }}
          onPressOut={() => {
            pressScale.value = withSpring(1, { damping: 14, stiffness: 260 });
          }}
          style={[
            styles.pulseBtnCore,
            {
              width: size,
              height: size,
              borderRadius: size / 2
            }
          ]}
        >
          <AppIcon
            color="#080D1A"
            name={loading ? "refresh" : playing ? "pause" : "play"}
            size={Math.round(size * 0.46)}
          />
        </Pressable>
      </Animated.View>
    </View>
  );
});

/**
 * 3 根迷你发光律动声波柱（用于悬浮 Mini-Bar、视频控制栏及当前高亮字幕）。
 */
export const MiniWaveDots = memo(function MiniWaveDots({
  playing,
  color = colors.brand600,
  height = 12
}: {
  playing: boolean;
  color?: string;
  height?: number;
}) {
  const b1 = useSharedValue(0.35);
  const b2 = useSharedValue(0.55);
  const b3 = useSharedValue(0.4);

  useEffect(() => {
    if (playing) {
      b1.value = withRepeat(
        withSequence(
          withTiming(1, { duration: 360 }),
          withTiming(0.3, { duration: 360 })
        ),
        -1,
        false
      );
      b2.value = withDelay(
        140,
        withRepeat(
          withSequence(
            withTiming(1, { duration: 320 }),
            withTiming(0.28, { duration: 320 })
          ),
          -1,
          false
        )
      );
      b3.value = withDelay(
        260,
        withRepeat(
          withSequence(
            withTiming(0.95, { duration: 400 }),
            withTiming(0.32, { duration: 400 })
          ),
          -1,
          false
        )
      );
    } else {
      cancelAnimation(b1);
      cancelAnimation(b2);
      cancelAnimation(b3);
      b1.value = withTiming(0.32, { duration: 200 });
      b2.value = withTiming(0.42, { duration: 200 });
      b3.value = withTiming(0.32, { duration: 200 });
    }
    return () => {
      cancelAnimation(b1);
      cancelAnimation(b2);
      cancelAnimation(b3);
    };
  }, [playing, b1, b2, b3]);

  const s1 = useAnimatedStyle(() => ({ transform: [{ scaleY: b1.value }] }));
  const s2 = useAnimatedStyle(() => ({ transform: [{ scaleY: b2.value }] }));
  const s3 = useAnimatedStyle(() => ({ transform: [{ scaleY: b3.value }] }));

  return (
    <View style={[styles.miniWaveRow, { height }]}>
      <Animated.View style={[styles.miniWaveBar, { height, backgroundColor: color }, s1]} />
      <Animated.View style={[styles.miniWaveBar, { height, backgroundColor: color }, s2]} />
      <Animated.View style={[styles.miniWaveBar, { height, backgroundColor: color }, s3]} />
    </View>
  );
});

const styles = StyleSheet.create({
  dotFieldWrap: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    overflow: "hidden"
  },
  orbWrap1: {
    position: "absolute",
    top: -72,
    left: -56,
    width: 220,
    height: 220,
    alignItems: "center",
    justifyContent: "center"
  },
  orbWrap2: {
    position: "absolute",
    top: -36,
    right: -68,
    width: 210,
    height: 210,
    alignItems: "center",
    justifyContent: "center"
  },
  orbOuter: {
    position: "absolute",
    width: 220,
    height: 220,
    borderRadius: 110
  },
  orbMid: {
    position: "absolute",
    width: 150,
    height: 150,
    borderRadius: 75
  },
  orbCore: {
    position: "absolute",
    width: 84,
    height: 84,
    borderRadius: 42
  },
  waterWaveCanvas: {
    width: "100%",
    height: WAVE_HEIGHT,
    overflow: "hidden"
  },
  staticWaveBar: {
    width: "100%",
    height: 20,
    justifyContent: "center",
    paddingHorizontal: 8
  },
  staticWaveLine: {
    height: 2,
    borderRadius: 1,
    backgroundColor: "rgba(148, 163, 184, 0.25)"
  },
  staticWaveLineActive: {
    backgroundColor: "#2DD4BF"
  },
  pulseHalo: {
    position: "absolute",
    borderWidth: 2,
    borderColor: colors.brand600
  },
  pulseBtnCore: {
    backgroundColor: colors.brand500,
    alignItems: "center",
    justifyContent: "center",
    shadowColor: colors.brand500,
    shadowOpacity: 0.55,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 4 },
    elevation: 8
  },
  miniWaveRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2.5
  },
  miniWaveBar: {
    width: 2.8,
    borderRadius: 2
  }
});
