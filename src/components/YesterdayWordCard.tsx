// Timestamp: 2026-12-21 15:31
import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useAudioPlayer, useAudioPlayerStatus } from "expo-audio";

import type { DueWord } from "@/api/review";
import { AppIcon } from "@/components/AppIcon";
import { MiniWaveDots } from "@/components/LuminousEffects";
import {
  buildReencounterDoneKey,
  findAndroidYesterdayReencounter,
  isReencounterDone,
  markReencounterDone,
  recordReencounterObservation
} from "@/lib/reencounterPilot";
import { colors, radius, spacing } from "@/theme";

type Props = {
  userId: string;
  language: string;
  recentWords: DueWord[];
};

/**
 * P8 ·「昨天的词，今天换一句听」首页轻卡。
 * 仅命中昨日真实阅读生词且今日未略过时渲染；零 SRS 改写、支持音频异常降级保留原文。
 */
export function YesterdayWordCard({ userId, language, recentWords }: Props) {
  const match = useMemo(
    () => findAndroidYesterdayReencounter({ language, recentWords }),
    [language, recentWords]
  );

  const doneKey = match
    ? buildReencounterDoneKey(userId, language, match.todayDateKey, match.pair.id)
    : "";

  const [dismissed, setDismissed] = useState(true);
  const [hasPlayed, setHasPlayed] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const [showYesterday, setShowYesterday] = useState(false);
  const [heardEval, setHeardEval] = useState(false);
  const [audioFailed, setAudioFailed] = useState(false);
  const shownLoggedRef = useRef(false);
  const playRequestedRef = useRef(false);
  const playConfirmedLoggedRef = useRef(false);
  const playTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const player = useAudioPlayer(match ? { uri: match.pair.audioUrl } : null);
  const status = useAudioPlayerStatus(player);

  // B2：仅在播放器真正进入 playing 后才确认已播放并展示「听出来了」自评，离线/失败不误记播放
  useEffect(() => {
    if (!match) return;
    if (status.playing && playRequestedRef.current) {
      if (playTimeoutRef.current) {
        clearTimeout(playTimeoutRef.current);
        playTimeoutRef.current = null;
      }
      setAudioFailed(false);
      setHasPlayed(true);
      if (!playConfirmedLoggedRef.current) {
        playConfirmedLoggedRef.current = true;
        void recordReencounterObservation(match.todayDateKey, "played");
      }
    }
  }, [status.playing, match]);

  useEffect(() => {
    return () => {
      if (playTimeoutRef.current) clearTimeout(playTimeoutRef.current);
    };
  }, []);

  useEffect(() => {
    if (!match || !doneKey) {
      setDismissed(true);
      return;
    }
    let cancelled = false;
    void isReencounterDone(doneKey).then((done) => {
      if (cancelled) return;
      setDismissed(done);
      if (!done && !shownLoggedRef.current) {
        shownLoggedRef.current = true;
        void recordReencounterObservation(match.todayDateKey, "shown");
      }
    });
    return () => {
      cancelled = true;
    };
  }, [match, doneKey]);

  if (!match || dismissed) return null;

  const { pair, yesterdaySentence } = match;
  const isPlaying = Boolean(status.playing);

  const handleTogglePlay = () => {
    try {
      if (isPlaying) {
        player.pause();
        return;
      }
      setAudioFailed(false);
      playRequestedRef.current = true;
      player.seekTo(0);
      player.play();
      if (playTimeoutRef.current) clearTimeout(playTimeoutRef.current);
      // 若 6 秒仍未确认播放（如离线或音频流失效），给出文字降级提示且不记播放
      playTimeoutRef.current = setTimeout(() => {
        if (!player.playing) {
          playRequestedRef.current = false;
          setAudioFailed(true);
        }
      }, 6000);
    } catch {
      playRequestedRef.current = false;
      setAudioFailed(true);
    }
  };

  const handleSkip = () => {
    try {
      player.pause();
    } catch {
      // ignore
    }
    setDismissed(true);
    void markReencounterDone(doneKey, "skipped");
    void recordReencounterObservation(match.todayDateKey, "skipped");
  };

  const handleHeard = () => {
    setHeardEval(true);
    void markReencounterDone(doneKey, "heard");
    void recordReencounterObservation(match.todayDateKey, "heard");
  };

  return (
    <View style={styles.card}>
      <View style={styles.topRow}>
        <View style={styles.eyebrowRow}>
          <MiniWaveDots color="#34D399" height={10} playing={isPlaying} />
          <Text style={styles.eyebrow}>重逢昨天的词 · 不计入复习评分</Text>
        </View>
        <Pressable hitSlop={10} onPress={handleSkip}>
          <AppIcon color={colors.textTertiary} name="close" size={16} />
        </Pressable>
      </View>

      <Text style={styles.title}>
        昨天的 <Text style={styles.wordHighlight}>{pair.word}</Text>，今天还听得出来吗？
      </Text>

      <View style={styles.actions}>
        <Pressable
          onPress={handleTogglePlay}
          style={({ pressed }) => [styles.primaryBtn, pressed && styles.pressed]}
        >
          <AppIcon
            color="#080D1A"
            name={isPlaying ? "pause" : hasPlayed ? "refresh" : "play"}
            size={14}
          />
          <Text style={styles.primaryText}>
            {isPlaying ? "暂停" : hasPlayed ? "再听一次" : pair.targetParagraphLabel}
          </Text>
        </Pressable>

        {hasPlayed && !revealed && !heardEval ? (
          <Pressable
            onPress={handleHeard}
            style={({ pressed }) => [styles.accentGhostBtn, pressed && styles.pressed]}
          >
            <Text style={styles.accentGhostText}>听出来了</Text>
          </Pressable>
        ) : null}

        {!revealed ? (
          <Pressable
            onPress={() => {
              setRevealed(true);
              void recordReencounterObservation(match.todayDateKey, "revealed");
            }}
            style={({ pressed }) => [styles.ghostBtn, pressed && styles.pressed]}
          >
            <Text style={styles.ghostText}>看原文</Text>
          </Pressable>
        ) : null}

        <Pressable hitSlop={8} onPress={handleSkip} style={styles.skipBtn}>
          <Text style={styles.skipText}>略过</Text>
        </Pressable>
      </View>

      {audioFailed ? (
        <Text style={styles.audioErr}>原声暂不可用，你可以直接点「看原文」对照本段句子。</Text>
      ) : null}

      {heardEval ? (
        <Text style={styles.heardTip}>已记录本次自评，可随时点「看原文」核对整句。</Text>
      ) : null}

      {revealed ? (
        <View style={styles.revealBox}>
          <Text style={styles.sentence}>{pair.targetSentence}</Text>
          <Text style={styles.translation}>{pair.targetTranslationZh}</Text>
          <View style={styles.revealFooter}>
            <Pressable hitSlop={8} onPress={() => setShowYesterday((v) => !v)}>
              <Text style={styles.yesterdayLink}>
                {showYesterday ? "收起昨天那一句" : "查看昨天遇到的句子"}
              </Text>
            </Pressable>
            <Text style={styles.sourceTag}>《乌龟与兔子》· 第 4 段</Text>
          </View>
          {showYesterday ? (
            <Text style={styles.yesterdaySentence}>昨天：{yesterdaySentence}</Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    marginTop: spacing.md,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: "rgba(52, 211, 153, 0.28)",
    padding: spacing.lg,
    gap: 10
  },
  topRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8
  },
  eyebrowRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6
  },
  eyebrow: {
    fontSize: 11,
    fontWeight: "700",
    color: colors.brand600
  },
  title: {
    fontSize: 15.5,
    lineHeight: 22,
    fontWeight: "800",
    color: colors.text
  },
  wordHighlight: {
    color: colors.brand700
  },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8
  },
  primaryBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: radius.md,
    backgroundColor: colors.brand500
  },
  primaryText: {
    fontSize: 13,
    fontWeight: "800",
    color: "#080D1A"
  },
  accentGhostBtn: {
    paddingHorizontal: 13,
    paddingVertical: 9,
    borderRadius: radius.md,
    backgroundColor: colors.brand50,
    borderWidth: 1,
    borderColor: "rgba(52, 211, 153, 0.36)"
  },
  accentGhostText: {
    fontSize: 12.5,
    fontWeight: "700",
    color: colors.brand700
  },
  ghostBtn: {
    paddingHorizontal: 13,
    paddingVertical: 9,
    borderRadius: radius.md,
    backgroundColor: "rgba(255, 255, 255, 0.06)",
    borderWidth: 1,
    borderColor: colors.border
  },
  ghostText: {
    fontSize: 12.5,
    fontWeight: "700",
    color: colors.textSecondary
  },
  skipBtn: {
    marginLeft: "auto",
    paddingHorizontal: 6,
    paddingVertical: 6
  },
  skipText: {
    fontSize: 12,
    color: colors.textTertiary,
    fontWeight: "600"
  },
  pressed: { opacity: 0.85, transform: [{ scale: 0.97 }] },
  audioErr: {
    fontSize: 12,
    color: colors.amber700
  },
  heardTip: {
    fontSize: 12,
    fontWeight: "600",
    color: colors.brand700
  },
  revealBox: {
    borderRadius: radius.md,
    backgroundColor: colors.bgSubtle,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    padding: spacing.md,
    gap: 6
  },
  sentence: {
    fontSize: 15,
    lineHeight: 23,
    fontWeight: "600",
    color: colors.text
  },
  translation: {
    fontSize: 13,
    lineHeight: 20,
    color: colors.textSecondary
  },
  revealFooter: {
    marginTop: 4,
    paddingTop: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between"
  },
  yesterdayLink: {
    fontSize: 12,
    fontWeight: "700",
    color: colors.brand600
  },
  sourceTag: {
    fontSize: 11,
    color: colors.textTertiary
  },
  yesterdaySentence: {
    marginTop: 4,
    fontSize: 12.5,
    lineHeight: 19,
    color: colors.textTertiary
  }
});
