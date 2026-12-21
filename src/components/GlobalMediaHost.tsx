// Timestamp: 2026-12-21 13:28
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  type GestureResponderEvent,
  Image,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions
} from "react-native";
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withTiming
} from "react-native-reanimated";
import Slider from "@react-native-community/slider";
import { usePathname, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import YoutubePlayer from "react-native-youtube-iframe";

import { getProxiedCoverUrl } from "@/api/podcasts";
import { formatClock } from "@/api/watch";
import { AppIcon } from "@/components/AppIcon";
import { MiniWaveDots, PulsePlayButton } from "@/components/LuminousEffects";
import { useBackgroundMedia } from "@/context/BackgroundMediaContext";
import { colors, radius } from "@/theme";

const TAB_ROUTES = new Set(["/", "/index", "/watch", "/lectura", "/review", "/me"]);

function formatPodcastClock(sec: number) {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

/**
 * 根级持久媒体宿主（播客 Mini-Bar + 视频持久 WebView / 悬浮 PiP 小窗）。
 * 挂载在 Root `<Stack>` 之外，保证用户切换页面或熄屏/切后台时播放不中断。
 */
export function GlobalMediaHost() {
  const pathname = usePathname() || "/";
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width, height: winHeight } = useWindowDimensions();

  const {
    activePodcast,
    podcastStatus,
    openPodcast,
    togglePodcastPlay,
    jumpPodcastBy,
    closePodcast,

    activeVideo,
    videoPlaying,
    videoRate,
    videoFullscreen,
    videoCurrentTime,
    videoDuration,
    videoError,
    videoReloadNonce,
    videoStartAtSec,
    videoRecovering,
    videoRecoveryMessage,
    videoActiveUaMode,
    videoPlayerRef,
    seekingVideoRef,
    watchOverlay,
    toggleVideoPlay,
    setVideoCurrentTime,
    seekVideoTo,
    reloadVideo,
    handleVideoStateChange,
    handleVideoReady,
    handleVideoFailure,
    closeVideo
  } = useBackgroundMedia();

  // 视频画面单击暂停/播放 + 双击左右 -5s/+5s 快退快进（带发光波纹反馈）
  const lastTapRef = useRef<{ time: number; side: "left" | "right" | "center" }>({
    time: 0,
    side: "center"
  });
  const singleTapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seekClearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seekAccumRef = useRef<{ side: "left" | "right"; delta: number; time: number }>({
    side: "right",
    delta: 0,
    time: 0
  });
  const [seekBadge, setSeekBadge] = useState<{ side: "left" | "right"; label: string } | null>(
    null
  );
  const seekRippleOpacity = useSharedValue(0);
  const seekRippleScale = useSharedValue(0.82);

  useEffect(() => {
    return () => {
      if (singleTapTimerRef.current) clearTimeout(singleTapTimerRef.current);
      if (seekClearTimerRef.current) clearTimeout(seekClearTimerRef.current);
    };
  }, []);

  const seekBadgeAnimStyle = useAnimatedStyle(() => ({
    opacity: seekRippleOpacity.value,
    transform: [{ scale: seekRippleScale.value }]
  }));

  const isWatchRoute = pathname.startsWith("/watch/");
  const isPodcastRoute = pathname.startsWith("/listening/podcast");
  const isTabRoute = TAB_ROUTES.has(pathname);

  const showPodcastBar = Boolean(activePodcast) && !isPodcastRoute;
  const showVideoStage = Boolean(activeVideo) && isWatchRoute;
  const showVideoPip = Boolean(activeVideo) && !isWatchRoute;

  const baseBottom = (isTabRoute ? 68 : 12) + Math.max(insets.bottom, 6);
  const pipBottom = showPodcastBar ? baseBottom + 76 : baseBottom;

  const videoHeight = Math.round((width * 9) / 16);
  const fsFit = useMemo(() => {
    if (width / Math.max(winHeight, 1) > 16 / 9) {
      const h = winHeight;
      return { w: Math.round((h * 16) / 9), h };
    }
    return { w: width, h: Math.round((width * 9) / 16) };
  }, [width, winHeight]);

  const pipW = 164;
  const pipVideoH = 92;

  const podCurrent = podcastStatus.currentTime || 0;
  const podDuration =
    podcastStatus.duration > 0 ? podcastStatus.duration : activePodcast?.durationSec ?? 0;
  const podProgress = podDuration > 0 ? Math.min(1, Math.max(0, podCurrent / podDuration)) : 0;
  const podCoverProxied = activePodcast?.coverUrl
    ? getProxiedCoverUrl(activePodcast.coverUrl) ?? activePodcast.coverUrl
    : null;

  const returnToVideoScreen = () => {
    if (!activeVideo) return;
    router.push({
      pathname: "/watch/[videoId]",
      params: {
        videoId: activeVideo.videoId,
        title: activeVideo.title,
        channelTitle: activeVideo.channelTitle ?? "",
        thumbnail: activeVideo.thumbnail ?? ""
      }
    } as never);
  };

  const openPodcastScreen = () => {
    if (!activePodcast) return;
    openPodcast(activePodcast);
    router.push({
      pathname: "/listening/podcast",
      params: {
        id: activePodcast.id ?? "",
        title: activePodcast.title,
        showTitle: activePodcast.showTitle,
        level: activePodcast.level ?? "A2-B1",
        audioUrl: activePodcast.rawAudioUrl,
        description: activePodcast.description ?? "",
        durationSec: activePodcast.durationSec ? String(activePodcast.durationSec) : "",
        coverUrl: activePodcast.coverUrl ?? "",
        link: activePodcast.link ?? ""
      }
    } as never);
  };

  const fsSliderMax = videoDuration > 0 ? videoDuration : 1;

  const triggerStageSeek = (side: "left" | "right") => {
    const now = Date.now();
    const step = side === "left" ? -5 : 5;
    const isStreak =
      seekAccumRef.current.side === side && now - seekAccumRef.current.time < 650;
    const totalDelta = isStreak ? seekAccumRef.current.delta + step : step;
    seekAccumRef.current = { side, delta: totalDelta, time: now };

    const rawNext = videoCurrentTime + step;
    const clamped =
      videoDuration > 0
        ? Math.max(0, Math.min(videoDuration - 0.5, rawNext))
        : Math.max(0, rawNext);

    if (watchOverlay) {
      watchOverlay.onSeek(clamped);
    } else {
      seekVideoTo(clamped);
    }

    setSeekBadge({
      side,
      label: totalDelta > 0 ? `+${totalDelta}s` : `${totalDelta}s`
    });
    seekRippleOpacity.value = withSequence(
      withTiming(1, { duration: 110, easing: Easing.out(Easing.cubic) }),
      withTiming(0, { duration: 520, easing: Easing.in(Easing.quad) })
    );
    seekRippleScale.value = withSequence(
      withTiming(1.06, { duration: 140, easing: Easing.out(Easing.back(1.4)) }),
      withTiming(0.94, { duration: 480, easing: Easing.out(Easing.quad) })
    );
    if (seekClearTimerRef.current) clearTimeout(seekClearTimerRef.current);
    seekClearTimerRef.current = setTimeout(() => {
      setSeekBadge(null);
    }, 660);
  };

  const handleStageTap = (e: GestureResponderEvent) => {
    const stageW = videoFullscreen ? fsFit.w : width;
    const tapX = e.nativeEvent.locationX;
    const side: "left" | "right" | "center" =
      tapX < stageW * 0.36 ? "left" : tapX > stageW * 0.64 ? "right" : "center";
    const now = Date.now();

    if (
      (side === "left" || side === "right") &&
      lastTapRef.current.side === side &&
      now - lastTapRef.current.time < 290
    ) {
      if (singleTapTimerRef.current) {
        clearTimeout(singleTapTimerRef.current);
        singleTapTimerRef.current = null;
      }
      lastTapRef.current = { time: now, side };
      triggerStageSeek(side);
      return;
    }

    lastTapRef.current = { time: now, side };
    if (singleTapTimerRef.current) {
      clearTimeout(singleTapTimerRef.current);
      singleTapTimerRef.current = null;
    }

    const doToggle = () => {
      if (watchOverlay) {
        watchOverlay.onTogglePlay();
      } else {
        toggleVideoPlay();
      }
    };

    if (side === "center") {
      doToggle();
    } else {
      singleTapTimerRef.current = setTimeout(() => {
        singleTapTimerRef.current = null;
        doToggle();
      }, 220);
    }
  };

  return (
    <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
      {/* ==================== 1. 持久视频播放器（全尺寸舞台 / 悬浮 PiP） ==================== */}
      {activeVideo ? (
        <View
          style={
            showVideoStage
              ? [
                  styles.videoStage,
                  { width, height: videoFullscreen ? winHeight : videoHeight },
                  videoFullscreen ? styles.videoStageFullscreen : null
                ]
              : [styles.videoPipCard, { width: pipW, bottom: pipBottom }]
          }
        >
          <View
            style={
              showVideoStage
                ? {
                    width: videoFullscreen ? fsFit.w : width,
                    height: videoFullscreen ? fsFit.h : videoHeight,
                    backgroundColor: "#000"
                  }
                : { width: pipW, height: pipVideoH, backgroundColor: "#000" }
            }
          >
            <YoutubePlayer
              key={`${activeVideo.videoId}-${videoReloadNonce}-${videoActiveUaMode}`}
              baseUrlOverride="https://www.pcmuz.cn"
              forceAndroidAutoplay={videoActiveUaMode === "chrome77"}
              height={showVideoStage ? (videoFullscreen ? fsFit.h : videoHeight) : pipVideoH}
              initialPlayerParams={{
                controls: false,
                modestbranding: true,
                rel: false,
                preventFullScreen: false,
                ...(videoStartAtSec > 0 ? { start: videoStartAtSec } : {})
              }}
              onChangeState={(state: string) => {
                handleVideoStateChange(state);
              }}
              onError={(err: string) => {
                handleVideoFailure(err || "unknown_player_error", "player_error");
              }}
              onReady={() => {
                handleVideoReady();
              }}
              play={videoPlaying}
              playbackRate={videoRate}
              ref={videoPlayerRef}
              useLocalHTML
              videoId={activeVideo.videoId}
              webViewProps={{
                onRenderProcessGone: (syntheticEvent: { nativeEvent?: { didCrash?: boolean } }) => {
                  const didCrash = syntheticEvent?.nativeEvent?.didCrash;
                  handleVideoFailure(
                    "render_process_gone",
                    "render_process_gone",
                    didCrash ? "WebView 渲染进程崩溃" : "WebView 渲染进程被系统回收"
                  );
                },
                onError: (syntheticEvent: {
                  nativeEvent?: { description?: string; code?: number };
                }) => {
                  const desc = syntheticEvent?.nativeEvent?.description || "WebView error";
                  const code = syntheticEvent?.nativeEvent?.code;
                  handleVideoFailure(
                    "webview_error",
                    "webview_error",
                    `${code !== undefined ? `[${code}] ` : ""}${desc}`
                  );
                },
                onHttpError: (syntheticEvent: {
                  nativeEvent?: { statusCode?: number; url?: string };
                }) => {
                  const status = syntheticEvent?.nativeEvent?.statusCode;
                  if (typeof status === "number" && status >= 400) {
                    handleVideoFailure(
                      `http_${status}`,
                      "webview_http_error",
                      `HTTP ${status} ${syntheticEvent?.nativeEvent?.url || ""}`
                    );
                  }
                }
              }}
              width={showVideoStage ? (videoFullscreen ? fsFit.w : width) : pipW}
            />

            {showVideoStage ? (
              <Pressable onPress={handleStageTap} style={StyleSheet.absoluteFill}>
                {seekBadge ? (
                  <Animated.View
                    pointerEvents="none"
                    style={[
                      styles.seekRippleZone,
                      seekBadge.side === "left" ? styles.seekRippleLeft : styles.seekRippleRight,
                      seekBadgeAnimStyle
                    ]}
                  >
                    <View style={styles.seekRipplePill}>
                      <AppIcon
                        color="#6EE7B7"
                        name={seekBadge.side === "left" ? "rewind5" : "forward5"}
                        size={18}
                      />
                      <Text style={styles.seekRippleText}>{seekBadge.label}</Text>
                    </View>
                  </Animated.View>
                ) : null}
              </Pressable>
            ) : (
              <Pressable onPress={returnToVideoScreen} style={StyleSheet.absoluteFill}>
                <View style={styles.pipExpandPill}>
                  <Text style={styles.pipExpandText}>展开</Text>
                </View>
              </Pressable>
            )}

            {/* 自动断点恢复遮罩：避免报错重挂载时黑屏无反馈 */}
            {videoRecovering && showVideoStage ? (
              <View pointerEvents="none" style={styles.recoveringOverlay}>
                <ActivityIndicator color="#FFFFFF" size="small" />
                <Text numberOfLines={2} style={styles.recoveringOverlayText}>
                  {videoRecoveryMessage || "正在自动断点恢复…"}
                </Text>
              </View>
            ) : null}
          </View>

          {/* 详情页顶部/全屏控制浮层 */}
          {showVideoStage && watchOverlay ? (
            videoFullscreen ? (
              <>
                {watchOverlay.captionEs ? (
                  <View pointerEvents="none" style={styles.fsCaptionBox}>
                    <Text style={styles.fsCaptionEs}>{watchOverlay.captionEs}</Text>
                    {watchOverlay.captionZh ? (
                      <Text style={styles.fsCaptionZh}>{watchOverlay.captionZh}</Text>
                    ) : null}
                  </View>
                ) : null}

                <Pressable
                  onPress={watchOverlay.onExitFullscreen}
                  style={[styles.fsExitButton, { top: insets.top + 8, right: 16 }]}
                >
                  <AppIcon color="#F8FAFC" name="fullscreenExit" size={15} />
                  <Text style={styles.fsExitText}>退出全屏</Text>
                </Pressable>

                {videoError ? (
                  <View style={[styles.fsErrorRow, { top: insets.top + 10, left: 16 }]}>
                    <Text style={styles.fsErrorText}>播放器错误:{videoError}</Text>
                    <Pressable
                      onPress={() => reloadVideo({ autoPlay: true, reason: "fullscreen_reload" })}
                      style={styles.fsReloadBtn}
                    >
                      <Text style={styles.fsReloadText}>断点重载</Text>
                    </Pressable>
                  </View>
                ) : null}

                <View style={[styles.fsBottomBar, { paddingBottom: Math.max(insets.bottom, 10) }]}>
                  <Text style={styles.fsTimeText}>{formatClock(videoCurrentTime)}</Text>
                  <Slider
                    maximumTrackTintColor="rgba(148,163,184,0.3)"
                    maximumValue={fsSliderMax}
                    minimumTrackTintColor="#34D399"
                    minimumValue={0}
                    onSlidingComplete={(value) => {
                      seekingVideoRef.current = false;
                      watchOverlay.onSeek(value);
                    }}
                    onSlidingStart={() => {
                      seekingVideoRef.current = true;
                    }}
                    onValueChange={(value) => {
                      setVideoCurrentTime(value);
                    }}
                    step={0}
                    style={styles.fsSlider}
                    thumbTintColor="#6EE7B7"
                    value={fsSliderMax > 0 ? Math.min(videoCurrentTime, fsSliderMax) : 0}
                  />
                  <Text style={styles.fsTimeText}>{formatClock(videoDuration)}</Text>
                  <PulsePlayButton
                    loading={videoRecovering}
                    onPress={watchOverlay.onTogglePlay}
                    playing={videoPlaying}
                    size={38}
                  />
                </View>
              </>
            ) : (
              <>
                <Pressable
                  onPress={watchOverlay.onBack}
                  style={[styles.backButton, { top: insets.top + 8 }]}
                >
                  <AppIcon color="#F8FAFC" name="back" size={20} />
                </Pressable>

                <Pressable
                  onPress={watchOverlay.onEnterFullscreen}
                  style={[styles.fsEnterButton, { top: insets.top + 8, right: 12 }]}
                >
                  <AppIcon color="#F8FAFC" name="fullscreen" size={18} />
                </Pressable>

                <Pressable
                  disabled={watchOverlay.downloadRunning}
                  onPress={watchOverlay.onDownloadSubtitles}
                  style={[styles.fsEnterButton, { top: insets.top + 52, right: 12 }]}
                >
                  {watchOverlay.downloadRunning ? (
                    <ActivityIndicator color="#6EE7B7" size="small" />
                  ) : (
                    <AppIcon color="#F8FAFC" name="download" size={17} />
                  )}
                </Pressable>
              </>
            )
          ) : null}

          {/* 悬浮 PiP 底部控制条 */}
          {showVideoPip ? (
            <View style={styles.pipFooter}>
              <MiniWaveDots color="#34D399" height={10} playing={videoPlaying} />
              <Pressable onPress={returnToVideoScreen} style={styles.pipTitleWrap}>
                <Text numberOfLines={1} style={styles.pipTitle}>
                  {activeVideo.title}
                </Text>
              </Pressable>
              <Pressable
                hitSlop={6}
                onPress={() => {
                  toggleVideoPlay();
                }}
                style={styles.pipIconBtn}
              >
                <AppIcon
                  color="#F8FAFC"
                  name={videoRecovering ? "refresh" : videoPlaying ? "pause" : "play"}
                  size={13}
                />
              </Pressable>
              <Pressable hitSlop={6} onPress={closeVideo} style={styles.pipIconBtn}>
                <AppIcon color="#CBD5E1" name="close" size={12} />
              </Pressable>
            </View>
          ) : null}
        </View>
      ) : null}

      {/* ==================== 2. 播客悬浮后台 Mini-Bar ==================== */}
      {showPodcastBar && activePodcast ? (
        <View style={[styles.podcastBarWrap, { bottom: baseBottom }]}>
          <Pressable onPress={openPodcastScreen} style={styles.podcastBarMain}>
            {podCoverProxied ? (
              <Image source={{ uri: podCoverProxied }} style={styles.podCover} />
            ) : (
              <View style={styles.podCoverFallback}>
                <AppIcon color="#6EE7B7" name="headphones" size={20} />
              </View>
            )}
            <View style={styles.podTextCol}>
              <Text numberOfLines={1} style={styles.podTitle}>
                {activePodcast.title}
              </Text>
              <View style={styles.podMetaRow}>
                {podcastStatus.playing ? (
                  <MiniWaveDots color="#34D399" height={9} playing />
                ) : null}
                <Text numberOfLines={1} style={styles.podMeta}>
                  {podcastStatus.playing ? "后台播 · " : "已暂停 · "}
                  {activePodcast.showTitle} · {formatPodcastClock(podCurrent)}
                  {podDuration > 0 ? ` / ${formatPodcastClock(podDuration)}` : ""}
                </Text>
              </View>
            </View>
          </Pressable>

          <View style={styles.podActions}>
            <Pressable hitSlop={6} onPress={() => jumpPodcastBy(-15)} style={styles.podSeekBtn}>
              <Text style={styles.podSeekText}>-15s</Text>
            </Pressable>
            <Pressable hitSlop={4} onPress={togglePodcastPlay} style={styles.podPlayBtn}>
              <AppIcon
                color="#FFFFFF"
                name={podcastStatus.playing ? "pause" : "play"}
                size={16}
              />
            </Pressable>
            <Pressable hitSlop={6} onPress={closePodcast} style={styles.podCloseBtn}>
              <AppIcon color="#94A3B8" name="close" size={14} />
            </Pressable>
          </View>

          <View style={styles.podProgressTrack}>
            <View style={[styles.podProgressFill, { width: `${Math.round(podProgress * 100)}%` }]} />
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  videoStage: {
    position: "absolute",
    top: 0,
    left: 0,
    backgroundColor: "#000",
    zIndex: 30,
    alignItems: "center",
    justifyContent: "center"
  },
  videoStageFullscreen: {
    right: 0,
    bottom: 0,
    zIndex: 50
  },
  videoPipCard: {
    position: "absolute",
    right: 12,
    borderRadius: 16,
    overflow: "hidden",
    backgroundColor: "#0E172A",
    borderWidth: 1,
    borderColor: "rgba(52, 211, 153, 0.32)",
    shadowColor: "#10B981",
    shadowOpacity: 0.28,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 6 },
    elevation: 10,
    zIndex: 45
  },
  seekRippleZone: {
    position: "absolute",
    top: 0,
    bottom: 0,
    width: "44%",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(16, 185, 129, 0.16)"
  },
  seekRippleLeft: {
    left: 0,
    borderTopRightRadius: 80,
    borderBottomRightRadius: 80
  },
  seekRippleRight: {
    right: 0,
    borderTopLeftRadius: 80,
    borderBottomLeftRadius: 80
  },
  seekRipplePill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: radius.pill,
    backgroundColor: "rgba(8, 13, 26, 0.78)",
    borderWidth: 1,
    borderColor: "rgba(52, 211, 153, 0.45)"
  },
  seekRippleText: {
    fontSize: 13.5,
    fontWeight: "800",
    color: "#6EE7B7",
    fontVariant: ["tabular-nums"]
  },
  pipExpandPill: {
    position: "absolute",
    top: 6,
    left: 6,
    backgroundColor: "rgba(8, 13, 26, 0.78)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.16)",
    paddingHorizontal: 8,
    paddingVertical: 2.5,
    borderRadius: radius.pill
  },
  pipExpandText: {
    fontSize: 10,
    fontWeight: "700",
    color: "#F8FAFC"
  },
  pipFooter: {
    height: 32,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 8,
    gap: 6,
    backgroundColor: "#0E172A"
  },
  pipTitleWrap: {
    flex: 1
  },
  pipTitle: {
    fontSize: 11,
    fontWeight: "600",
    color: "#E2E8F0"
  },
  pipIconBtn: {
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(255,255,255,0.10)"
  },

  backButton: {
    position: "absolute",
    left: 12,
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: "rgba(8, 13, 26, 0.62)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.18)",
    alignItems: "center",
    justifyContent: "center",
    zIndex: 35
  },
  fsEnterButton: {
    position: "absolute",
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: "rgba(8, 13, 26, 0.62)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.18)",
    alignItems: "center",
    justifyContent: "center",
    zIndex: 35
  },
  fsExitButton: {
    position: "absolute",
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: radius.pill,
    backgroundColor: "rgba(8, 13, 26, 0.72)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.18)",
    zIndex: 55
  },
  fsExitText: {
    fontSize: 12.5,
    fontWeight: "700",
    color: "#F8FAFC"
  },
  fsErrorRow: {
    position: "absolute",
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    zIndex: 55
  },
  fsErrorText: {
    fontSize: 12,
    color: "#FCA5A5",
    backgroundColor: "rgba(8, 13, 26, 0.76)",
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 8
  },
  fsReloadBtn: {
    backgroundColor: colors.brand500,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radius.pill
  },
  fsReloadText: {
    fontSize: 11.5,
    fontWeight: "700",
    color: "#FFFFFF"
  },
  recoveringOverlay: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: "rgba(8, 13, 26, 0.72)",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 20,
    gap: 8
  },
  recoveringOverlayText: {
    fontSize: 12.5,
    fontWeight: "600",
    color: "#F8FAFC",
    textAlign: "center"
  },
  fsCaptionBox: {
    position: "absolute",
    left: 24,
    right: 24,
    bottom: 66,
    alignItems: "center",
    gap: 3,
    paddingHorizontal: 16,
    paddingVertical: 9,
    borderRadius: 12,
    backgroundColor: "rgba(8, 13, 26, 0.78)",
    borderWidth: 1,
    borderColor: "rgba(52, 211, 153, 0.24)",
    zIndex: 52
  },
  fsCaptionEs: {
    fontSize: 16,
    fontWeight: "700",
    color: "#FFFFFF",
    textAlign: "center"
  },
  fsCaptionZh: {
    fontSize: 13.5,
    color: "#CBD5E1",
    textAlign: "center"
  },
  fsBottomBar: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 16,
    paddingTop: 10,
    backgroundColor: "rgba(8, 13, 26, 0.80)",
    borderTopWidth: 1,
    borderTopColor: "rgba(255,255,255,0.10)",
    zIndex: 55
  },
  fsTimeText: {
    fontSize: 11.5,
    fontWeight: "700",
    color: "#E2E8F0",
    fontVariant: ["tabular-nums"]
  },
  fsSlider: {
    flex: 1,
    height: 30
  },

  podcastBarWrap: {
    position: "absolute",
    left: 12,
    right: 12,
    height: 66,
    borderRadius: 18,
    backgroundColor: "#0E172A",
    borderWidth: 1,
    borderColor: "rgba(52, 211, 153, 0.28)",
    paddingHorizontal: 10,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    overflow: "hidden",
    shadowColor: "#10B981",
    shadowOpacity: 0.22,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 6 },
    elevation: 9,
    zIndex: 40
  },
  podcastBarMain: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingRight: 8
  },
  podCover: {
    width: 44,
    height: 44,
    borderRadius: 12,
    backgroundColor: "#16213A",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.10)"
  },
  podCoverFallback: {
    width: 44,
    height: 44,
    borderRadius: 12,
    backgroundColor: "rgba(16, 185, 129, 0.14)",
    borderWidth: 1,
    borderColor: "rgba(52, 211, 153, 0.28)",
    alignItems: "center",
    justifyContent: "center"
  },
  podTextCol: {
    flex: 1,
    gap: 3
  },
  podTitle: {
    fontSize: 13.5,
    fontWeight: "700",
    color: "#F8FAFC"
  },
  podMetaRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5
  },
  podMeta: {
    flex: 1,
    fontSize: 11,
    fontWeight: "500",
    color: "#94A3B8"
  },
  podActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8
  },
  podSeekBtn: {
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: radius.pill,
    backgroundColor: "rgba(255,255,255,0.08)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.10)"
  },
  podSeekText: {
    fontSize: 11,
    fontWeight: "700",
    color: "#CBD5E1"
  },
  podPlayBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: colors.brand500,
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#10B981",
    shadowOpacity: 0.45,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 4
  },
  podCloseBtn: {
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center"
  },
  podProgressTrack: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    height: 3,
    backgroundColor: "rgba(148, 163, 184, 0.16)"
  },
  podProgressFill: {
    height: 3,
    backgroundColor: "#34D399"
  }
});
