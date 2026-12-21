// Timestamp: 2026-12-21 13:32
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as DocumentPicker from "expo-document-picker";
import { File } from "expo-file-system";
import { setAudioModeAsync, useAudioPlayer, useAudioPlayerStatus } from "expo-audio";
import Slider from "@react-native-community/slider";
import { useLocalSearchParams, useRouter } from "expo-router";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Modal,
  Pressable,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { tokenStore } from "@/api/client";
import {
  fetchAudioDetail,
  generateAudioSubtitlesWindow,
  generateLocalAudioSubtitles,
  parseRawSubtitleTextLocal,
  putAudioSubtitles,
  resolvePlaybackSource,
  saveAudioProgress,
  type AudioCue,
  type AudioSiblingTrack
} from "@/api/importAudio";
import { useAuth } from "@/auth/AuthProvider";
import { AppIcon } from "@/components/AppIcon";
import {
  AcousticDotVisualizer,
  MiniWaveDots,
  PulsePlayButton
} from "@/components/LuminousEffects";
import { LookupSheet } from "@/components/LookupSheet";
import { usePreferences } from "@/hooks/usePreferences";
import {
  getLocalLibraryItem,
  isLocalImportId,
  listLocalAudioSiblings,
  updateLocalLibraryItem,
  type LocalLibraryItem
} from "@/lib/localLibrary";
import {
  getPreferences,
  normalizeSupportedLang,
  updatePreferences,
  type LearningLanguage
} from "@/lib/preferences";
import { findActiveCueIndex } from "@/lib/subtitleTiming";
import { tokenizeTextChunk } from "@/lib/tokenizeText";
import { colors, radius, spacing } from "@/theme";

type DisplayMode = "blind" | "target" | "bilingual";

const RATES = [0.75, 0.85, 1.0, 1.25] as const;

function formatClock(sec: number) {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

function parseSavedAudioSec(lastPosition?: string): number {
  const match = /^audio:(\d+(?:\.\d+)?)$/.exec(lastPosition || "");
  return match ? Math.max(0, Number(match[1])) : 0;
}

function cleanWordToken(token: string) {
  return token.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, "");
}

/**
 * 私有音频精听播放器（Web & Android 实时同步）：
 * - 原生 expo-audio 流式播放 + 断点续听 + ±5s + 0.75x~1.25x 倍速
 * - 三态切换：盲听（点击单句偷看） / 仅原文 / 双语
 * - 单句循环 + AI 增量双语转写 + 导入 .srt/.vtt/原文
 * - 逐词点击查词并加入生词本
 */
