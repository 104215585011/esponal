// Timestamp: 2026-12-21 11:35
import { memo, useEffect } from "react";
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import Animated, {
  Easing,
  cancelAnimation,
  useAnimatedStyle,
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
 * 音频精听 / 播放舞台专属 · 14×5 实时声波光点矩阵（Acoustic Dot Visualizer）。
 * - 播放时波点像声浪起伏发光，暂停时平滑收束为轻柔呼吸微光；
 * - 随模式（双语 / 仅原文 / 盲听 / 单句循环）自动切换极光色相。
 */
const AC_COLS = Array.from({ length: 14 }, (_, i) => i);
const AC_ROWS = Array.from({ length: 5 }, (_, i) => i);

const AcousticDotCell = memo(function AcousticDotCell({
  col,
  row,
  phase,
  energy,
  lowColor,
  highColor
}: {
  col: number;
  row: number;
  phase: SharedValue<number>;
  energy: SharedValue<number>;
  lowColor: string;
  highColor: string;
}) {
  const normX = col / (AC_COLS.length - 1);
  const envelope = Math.sin(normX * Math.PI);
  const fromBottom = AC_ROWS.length - 1 - row;

  const dotStyle = useAnimatedStyle(() => {
    const t = phase.value * Math.PI * 2;
    const rawWave = Math.abs(Math.sin(t + col * 0.52) * Math.cos(t * 0.55 - col * 0.34));
    const idleWave = 0.22 + 0.10 * Math.sin(t * 0.5 + col * 0.45);
    const colLevel = (idleWave * (1 - energy.value) + (0.28 + 0.72 * rawWave) * energy.value) * (0.35 + 0.65 * envelope);
    const litHeight = colLevel * AC_ROWS.length;
    const intensity = Math.max(0, Math.min(1, litHeight - fromBottom + 0.28));
    return {
      opacity: 0.14 + intensity * 0.86,
      transform: [{ scale: 0.68 + intensity * 0.62 }]
    };
  });

  return (
    <Animated.View
      style={[
        styles.acousticDot,
        { backgroundColor: row < 2 ? highColor : lowColor },
        dotStyle
      ]}
    />
  );
});

export const AcousticDotVisualizer = memo(function AcousticDotVisualizer({
  playing,
  mode = "bilingual"
}: {
  playing: boolean;
  mode?: "bilingual" | "target" | "blind" | "loop";
}) {
  const phase = useSharedValue(0);
  const energy = useSharedValue(playing ? 1 : 0);

  useEffect(() => {
    phase.value = withRepeat(
      withTiming(1, { duration: 2400, easing: Easing.linear }),
      -1,
      false
    );
    return () => cancelAnimation(phase);
  }, [phase]);

  useEffect(() => {
    energy.value = withTiming(playing ? 1 : 0, {
      duration: 320,
      easing: Easing.out(Easing.cubic)
    });
  }, [playing, energy]);

  const palette =
    mode === "blind"
      ? { low: "#818CF8", high: "#C084FC" }
      : mode === "loop"
        ? { low: "#FBBF24", high: "#34D399" }
        : mode === "target"
          ? { low: "#10B981", high: "#A7F3D0" }
          : { low: "#10B981", high: "#38BDF8" };

  return (
    <View pointerEvents="none" style={styles.acousticGrid}>
      {AC_ROWS.map((row) => (
        <View key={row} style={styles.acousticRow}>
          {AC_COLS.map((col) => (
            <AcousticDotCell
              key={`${row}-${col}`}
              col={col}
              energy={energy}
              highColor={palette.high}
              lowColor={palette.low}
              phase={phase}
              row={row}
            />
          ))}
        </View>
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
            color="#FFFFFF"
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
  acousticGrid: {
    width: "100%",
    gap: 8,
    paddingHorizontal: 8,
    paddingVertical: 6
  },
  acousticRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between"
  },
  acousticDot: {
    width: 6.5,
    height: 6.5,
    borderRadius: 3.25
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