export default function ImportedAudioPlayerScreen() {
  const router = useRouter();
  const { user } = useAuth();
  const prefs = usePreferences();
  const params = useLocalSearchParams<{
    id?: string;
    title?: string;
    language?: string;
    autoPlay?: string;
  }>();
  const id = typeof params.id === "string" ? params.id : "";
  const isLocal = isLocalImportId(id);
  const shouldAutoPlay = params.autoPlay === "1";

  const localItemRef = useRef<LocalLibraryItem | null>(null);
  const localUserIdRef = useRef<string>(user?.id ?? "");

  const player = useAudioPlayer(null);
  const status = useAudioPlayerStatus(player);
  const listRef = useRef<FlatList<AudioCue>>(null);
  const resumedRef = useRef(false);
  const hasPlayedRef = useRef(false);
  const didAutoAdvanceRef = useRef(false);
  const autoGenTriggeredForIdRef = useRef<string | null>(null);
  const lastLoopSeekAtRef = useRef(0);
  const lastSavedSecRef = useRef(0);
  const abortGenRef = useRef(false);

  const [sourceReadyId, setSourceReadyId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [title, setTitle] = useState(typeof params.title === "string" ? params.title : "音频精听");
  const [folder, setFolder] = useState<string | null>(null);
  const [language, setLanguage] = useState<LearningLanguage>(
    normalizeSupportedLang(typeof params.language === "string" ? params.language : undefined) ??
      getPreferences().learningLang
  );
  const [initialDurationSec, setInitialDurationSec] = useState(0);
  const [savedSec, setSavedSec] = useState(0);
  const [cues, setCues] = useState<AudioCue[]>([]);
  const [siblings, setSiblings] = useState<AudioSiblingTrack[]>([]);

  const [rate, setRate] = useState<number>(1.0);
  const [subtitleOffsetSec, setSubtitleOffsetSec] = useState(0);
  const [displayMode, setDisplayMode] = useState<DisplayMode>("bilingual");
  const [waveEnabled, setWaveEnabled] = useState(true);
  const [waveRippleTick, setWaveRippleTick] = useState(0);
  const [waveRippleOrigin, setWaveRippleOrigin] = useState(0.5);
  const [loopActive, setLoopActive] = useState(false);
  const [loopIndex, setLoopIndex] = useState<number | null>(null);
  const [peeked, setPeeked] = useState<Record<number, boolean>>({});
  const [seeking, setSeeking] = useState(false);
  const [seekPreview, setSeekPreview] = useState(0);

  // AI transcription state
  const [generating, setGenerating] = useState(false);
  const [genProgress, setGenProgress] = useState("");
  const [genError, setGenError] = useState("");

  // Import SRT / plain text modal
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");
  const [translateMissing, setTranslateMissing] = useState(true);
  const [savingImport, setSavingImport] = useState(false);

  // Word lookup sheet (P3: freeze tapped cue timestamp & translation, resume only if lookup paused)
  const [lookupWord, setLookupWord] = useState<string | null>(null);
  const [lookupContext, setLookupContext] = useState("");
  const [lookupTranslation, setLookupTranslation] = useState<string | undefined>(undefined);
  const [lookupTimestampSec, setLookupTimestampSec] = useState<number | undefined>(undefined);
  const pausedByLookupRef = useRef(false);

  const currentTime = seeking ? seekPreview : status.currentTime ?? 0;
  const duration = (status.duration && status.duration > 0 ? status.duration : initialDurationSec) || 0;
  const isPlaying = Boolean(status.playing);

  const activeCueIndex = useMemo(
    () => findActiveCueIndex(cues, currentTime + subtitleOffsetSec),
    [cues, currentTime, subtitleOffsetSec]
  );

  const currentSiblingIdx = useMemo(
    () => siblings.findIndex((item) => item.id === id),
    [siblings, id]
  );
  const prevTrack = currentSiblingIdx > 0 ? siblings[currentSiblingIdx - 1] : null;
  const nextTrack =
    currentSiblingIdx >= 0 && currentSiblingIdx < siblings.length - 1
      ? siblings[currentSiblingIdx + 1]
      : null;

  useEffect(() => {
    void setAudioModeAsync({
      allowsRecording: false,
      playsInSilentMode: true,
      shouldPlayInBackground: true,
      interruptionMode: "doNotMix"
    }).catch(() => undefined);
  }, []);

  // Load audio metadata, persisted transcript & audio stream source
  const persistProgress = useCallback(
    async (sec: number, dur?: number) => {
      if (!id) return;
      if (isLocal) {
        const uid = localUserIdRef.current || user?.id || "";
        if (!uid) return;
        await updateLocalLibraryItem(uid, id, {
          lastPosition: `audio:${Math.max(0, Math.floor(sec))}`,
          ...(dur && dur > 0 ? { durationSec: Math.round(dur) } : {})
        }).catch(() => undefined);
        return;
      }
      await saveAudioProgress(id, sec, dur).catch(() => undefined);
    },
    [id, isLocal, user?.id]
  );

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    resumedRef.current = false;
    hasPlayedRef.current = false;
    didAutoAdvanceRef.current = false;
    autoGenTriggeredForIdRef.current = null;
    abortGenRef.current = true;
    localItemRef.current = null;
    setSourceReadyId(null);
    setLoading(true);
    setError("");
    setGenError("");
    setLoopActive(false);
    setLoopIndex(null);
    setPeeked({});

    void (async () => {
      try {
        if (isLocal) {
          const uid =
            user?.id ||
            (await tokenStore.getUser<{ id?: string }>().then((u) => u?.id ?? "")) ||
            "";
          localUserIdRef.current = uid;
          const localItem = uid ? await getLocalLibraryItem(uid, id) : null;
          if (cancelled) return;
          if (!localItem) {
            setError("本机未找到该音频文件");
            return;
          }
          localItemRef.current = localItem;
          setTitle(localItem.title || "音频精听");
          setFolder(localItem.folder ?? null);
          setLanguage(normalizeSupportedLang(localItem.language) ?? getPreferences().learningLang);
          setInitialDurationSec(localItem.durationSec ?? 0);
          setCues(Array.isArray(localItem.transcript) ? localItem.transcript : []);
          const localSibs = await listLocalAudioSiblings(uid, localItem.folder ?? null);
          if (cancelled) return;
          setSiblings(
            localSibs.map((s) => ({
              id: s.id,
              title: s.title,
              folder: s.folder,
              durationSec: s.durationSec,
              unitCount: s.unitCount,
              lastPosition: s.lastPosition,
              language: s.language
            }))
          );
          const saved = parseSavedAudioSec(localItem.lastPosition);
          setSavedSec(saved);
          lastSavedSecRef.current = saved;
          player.replace({ uri: localItem.localUri });
          setSourceReadyId(id);
          return;
        }

        const detail = await fetchAudioDetail(id);
        if (cancelled) return;
        const doc = detail.document;
        setTitle(doc.title || "音频精听");
        setFolder(doc.folder ?? null);
        setLanguage(normalizeSupportedLang(doc.language) ?? getPreferences().learningLang);
        setInitialDurationSec(doc.durationSec ?? 0);
        setCues(Array.isArray(doc.transcript) ? doc.transcript : []);
        setSiblings(detail.siblings ?? []);
        const saved = parseSavedAudioSec(doc.lastPosition);
        setSavedSec(saved);
        lastSavedSecRef.current = saved;

        const source = await resolvePlaybackSource(id, detail.streamUrl, {
          mimeType: doc.mimeType,
          sizeBytes: doc.sizeBytes
        });
        if (cancelled) return;
        player.replace(source);
        setSourceReadyId(id);
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : "加载音频失败");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      abortGenRef.current = true;
      try {
        player.pause();
      } catch {
        // ignore unmount pause error
      }
    };
  }, [id, isLocal, player, user?.id]);

  // Auto-resume saved position (and auto-play when advancing from previous track) once loaded
  useEffect(() => {
    if (sourceReadyId !== id || resumedRef.current || !status.isLoaded) return;
    resumedRef.current = true;
    const effectiveDur = status.duration && status.duration > 0 ? status.duration : initialDurationSec;
    if (savedSec > 2 && (effectiveDur === 0 || savedSec < effectiveDur - 2)) {
      void player.seekTo(savedSec);
    } else if (shouldAutoPlay) {
      void player.seekTo(0);
    }
    if (shouldAutoPlay) {
      try {
        player.play();
      } catch {
        // ignore auto-play error
      }
    }
    if (status.duration && status.duration > 0 && !initialDurationSec) {
      void persistProgress(savedSec, status.duration);
    }
  }, [sourceReadyId, id, status.isLoaded, status.duration, savedSec, initialDurationSec, shouldAutoPlay, player, persistProgress]);

  // Track whether current audio has actually played (guards against stale status on track switch)
  useEffect(() => {
    if (sourceReadyId === id && status.playing && (status.currentTime ?? 0) > 0.25) {
      hasPlayedRef.current = true;
    }
  }, [sourceReadyId, id, status.playing, status.currentTime]);

  // Apply playback rate
  useEffect(() => {
    try {
      player.setPlaybackRate(rate);
    } catch {
      // ignore before loaded
    }
  }, [rate, status.isLoaded, player]);

  // Single-sentence loop & periodic progress persistence
  useEffect(() => {
    if (sourceReadyId !== id) return;
    const t = status.currentTime ?? 0;
    if (loopActive && loopIndex !== null && cues[loopIndex]) {
      const target = cues[loopIndex];
      const end = target.start + Math.max(0.6, target.dur);
      if (t >= end || status.didJustFinish) {
        const now = Date.now();
        if (now - lastLoopSeekAtRef.current >= 450) {
          lastLoopSeekAtRef.current = now;
          void player
            .seekTo(target.start)
            .then(() => {
              player.play();
              try {
                player.setPlaybackRate(rate);
              } catch {
                // ignore
              }
            })
            .catch(() => undefined);
        }
        return;
      }
    }
    if (isPlaying && Math.abs(Math.floor(t) - lastSavedSecRef.current) >= 6) {
      lastSavedSecRef.current = Math.floor(t);
      void persistProgress(t, duration > 0 ? duration : undefined);
    }
  }, [sourceReadyId, status.currentTime, status.didJustFinish, isPlaying, loopActive, loopIndex, cues, id, duration, rate, player, persistProgress]);

  // Gently follow active cue
  useEffect(() => {
    if (activeCueIndex < 0 || cues.length === 0) return;
    try {
      listRef.current?.scrollToIndex({
        index: activeCueIndex,
        viewPosition: 0.35,
        animated: true
      });
    } catch {
      // ignore out-of-range
    }
  }, [activeCueIndex, cues.length]);

  const togglePlay = useCallback(() => {
    if (isPlaying) {
      player.pause();
      void persistProgress(status.currentTime ?? 0, duration > 0 ? duration : undefined);
    } else {
      const atEnd =
        Boolean(status.didJustFinish) ||
        (duration > 0 && (status.currentTime ?? 0) >= duration - 0.5);
      if (atEnd) {
        void player
          .seekTo(0)
          .then(() => {
            player.play();
            try {
              player.setPlaybackRate(rate);
            } catch {
              // ignore
            }
          })
          .catch(() => {
            player.play();
          });
      } else {
        player.play();
        try {
          player.setPlaybackRate(rate);
        } catch {
          // ignore
        }
      }
    }
  }, [isPlaying, player, id, status.currentTime, status.didJustFinish, duration, rate]);

  const seekTo = useCallback(
    (sec: number, autoPlay = false) => {
      const clamped = Math.max(0, duration > 0 ? Math.min(duration, sec) : sec);
      const shouldResume = autoPlay || isPlaying || Boolean(player.playing);
      // 必须先等 ExoPlayer seekTo 完成再调用 play()，并消除 isPlaying 陈旧状态导致的回拖静音
      void player
        .seekTo(clamped)
        .then(() => {
          if (shouldResume) {
            player.play();
            try {
              player.setPlaybackRate(rate);
            } catch {
              // ignore
            }
          }
        })
        .catch(() => {
          if (shouldResume) {
            try {
              player.play();
            } catch {
              // ignore
            }
          }
        });
    },
    [duration, isPlaying, player, rate]
  );

  const jumpBy = useCallback(
    (delta: number) => {
      seekTo((status.currentTime ?? 0) + delta);
    },
    [seekTo, status.currentTime]
  );

  const toggleLoop = useCallback(() => {
    setLoopActive((prev) => {
      const next = !prev;
      if (next) {
        setLoopIndex(activeCueIndex >= 0 ? activeCueIndex : cues.length > 0 ? 0 : null);
      } else {
        setLoopIndex(null);
      }
      return next;
    });
  }, [activeCueIndex, cues.length]);

  const startAiTranscription = useCallback(
    async (force = false) => {
      if (generating || !id) return;
      setGenerating(true);
      setGenError("");
      abortGenRef.current = false;

      const totalSec = duration > 0 ? Math.round(duration) : 0;
      let startSec = 0;

      try {
        if (isLocal) {
          const localItem = localItemRef.current;
          if (!localItem) {
            setGenError("本机音频未就绪，请返回重试。");
            return;
          }
          setGenProgress("正在准备上传本地音频（不占云端空间）…");
          const uid = localUserIdRef.current || user?.id || "";
          const res = await generateLocalAudioSubtitles(localItem, totalSec || undefined, {
            onProgress: (text) => setGenProgress(text),
            onPartialCues: (partial) => {
              setCues(partial);
              if (uid && partial.length > 0) {
                void updateLocalLibraryItem(uid, id, {
                  transcript: partial,
                  unitCount: partial.length
                });
              }
            }
          });
          if (Array.isArray(res.cues) && res.cues.length > 0) {
            setCues(res.cues);
            if (uid) {
              await updateLocalLibraryItem(uid, id, {
                transcript: res.cues,
                unitCount: res.cues.length,
                ...(res.durationSec && res.durationSec > 0 ? { durationSec: Math.round(res.durationSec) } : {})
              });
            }
          } else {
            setGenError("未识别出有效字幕内容。");
          }
          return;
        }

        while (!abortGenRef.current) {
          setGenProgress(
            startSec === 0
              ? "高精度语音识别与双语对齐中（约 5–10 秒）…"
              : totalSec > 0
                ? `AI 转写中 ${formatClock(startSec)} / ${formatClock(totalSec)}…`
                : `正在转写第 ${Math.floor(startSec / 30) + 1} 段…`
          );
          const res = await generateAudioSubtitlesWindow(id, startSec, totalSec || undefined, force);
          if (Array.isArray(res.cues)) {
            setCues(res.cues);
          }
          if (res.done || typeof res.nextStartSec !== "number") {
            break;
          }
          startSec = res.nextStartSec;
          if (startSec > 3600) break;
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : "";
        setGenError(
          msg.includes("INSUFFICIENT_CREDITS") || msg.includes("配额不足")
            ? "配额不足，已识别部分已保存，请前往积分账户充值或等待刷新。"
            : msg || "转写中断，已识别部分已保存，可点击继续。"
        );
      } finally {
        setGenerating(false);
        setGenProgress("");
      }
    },
    [duration, generating, id, isLocal, user?.id]
  );

  const pickLocalSubtitleFile = useCallback(async () => {
    try {
      const picked = await DocumentPicker.getDocumentAsync({
        type: ["text/*", "*/*"],
        copyToCacheDirectory: true
      });
      if (picked.canceled || !picked.assets?.[0]) return;
      const text = await new File(picked.assets[0].uri).text();
      setImportText(text);
    } catch {
      Alert.alert("读取失败", "请选择 UTF-8 编码的 .srt / .vtt / .lrc / .txt 文件。");
    }
  }, []);

  const handleSaveImport = useCallback(async () => {
    if (!importText.trim()) {
      Alert.alert("内容为空", "请粘贴字幕或原文文本。");
      return;
    }
    setSavingImport(true);
    try {
      if (isLocal) {
        const parsed = parseRawSubtitleTextLocal(importText, duration > 0 ? Math.round(duration) : undefined);
        if (parsed.length === 0) {
          Alert.alert("解析失败", "未识别出有效字幕内容，请检查格式。");
          return;
        }
        setCues(parsed);
        const uid = localUserIdRef.current || user?.id || "";
        if (uid) {
          await updateLocalLibraryItem(uid, id, {
            transcript: parsed,
            unitCount: parsed.length
          });
        }
        setImportOpen(false);
        setImportText("");
        return;
      }
      const res = await putAudioSubtitles(id, {
        rawText: importText,
        durationSec: duration > 0 ? Math.round(duration) : undefined,
        translateMissing
      });
      setCues(res.cues ?? []);
      setImportOpen(false);
      setImportText("");
    } catch (e) {
      Alert.alert("导入失败", e instanceof Error ? e.message : "请检查字幕格式后重试");
    } finally {
      setSavingImport(false);
    }
  }, [duration, id, importText, translateMissing]);

  const openSibling = useCallback(
    (track: AudioSiblingTrack, autoPlay = false) => {
      router.replace({
        pathname: "/import/audio",
        params: {
          id: track.id,
          title: track.title,
          language: track.language ?? language,
          ...(autoPlay ? { autoPlay: "1" } : {})
        }
      } as never);
    },
    [language, router]
  );

  // Auto-advance to next track in the same album when current track finishes
  useEffect(() => {
    if (
      sourceReadyId !== id ||
      didAutoAdvanceRef.current ||
      !hasPlayedRef.current ||
      loopActive ||
      !prefs.autoPlayNextAudio ||
      !nextTrack
    ) {
      return;
    }
    const reachedEnd =
      Boolean(status.didJustFinish) ||
      (duration > 1 && !status.playing && (status.currentTime ?? 0) >= duration - 0.35);
    if (!reachedEnd) return;

    didAutoAdvanceRef.current = true;
    void saveAudioProgress(id, duration > 0 ? duration : status.currentTime ?? 0, duration > 0 ? duration : undefined).catch(
      () => undefined
    );
    openSibling(nextTrack, true);
  }, [
    sourceReadyId,
    id,
    loopActive,
    prefs.autoPlayNextAudio,
    nextTrack,
    status.didJustFinish,
    status.playing,
    status.currentTime,
    duration,
    openSibling
  ]);

  // Auto-generate AI subtitles when entering a new track with no transcript (if preference enabled)
  useEffect(() => {
    if (
      loading ||
      error ||
      sourceReadyId !== id ||
      !prefs.autoGenerateAudioSubtitles ||
      cues.length > 0 ||
      generating ||
      autoGenTriggeredForIdRef.current === id
    ) {
      return;
    }
    autoGenTriggeredForIdRef.current = id;
    void startAiTranscription(false);
  }, [
    loading,
    error,
    sourceReadyId,
    id,
    prefs.autoGenerateAudioSubtitles,
    cues.length,
    generating,
    startAiTranscription
  ]);

  return (
    <SafeAreaView edges={["top"]} style={styles.safe}>
      {/* Top Bar */}
      <View style={styles.topBar}>
        <Pressable hitSlop={10} onPress={() => router.back()} style={styles.backBtn}>
          <AppIcon color={colors.text} name="back" size={22} />
        </Pressable>
        <View style={styles.topCenter}>
          {folder ? (
            <Text numberOfLines={1} style={styles.folderTag}>
              {folder}
            </Text>
          ) : null}
          <Text numberOfLines={1} style={styles.topTitle}>
            {title}
          </Text>
        </View>
        <Pressable onPress={() => setImportOpen(true)} style={styles.importSubBtn}>
          <Text style={styles.importSubBtnText}>导入字幕</Text>
        </Pressable>
      </View>

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator color={colors.brand500} />
          <Text style={styles.hint}>正在加载音频与字幕…</Text>
        </View>
      ) : error ? (
        <View style={styles.center}>
          <Text style={styles.errorText}>{error}</Text>
        </View>
      ) : (
        <>
          {/* Deep Space Aurora Audio Stage Card（P7 单层流动粒子水波，不叠双层动画） */}
          <View
            style={[
              styles.stage,
              displayMode === "blind" && styles.stageBlind,
              loopActive && styles.stageLoop
            ]}
          >
            {/* 声波粒子水波舞台顶部状态 + 28×4 流动水波 */}
            <View style={styles.stageHeaderRow}>
              <View style={styles.stageModeBadge}>
                <MiniWaveDots
                  color={
                    displayMode === "blind"
                      ? "#818CF8"
                      : loopActive
                        ? "#FBBF24"
                        : "#34D399"
                  }
                  height={10}
                  playing={isPlaying}
                />
                <Text style={styles.stageModeText}>
                  {loopActive
                    ? "单句精听循环"
                    : displayMode === "blind"
                      ? "盲听专注模式"
                      : displayMode === "target"
                        ? "仅原文精听"
                        : "双语声波精听"}
                </Text>
              </View>
              <View style={styles.stageRightMeta}>
                <Pressable
                  hitSlop={6}
                  onPress={() => setWaveEnabled((prev) => !prev)}
                  style={styles.stageWaveToggle}
                >
                  <Text style={styles.stageWaveToggleText}>
                    {waveEnabled ? "水波开" : "水波关"}
                  </Text>
                </Pressable>
                <Text style={styles.stageRatePill}>{rate}x</Text>
              </View>
            </View>

            <View style={styles.visualizerWrap}>
              <AcousticDotVisualizer
                enabled={waveEnabled}
                mode={loopActive ? "loop" : displayMode}
                playing={isPlaying}
                rippleOrigin={waveRippleOrigin}
                rippleTrigger={waveRippleTick}
              />
            </View>

            <View style={styles.sliderRow}>
              <Text style={styles.clock}>{formatClock(currentTime)}</Text>
              <Slider
                maximumTrackTintColor="rgba(148, 163, 184, 0.24)"
                maximumValue={duration > 0 ? duration : 1}
                minimumTrackTintColor={
                  displayMode === "blind" ? "#818CF8" : loopActive ? "#FBBF24" : "#34D399"
                }
                minimumValue={0}
                onSlidingComplete={(val) => {
                  setSeeking(false);
                  seekTo(val);
                }}
                onSlidingStart={() => setSeeking(true)}
                onValueChange={(val) => setSeekPreview(val)}
                style={styles.slider}
                thumbTintColor={
                  displayMode === "blind" ? "#C7D2FE" : loopActive ? "#FDE68A" : "#6EE7B7"
                }
                value={Math.min(currentTime, duration > 0 ? duration : 1)}
              />
              <Text style={styles.clockRight}>{formatClock(duration)}</Text>
            </View>

            <View style={styles.transportRow}>
              <Pressable
                disabled={!prevTrack}
                onPress={() => prevTrack && openSibling(prevTrack, isPlaying)}
                style={({ pressed }) => [
                  styles.smallCtrl,
                  !prevTrack && styles.ctrlDisabled,
                  pressed && styles.ctrlPressed
                ]}
              >
                <AppIcon color={colors.textSecondary} name="prev" size={18} />
              </Pressable>

              <Pressable
                onPress={() => {
                  setWaveRippleOrigin(0.32);
                  setWaveRippleTick((n) => n + 1);
                  jumpBy(-5);
                }}
                style={({ pressed }) => [styles.stepBtn, pressed && styles.ctrlPressed]}
              >
                <AppIcon color={colors.text} name="rewind5" size={16} />
                <Text style={styles.stepText}>-5s</Text>
              </Pressable>

              <PulsePlayButton
                onPress={() => {
                  setWaveRippleOrigin(0.5);
                  setWaveRippleTick((n) => n + 1);
                  togglePlay();
                }}
                playing={isPlaying}
                size={50}
              />

              <Pressable
                onPress={() => {
                  setWaveRippleOrigin(0.68);
                  setWaveRippleTick((n) => n + 1);
                  jumpBy(5);
                }}
                style={({ pressed }) => [styles.stepBtn, pressed && styles.ctrlPressed]}
              >
                <Text style={styles.stepText}>+5s</Text>
                <AppIcon color={colors.text} name="forward5" size={16} />
              </Pressable>

              <Pressable
                disabled={!nextTrack}
                onPress={() => nextTrack && openSibling(nextTrack, isPlaying)}
                style={({ pressed }) => [
                  styles.smallCtrl,
                  !nextTrack && styles.ctrlDisabled,
                  pressed && styles.ctrlPressed
                ]}
              >
                <AppIcon color={colors.textSecondary} name="next" size={18} />
              </Pressable>
            </View>

            {/* Intensive Controls: 盲听三态 / 单句循环 / 倍速 */}
            <View style={styles.chipRow}>
              {(
                [
                  { key: "blind", label: "盲听" },
                  { key: "target", label: "仅原文" },
                  { key: "bilingual", label: "双语" }
                ] as const
              ).map((item) => (
                <Pressable
                  key={item.key}
                  onPress={() => {
                    setDisplayMode(item.key);
                    if (item.key !== "blind") setPeeked({});
                  }}
                  style={[styles.chip, displayMode === item.key && styles.chipOn]}
                >
                  <Text style={[styles.chipText, displayMode === item.key && styles.chipTextOn]}>
                    {item.label}
                  </Text>
                </Pressable>
              ))}

              <Pressable
                onPress={toggleLoop}
                style={[styles.chip, loopActive && styles.chipOn]}
              >
                <Text style={[styles.chipText, loopActive && styles.chipTextOn]}>
                  {loopActive ? "循环中" : "单句循环"}
                </Text>
              </Pressable>

              <Pressable
                onPress={() => {
                  const idx = RATES.indexOf(rate as (typeof RATES)[number]);
                  setRate(RATES[(idx + 1) % RATES.length]);
                }}
                style={[styles.chip, rate !== 1 && styles.chipOn]}
              >
                <Text style={[styles.chipText, rate !== 1 && styles.chipTextOn]}>
                  {rate}x
                </Text>
              </Pressable>

              <Pressable
                onPress={() => setSubtitleOffsetSec((v) => Number((v - 0.5).toFixed(1)))}
                style={styles.chip}
              >
                <Text style={styles.chipText}>-0.5s</Text>
              </Pressable>
              {subtitleOffsetSec !== 0 ? (
                <Pressable
                  onPress={() => setSubtitleOffsetSec(0)}
                  style={[styles.chip, styles.chipOn]}
                >
                  <Text style={[styles.chipText, styles.chipTextOn]}>
                    {subtitleOffsetSec > 0 ? `+${subtitleOffsetSec}s` : `${subtitleOffsetSec}s`}
                  </Text>
                </Pressable>
              ) : null}
              <Pressable
                onPress={() => setSubtitleOffsetSec((v) => Number((v + 0.5).toFixed(1)))}
                style={styles.chip}
              >
                <Text style={styles.chipText}>+0.5s</Text>
              </Pressable>

              <Pressable
                onPress={() => void updatePreferences({ autoPlayNextAudio: !prefs.autoPlayNextAudio })}
                style={[styles.chip, prefs.autoPlayNextAudio && styles.chipOn]}
              >
                <Text style={[styles.chipText, prefs.autoPlayNextAudio && styles.chipTextOn]}>
                  {prefs.autoPlayNextAudio ? "连播开" : "连播关"}
                </Text>
              </Pressable>

              <Pressable
                onPress={() =>
                  void updatePreferences({
                    autoGenerateAudioSubtitles: !prefs.autoGenerateAudioSubtitles
                  })
                }
                style={[styles.chip, prefs.autoGenerateAudioSubtitles && styles.chipOn]}
              >
                <Text style={[styles.chipText, prefs.autoGenerateAudioSubtitles && styles.chipTextOn]}>
                  {prefs.autoGenerateAudioSubtitles ? "自动字幕开" : "自动字幕关"}
                </Text>
              </Pressable>
            </View>
          </View>

          {generating ? (
            <View style={styles.genBanner}>
              <ActivityIndicator color={colors.brand600} size="small" />
              <Text style={styles.genBannerText}>{genProgress || "AI 双语转写中…"}</Text>
              <Pressable onPress={() => { abortGenRef.current = true; }}>
                <Text style={styles.genStopText}>暂停</Text>
              </Pressable>
            </View>
          ) : null}

          {genError ? <Text style={styles.genError}>{genError}</Text> : null}

          {/* Transcript List */}
          {cues.length === 0 ? (
            <View style={styles.emptyBox}>
              <Text style={styles.emptyTitle}>还没有字幕文稿</Text>
              <Text style={styles.emptyHint}>
                用 AI 自动生成双语字幕（按时长 0.5 配额/分钟，生成后云端永久保存不重复扣费），或免费导入 .srt / .vtt / 原文文本。
              </Text>
              <View style={styles.emptyActions}>
                <Pressable
                  disabled={generating}
                  onPress={() => void startAiTranscription(false)}
                  style={[styles.primaryAction, generating && styles.ctrlDisabled]}
                >
                  <Text style={styles.primaryActionText}>
                    {generating ? "正在生成字幕…" : "AI 生成双语字幕"}
                  </Text>
                </Pressable>
                <Pressable onPress={() => setImportOpen(true)} style={styles.secondaryAction}>
                  <Text style={styles.secondaryActionText}>导入 .srt / 原文</Text>
                </Pressable>
              </View>

              <View style={styles.autoGenRow}>
                <View style={styles.autoGenTextWrap}>
                  <Text style={styles.autoGenLabel}>以后进入新音频默认自动生成</Text>
                  <Text style={styles.autoGenHint}>开启后切到无字幕曲目会自动开始 AI 识别</Text>
                </View>
                <Switch
                  onValueChange={(value) =>
                    void updatePreferences({ autoGenerateAudioSubtitles: value })
                  }
                  thumbColor="#fff"
                  trackColor={{ false: colors.border, true: colors.brand500 }}
                  value={prefs.autoGenerateAudioSubtitles}
                />
              </View>
            </View>
          ) : (
            <FlatList
              ref={listRef}
              contentContainerStyle={styles.listContent}
              data={cues}
              keyExtractor={(item, idx) => `${idx}-${item.start}`}
              ListHeaderComponent={
                <View style={styles.listHead}>
                  <Text style={styles.listHeadText}>共 {cues.length} 句 · 点时间跳转，点词查释义</Text>
                  <View style={styles.cueActions}>
                    <Pressable disabled={generating} onPress={() => void startAiTranscription(true)}>
                      <Text style={styles.retranscribeText}>重新识别</Text>
                    </Pressable>
                    <Pressable disabled={generating} onPress={() => void startAiTranscription(false)}>
                      <Text style={styles.continueGenText}>补全剩余</Text>
                    </Pressable>
                  </View>
                </View>
              }
              onScrollToIndexFailed={(info) => {
                listRef.current?.scrollToOffset({
                  offset: Math.max(0, info.averageItemLength * info.index),
                  animated: true
                });
              }}
              renderItem={({ item, index }) => {
                const isActive = index === activeCueIndex;
                const isLooped = loopActive && index === loopIndex;
                const isMasked = displayMode === "blind" && !peeked[index];
                const tokens = tokenizeTextChunk(item.text, language);

                return (
                  <View style={[styles.cueCard, isActive && styles.cueCardActive]}>
                    <View style={styles.cueHead}>
                      <Pressable
                        onPress={() => {
                          if (loopActive) setLoopIndex(index);
                          seekTo(item.start, true);
                        }}
                        style={[styles.timePill, isActive && styles.timePillActive]}
                      >
                        <Text style={[styles.timePillText, isActive && styles.timePillTextActive]}>
                          {formatClock(item.start)}
                        </Text>
                      </Pressable>

                      <View style={styles.cueActions}>
                        {displayMode === "blind" && peeked[index] ? (
                          <Pressable
                            onPress={() => setPeeked((prev) => ({ ...prev, [index]: false }))}
                            style={styles.cueSmallBtn}
                          >
                            <Text style={styles.cueSmallBtnText}>遮罩</Text>
                          </Pressable>
                        ) : null}
                        <Pressable
                          onPress={() => {
                            if (isLooped) {
                              setLoopActive(false);
                              setLoopIndex(null);
                            } else {
                              setLoopActive(true);
                              setLoopIndex(index);
                              seekTo(item.start, true);
                            }
                          }}
                          style={[styles.cueSmallBtn, isLooped && styles.cueSmallBtnActive]}
                        >
                          <Text
                            style={[styles.cueSmallBtnText, isLooped && styles.cueSmallBtnTextActive]}
                          >
                            {isLooped ? "循环中" : "循环"}
                          </Text>
                        </Pressable>
                      </View>
                    </View>

                    {isMasked ? (
                      <Pressable
                        onPress={() => setPeeked((prev) => ({ ...prev, [index]: true }))}
                        style={styles.blindMask}
                      >
                        <Text style={styles.blindMaskText}>盲听中 · 点击偷看本句原文</Text>
                      </Pressable>
                    ) : (
                      <>
                        <View style={styles.wordsWrap}>
                          {tokens.map((tok, tIdx) => {
                            if (!tok.clean) {
                              return (
                                <Text key={tIdx} style={styles.wordSpace}>
                                  {tok.raw}
                                </Text>
                              );
                            }
                            return (
                              <Pressable
                                key={tIdx}
                                onPress={() => {
                                  pausedByLookupRef.current = Boolean(isPlaying);
                                  if (isPlaying) player.pause();
                                  setLookupContext(item.text);
                                  setLookupTranslation(item.zh || undefined);
                                  setLookupTimestampSec(Math.max(0, Math.floor(item.start)));
                                  setLookupWord(tok.clean!);
                                }}
                              >
                                <Text style={[styles.wordText, isActive && styles.wordTextActive]}>
                                  {tok.raw}
                                </Text>
                              </Pressable>
                            );
                          })}
                        </View>
                        {displayMode === "bilingual" && item.zh ? (
                          <Text style={styles.zhText}>{item.zh}</Text>
                        ) : null}
                      </>
                    )}
                  </View>
                );
              }}
              showsVerticalScrollIndicator={false}
            />
          )}
        </>
      )}

      {/* Word Lookup Sheet */}
      <LookupSheet
        context={lookupContext}
        language={language}
        onClose={() => {
          setLookupWord(null);
          setLookupTranslation(undefined);
          setLookupTimestampSec(undefined);
          if (pausedByLookupRef.current) {
            pausedByLookupRef.current = false;
            player.play();
          }
        }}
        sourceType="import"
        sourceUrl={`import://${id}`}
        timestampSec={lookupTimestampSec}
        translatedSentence={lookupTranslation}
        word={lookupWord}
      />

      {/* Import Subtitles Modal */}
      <Modal
        animationType="slide"
        onRequestClose={() => setImportOpen(false)}
        transparent
        visible={importOpen}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalSheet}>
            <Text style={styles.modalTitle}>导入字幕或原文</Text>
            <Text style={styles.modalHint}>
              支持 .srt / .vtt / .lrc 文件或直接粘贴教材原文，自动同步到网页端。
            </Text>

            <Pressable onPress={() => void pickLocalSubtitleFile()} style={styles.pickFileBtn}>
              <Text style={styles.pickFileBtnText}>从手机选择 .srt / .vtt / .txt 文件</Text>
            </Pressable>

            <TextInput
              multiline
              onChangeText={setImportText}
              placeholder="在此粘贴 SRT/VTT/LRC 或每行一句的原文…"
              placeholderTextColor={colors.textTertiary}
              style={styles.modalInput}
              textAlignVertical="top"
              value={importText}
            />

            <Pressable
              onPress={() => setTranslateMissing((prev) => !prev)}
              style={styles.toggleRow}
            >
              <View style={[styles.checkbox, translateMissing && styles.checkboxOn]}>
                {translateMissing ? <Text style={styles.checkMark}>✓</Text> : null}
              </View>
              <Text style={styles.toggleLabel}>自动补全缺失中文翻译（最多 40 句）</Text>
            </Pressable>

            <View style={styles.modalBtns}>
              <Pressable onPress={() => setImportOpen(false)} style={styles.modalCancel}>
                <Text style={styles.modalCancelText}>取消</Text>
              </Pressable>
              <Pressable
                disabled={savingImport}
                onPress={() => void handleSaveImport()}
                style={[styles.modalSave, savingImport && styles.ctrlDisabled]}
              >
                <Text style={styles.modalSaveText}>{savingImport ? "保存中…" : "保存字幕"}</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bgSubtle },
  topBar: {
    minHeight: 52,
    paddingHorizontal: spacing.md,
    paddingVertical: 6,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: colors.bg,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderSubtle
  },
  backBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: "rgba(255,255,255,0.06)",
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    alignItems: "center",
    justifyContent: "center"
  },
  topCenter: { flex: 1, minWidth: 0 },
  folderTag: { fontSize: 11, fontWeight: "700", color: colors.brand600 },
  topTitle: { fontSize: 15, fontWeight: "700", color: colors.text },
  importSubBtn: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.brand50,
    borderWidth: 1,
    borderColor: "rgba(52, 211, 153, 0.28)"
  },
  importSubBtnText: { fontSize: 11.5, fontWeight: "700", color: colors.brand700 },
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 10, padding: 24 },
  hint: { fontSize: 13, color: colors.textTertiary },
  errorText: { fontSize: 14, color: colors.danger, textAlign: "center" },
  stage: {
    marginHorizontal: spacing.md,
    marginTop: spacing.sm,
    borderRadius: radius.xl,
    backgroundColor: "#0E182D",
    borderWidth: 1,
    borderColor: "rgba(52, 211, 153, 0.26)",
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.md,
    overflow: "hidden"
  },
  stageBlind: {
    borderColor: "rgba(129, 140, 248, 0.34)"
  },
  stageLoop: {
    borderColor: "rgba(251, 191, 36, 0.36)"
  },
  stageHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 6
  },
  stageModeBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 9,
    paddingVertical: 3.5,
    borderRadius: radius.pill,
    backgroundColor: "rgba(255, 255, 255, 0.06)",
    borderWidth: 1,
    borderColor: "rgba(255, 255, 255, 0.10)"
  },
  stageModeText: {
    fontSize: 11,
    fontWeight: "700",
    color: colors.textSecondary
  },
  stageRightMeta: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6
  },
  stageWaveToggle: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radius.pill,
    backgroundColor: "rgba(255, 255, 255, 0.06)",
    borderWidth: 1,
    borderColor: "rgba(148, 163, 184, 0.2)"
  },
  stageWaveToggleText: {
    fontSize: 10.5,
    fontWeight: "700",
    color: colors.textSecondary
  },
  stageRatePill: {
    fontSize: 11,
    fontWeight: "800",
    color: colors.brand700,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radius.pill,
    backgroundColor: colors.brand50,
    fontVariant: ["tabular-nums"]
  },
  visualizerWrap: {
    marginVertical: 2
  },
  sliderRow: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 2 },
  slider: { flex: 1, height: 32 },
  clock: {
    width: 38,
    fontSize: 11,
    fontWeight: "700",
    color: colors.brand700,
    fontVariant: ["tabular-nums"]
  },
  clockRight: {
    width: 38,
    fontSize: 11,
    fontWeight: "600",
    color: colors.textTertiary,
    textAlign: "right",
    fontVariant: ["tabular-nums"]
  },
  transportRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: 6
  },
  smallCtrl: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: "rgba(255, 255, 255, 0.06)",
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: "center",
    justifyContent: "center"
  },
  ctrlDisabled: { opacity: 0.35 },
  ctrlPressed: { transform: [{ scale: 0.93 }], opacity: 0.85 },
  stepBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 11,
    paddingVertical: 8,
    borderRadius: radius.pill,
    backgroundColor: "rgba(255, 255, 255, 0.06)",
    borderWidth: 1,
    borderColor: colors.border
  },
  stepText: { fontSize: 12, fontWeight: "700", color: colors.text },
  chipRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6,
    marginTop: 12
  },
  chip: {
    paddingHorizontal: 10,
    paddingVertical: 5.5,
    borderRadius: radius.pill,
    backgroundColor: "rgba(255, 255, 255, 0.05)",
    borderWidth: 1,
    borderColor: "rgba(148, 163, 184, 0.16)"
  },
  chipOn: {
    backgroundColor: colors.brand50,
    borderColor: "rgba(52, 211, 153, 0.38)"
  },
  chipText: { fontSize: 11.5, fontWeight: "700", color: colors.textTertiary },
  chipTextOn: { color: colors.brand700 },
  genBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: spacing.lg,
    paddingVertical: 10,
    backgroundColor: colors.brand50
  },
  genBannerText: { flex: 1, fontSize: 12.5, fontWeight: "600", color: colors.brand700 },
  genStopText: { fontSize: 12, fontWeight: "700", color: colors.textSecondary },
  genError: {
    paddingHorizontal: spacing.lg,
    paddingTop: 8,
    fontSize: 12,
    color: colors.danger
  },
  emptyBox: {
    margin: spacing.lg,
    padding: spacing.xl,
    borderRadius: radius.lg,
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: "center",
    gap: 10
  },
  emptyTitle: { fontSize: 16, fontWeight: "700", color: colors.text },
  emptyHint: { fontSize: 13, lineHeight: 20, color: colors.textSecondary, textAlign: "center" },
  emptyActions: { flexDirection: "row", gap: 10, marginTop: 6 },
  primaryAction: {
    paddingHorizontal: 16,
    paddingVertical: 11,
    borderRadius: radius.pill,
    backgroundColor: colors.brand500
  },
  primaryActionText: { fontSize: 13, fontWeight: "700", color: "#fff" },
  secondaryAction: {
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.bg
  },
  secondaryActionText: { fontSize: 13, fontWeight: "600", color: colors.text },
  autoGenRow: {
    marginTop: 10,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    width: "100%",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12
  },
  autoGenTextWrap: { flex: 1, gap: 2 },
  autoGenLabel: { fontSize: 13, fontWeight: "700", color: colors.text },
  autoGenHint: { fontSize: 11.5, color: colors.textTertiary },
  listContent: { padding: spacing.md, paddingBottom: 48, gap: 10 },
  listHead: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 4,
    marginBottom: 4
  },
  listHeadText: { fontSize: 11.5, color: colors.textTertiary },
  retranscribeText: { fontSize: 11.5, fontWeight: "600", color: colors.textSecondary },
  continueGenText: { fontSize: 11.5, fontWeight: "700", color: colors.brand600 },
  cueCard: {
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.surface,
    padding: spacing.md,
    gap: 8
  },
  cueCardActive: {
    borderColor: "rgba(52, 211, 153, 0.44)",
    backgroundColor: "rgba(16, 185, 129, 0.14)"
  },
  cueHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  timePill: {
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceMuted
  },
  timePillActive: { backgroundColor: colors.brand500 },
  timePillText: { fontSize: 11, fontWeight: "700", color: colors.textSecondary },
  timePillTextActive: { color: "#fff" },
  cueActions: { flexDirection: "row", gap: 6 },
  cueSmallBtn: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceMuted
  },
  cueSmallBtnActive: { backgroundColor: colors.brand500 },
  cueSmallBtnText: { fontSize: 10.5, fontWeight: "600", color: colors.textSecondary },
  cueSmallBtnTextActive: { color: "#fff" },
  blindMask: {
    borderRadius: radius.sm,
    backgroundColor: "rgba(129, 140, 248, 0.10)",
    borderWidth: 1,
    borderColor: "rgba(129, 140, 248, 0.26)",
    paddingHorizontal: 12,
    paddingVertical: 12
  },
  blindMaskText: { fontSize: 13, color: "#C7D2FE" },
  wordsWrap: { flexDirection: "row", flexWrap: "wrap", alignItems: "baseline" },
  wordText: { fontSize: 16, lineHeight: 25, fontWeight: "500", color: colors.text },
  wordTextActive: { color: colors.brand700, fontWeight: "600" },
  wordSpace: { fontSize: 16, lineHeight: 25 },
  zhText: { fontSize: 13.5, lineHeight: 20, color: colors.textSecondary },
  modalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.45)",
    justifyContent: "flex-end"
  },
  modalSheet: {
    backgroundColor: colors.bg,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: spacing.xl,
    gap: 12
  },
  modalTitle: { fontSize: 16, fontWeight: "700", color: colors.text },
  modalHint: { fontSize: 12.5, lineHeight: 18, color: colors.textSecondary },
  pickFileBtn: {
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: radius.md,
    backgroundColor: colors.brand50,
    alignItems: "center"
  },
  pickFileBtnText: { fontSize: 13, fontWeight: "700", color: colors.brand700 },
  modalInput: {
    height: 150,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 12,
    fontSize: 13.5,
    color: colors.text,
    backgroundColor: colors.bgSubtle
  },
  toggleRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  checkbox: {
    width: 18,
    height: 18,
    borderRadius: 4,
    borderWidth: 1.5,
    borderColor: colors.border,
    alignItems: "center",
    justifyContent: "center"
  },
  checkboxOn: { backgroundColor: colors.brand500, borderColor: colors.brand500 },
  checkMark: { color: "#fff", fontSize: 12, fontWeight: "700" },
  toggleLabel: { fontSize: 12.5, color: colors.textSecondary },
  modalBtns: { flexDirection: "row", justifyContent: "flex-end", gap: 10, marginTop: 4 },
  modalCancel: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceMuted
  },
  modalCancelText: { fontSize: 13, fontWeight: "600", color: colors.textSecondary },
  modalSave: {
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: radius.pill,
    backgroundColor: colors.brand500
  },
  modalSaveText: { fontSize: 13, fontWeight: "700", color: "#fff" }
});
