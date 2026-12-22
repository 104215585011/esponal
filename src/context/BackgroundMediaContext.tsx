// Timestamp: 2026-12-15 13:50
import {
  createContext,
  type MutableRefObject,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";
import { AppState, type AppStateStatus } from "react-native";
import {
  requestNotificationPermissionsAsync,
  setAudioModeAsync,
  useAudioPlayer,
  useAudioPlayerStatus,
  type AudioStatus
} from "expo-audio";
import type { YoutubeIframeRef } from "react-native-youtube-iframe";

// Timestamp: 2026-12-22 09:11
import { useAuth } from "@/auth/AuthProvider";
import { buildAuthedAudioSource } from "@/api/client";
import { getProxiedCoverUrl } from "@/api/podcasts";
import { pushServerProgress } from "@/api/watchProgress";
import {
  getPreferences,
  loadPreferences,
  subscribePreferences,
  updatePreferences,
  type LearningLanguage,
  type VideoUaMode
} from "@/lib/preferences";
import {
  describeVideoError,
  loadVideoDiagnostics,
  logVideoDiagnostic,
  type VideoDiagnosticEventType
} from "@/lib/videoDiagnostics";
import { saveWatchProgress } from "@/lib/watchProgress";

export interface ActivePodcastTrack {
  id?: string;
  title: string;
  showTitle: string;
  level?: string;
  rawAudioUrl: string;
  playbackUrl: string;
  description?: string;
  durationSec?: number;
  coverUrl?: string;
  link?: string;
}

export interface ActiveVideoTrack {
  videoId: string;
  title: string;
  channelTitle?: string;
  thumbnail?: string;
  language?: LearningLanguage;
  /** 从复习原句预览跳转时为 true，不覆盖正常观看断点 */
  skipProgressPersist?: boolean;
}

export interface WatchOverlayCallbacks {
  onBack: () => void;
  onTogglePlay: () => void;
  onEnterFullscreen: () => void;
  onExitFullscreen: () => void;
  onDownloadSubtitles: () => void;
  onSeek: (sec: number) => void;
  onReloadVideo?: () => void;
  onOpenDiagnostics?: () => void;
  downloadRunning: boolean;
  captionEs?: string | null;
  captionZh?: string | null;
}

export interface ReloadVideoOptions {
  fromSec?: number;
  autoPlay?: boolean;
  reason?: string;
  uaModeOverride?: VideoUaMode;
}

interface PendingReloadResume {
  sec: number;
  autoPlay: boolean;
  attempt: number;
  fromError: string | null;
  uaMode: VideoUaMode;
}

interface BackgroundMediaContextValue {
  // ---- Podcast (expo-audio, true OS background + lockscreen) ----
  activePodcast: ActivePodcastTrack | null;
  podcastStatus: AudioStatus;
  podcastRate: number;
  podcastLoopAnchor: number | null;
  podcastAudioError: string | null;
  openPodcast: (track: ActivePodcastTrack) => void;
  togglePodcastPlay: () => void;
  pausePodcast: () => void;
  seekPodcastTo: (sec: number, autoPlay?: boolean) => void;
  jumpPodcastBy: (delta: number) => void;
  setPodcastRate: (rate: number) => void;
  togglePodcastLoop: () => void;
  clearPodcastLoop: () => void;
  retryPodcastAudio: () => void;
  closePodcast: () => void;

  // ---- Video (persistent WebView host + PiP mini-player) ----
  activeVideo: ActiveVideoTrack | null;
  videoPlaying: boolean;
  videoRate: number;
  videoBgEnabled: boolean;
  videoFullscreen: boolean;
  videoCurrentTime: number;
  videoDuration: number;
  videoError: string | null;
  videoPlayerState: string;
  videoBufferedFraction: number | null;
  videoReloadNonce: number;
  videoStartAtSec: number;
  videoRecovering: boolean;
  videoRecoveryMessage: string | null;
  videoUaMode: VideoUaMode;
  videoActiveUaMode: VideoUaMode;
  videoLastUserAgent: string | null;
  videoPlayerRef: MutableRefObject<YoutubeIframeRef | null>;
  seekingVideoRef: MutableRefObject<boolean>;
  watchOverlay: WatchOverlayCallbacks | null;
  openVideo: (track: ActiveVideoTrack) => void;
  setVideoPlaying: (next: boolean | ((prev: boolean) => boolean)) => void;
  toggleVideoPlay: () => void;
  setVideoRate: (rate: number) => void;
  setVideoBgEnabled: (enabled: boolean | ((prev: boolean) => boolean)) => void;
  setVideoFullscreen: (fs: boolean) => void;
  setVideoCurrentTime: (t: number) => void;
  setVideoDuration: (d: number) => void;
  setVideoError: (err: string | null) => void;
  seekVideoTo: (sec: number) => void;
  probeVideoDuration: () => Promise<number | null>;
  reloadVideo: (options?: ReloadVideoOptions) => void;
  switchVideoUaMode: (mode: VideoUaMode) => void;
  handleVideoStateChange: (state: string) => void;
  handleVideoReady: () => void;
  handleVideoFailure: (
    code: string,
    eventType?: VideoDiagnosticEventType,
    detail?: string
  ) => void;
  setWatchOverlay: (cb: WatchOverlayCallbacks | null) => void;
  onWatchUnmount: () => void;
  closeVideo: () => void;
}

const MAX_AUTO_RECOVERY_ATTEMPTS = 2;
const BUFFERING_STALL_TIMEOUT_MS = 18_000;
const HEALTHY_PLAY_RESET_MS = 25_000;

function formatBriefClock(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

const BackgroundMediaContext = createContext<BackgroundMediaContextValue | null>(null);

export function BackgroundMediaProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const currentUserIdRef = useRef<string | null>(user?.id ?? null);
  currentUserIdRef.current = user?.id ?? null;
  // ==================== PODCAST ====================
  const [activePodcast, setActivePodcast] = useState<ActivePodcastTrack | null>(null);
  const [podcastRate, setPodcastRate] = useState(1.0);
  const [podcastLoopAnchor, setPodcastLoopAnchor] = useState<number | null>(null);
  const [podcastAudioError, setPodcastAudioError] = useState<string | null>(null);
  const notifAskedRef = useRef(false);

  const podcastPlayer = useAudioPlayer(null, { updateInterval: 250 });
  const podcastStatus = useAudioPlayerStatus(podcastPlayer);

  // ==================== VIDEO ====================
  const [activeVideo, setActiveVideo] = useState<ActiveVideoTrack | null>(null);
  const [videoPlaying, setVideoPlayingState] = useState(false);
  const [videoRate, setVideoRate] = useState(() => getPreferences().videoRate ?? 1);
  const [videoUaMode, setVideoUaModeState] = useState<VideoUaMode>(
    () => getPreferences().videoUaMode ?? "system"
  );
  const [videoActiveUaMode, setVideoActiveUaMode] = useState<VideoUaMode>(
    () => getPreferences().videoUaMode ?? "system"
  );

  useEffect(() => {
    void loadVideoDiagnostics();
    void loadPreferences().then((prefs) => {
      if (typeof prefs.videoRate === "number" && prefs.videoRate > 0) {
        setVideoRate(prefs.videoRate);
      }
      setVideoUaModeState(prefs.videoUaMode);
      setVideoActiveUaMode((prev) => (activeVideoRef.current ? prev : prefs.videoUaMode));
    });
    const unsub = subscribePreferences((prefs) => {
      setVideoUaModeState(prefs.videoUaMode);
    });
    return () => {
      unsub();
    };
  }, []);

  const [videoBgEnabled, setVideoBgEnabled] = useState(true);
  const [videoFullscreen, setVideoFullscreen] = useState(false);
  const [videoCurrentTime, setVideoCurrentTime] = useState(0);
  const [videoDuration, setVideoDuration] = useState(0);
  const [videoError, setVideoError] = useState<string | null>(null);
  const [videoPlayerState, setVideoPlayerState] = useState<string>("unstarted");
  const [videoBufferedFraction, setVideoBufferedFraction] = useState<number | null>(null);
  const [videoReloadNonce, setVideoReloadNonce] = useState(0);
  const [videoStartAtSec, setVideoStartAtSec] = useState(0);
  const [videoRecovering, setVideoRecovering] = useState(false);
  const [videoRecoveryMessage, setVideoRecoveryMessage] = useState<string | null>(null);
  const [videoLastUserAgent, setVideoLastUserAgent] = useState<string | null>(null);
  const [watchOverlay, setWatchOverlay] = useState<WatchOverlayCallbacks | null>(null);

  const videoPlayerRef = useRef<YoutubeIframeRef | null>(null);
  const seekingVideoRef = useRef(false);
  const videoPlayingRef = useRef(false);
  const videoRateRef = useRef(1);
  const videoBgEnabledRef = useRef(true);
  const videoFullscreenRef = useRef(false);
  const activeVideoRef = useRef<ActiveVideoTrack | null>(null);
  const videoCurrentTimeRef = useRef(0);
  const videoDurationRef = useRef(0);
  const videoErrorRef = useRef<string | null>(null);
  const videoPlayerStateRef = useRef<string>("unstarted");
  const videoBufferedFractionRef = useRef<number | null>(null);
  const videoRecoveringRef = useRef(false);
  const videoUaModeRef = useRef<VideoUaMode>("system");
  const videoActiveUaModeRef = useRef<VideoUaMode>("system");
  const videoLastUserAgentRef = useRef<string | null>(null);
  const appStateRef = useRef<string>(AppState.currentState || "active");

  const lastSavedVideoRef = useRef(0);
  const lastPushedVideoRef = useRef(0);
  const lastDiagSampleRef = useRef(0);
  const bufferingStartedAtRef = useRef<number | null>(null);
  const bufferingBaselineSecRef = useRef(0);
  const recoveryAttemptRef = useRef(0);
  const recoveryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const healthyResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastFailureAtRef = useRef(0);
  const pendingResumeRef = useRef<PendingReloadResume | null>(null);

  videoPlayingRef.current = videoPlaying;
  videoRateRef.current = videoRate;
  videoBgEnabledRef.current = videoBgEnabled;
  videoFullscreenRef.current = videoFullscreen;
  activeVideoRef.current = activeVideo;
  videoCurrentTimeRef.current = videoCurrentTime;
  videoDurationRef.current = videoDuration;
  videoErrorRef.current = videoError;
  videoPlayerStateRef.current = videoPlayerState;
  videoBufferedFractionRef.current = videoBufferedFraction;
  videoRecoveringRef.current = videoRecovering;
  videoUaModeRef.current = videoUaMode;
  videoActiveUaModeRef.current = videoActiveUaMode;
  videoLastUserAgentRef.current = videoLastUserAgent;

  const clearRecoveryTimers = useCallback(() => {
    if (recoveryTimerRef.current) {
      clearTimeout(recoveryTimerRef.current);
      recoveryTimerRef.current = null;
    }
    if (healthyResetTimerRef.current) {
      clearTimeout(healthyResetTimerRef.current);
      healthyResetTimerRef.current = null;
    }
  }, []);

  const ensureNotificationPermissionOnce = useCallback(() => {
    if (notifAskedRef.current) return;
    notifAskedRef.current = true;
    void requestNotificationPermissionsAsync().catch(() => {});
  }, []);

  const syncLockScreen = useCallback(
    (track: ActivePodcastTrack | null) => {
      if (!track) {
        try {
          podcastPlayer.clearLockScreenControls();
        } catch {
          // ignore
        }
        return;
      }

      const artworkUrl = track.coverUrl
        ? getProxiedCoverUrl(track.coverUrl) ?? track.coverUrl
        : undefined;

      try {
        podcastPlayer.setActiveForLockScreen(
          true,
          {
            title: track.title,
            artist: track.showTitle,
            albumTitle: track.level ? `Esponal · ${track.level}` : "Esponal 播客精听",
            artworkUrl
          },
          {
            showSeekBackward: true,
            showSeekForward: true,
            seekBackwardIntervalSeconds: 15,
            seekForwardIntervalSeconds: 15
          }
        );
      } catch {
        // 某些模拟器/过渡态不支持时静默降级
      }
    },
    [podcastPlayer]
  );

  const pausePodcast = useCallback(() => {
    try {
      podcastPlayer.pause();
    } catch {
      // ignore
    }
  }, [podcastPlayer]);

  const setVideoPlaying = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      setVideoPlayingState((prev) => {
        const resolved = typeof next === "function" ? next(prev) : next;
        if (resolved) {
          // 视频开始播时先暂停播客，避免 Android AudioFocus 互相打断
          try {
            if (podcastPlayer.playing) {
              podcastPlayer.pause();
            }
          } catch {
            // ignore
          }
        }
        return resolved;
      });
    },
    [podcastPlayer]
  );

  const openPodcast = useCallback(
    (track: ActivePodcastTrack) => {
      if (!track.playbackUrl) {
        setPodcastAudioError("该节目暂无可用音频地址");
        return;
      }
      setPodcastAudioError(null);
      ensureNotificationPermissionOnce();

      // 播客开播前先停掉视频，让 expo-audio doNotMix 音频焦点干净切换
      setVideoPlayingState(false);

      const isSameSource = activePodcast?.playbackUrl === track.playbackUrl;
      setActivePodcast(track);

      void setAudioModeAsync({
        allowsRecording: false,
        playsInSilentMode: true,
        shouldPlayInBackground: true,
        interruptionMode: "doNotMix"
      }).catch(() => {});

      if (!isSameSource) {
        setPodcastLoopAnchor(null);
        try {
          podcastPlayer.replace(buildAuthedAudioSource(track.playbackUrl));
          podcastPlayer.play();
        } catch (e) {
          setPodcastAudioError(e instanceof Error ? e.message : "音频加载失败");
        }
      }

      syncLockScreen(track);
    },
    [activePodcast?.playbackUrl, ensureNotificationPermissionOnce, podcastPlayer, syncLockScreen]
  );

  // 音频加载完成后再绑定一次锁屏控件，确保 Android MediaSession 及时出现
  useEffect(() => {
    if (!activePodcast || !podcastStatus.isLoaded) return;
    syncLockScreen(activePodcast);
  }, [activePodcast, podcastStatus.isLoaded, syncLockScreen]);

  // 保持播客倍速
  useEffect(() => {
    if (!podcastStatus.isLoaded) return;
    try {
      podcastPlayer.setPlaybackRate(podcastRate, "medium");
    } catch {
      // ignore
    }
  }, [podcastStatus.isLoaded, podcastRate, podcastPlayer]);

  // 播客 30 秒片段循环（切后台/锁屏后同样持续有效）
  useEffect(() => {
    if (podcastLoopAnchor === null || !podcastStatus.playing) return;
    const t = podcastStatus.currentTime || 0;
    if (t >= podcastLoopAnchor + 30) {
      void podcastPlayer.seekTo(podcastLoopAnchor);
    }
  }, [podcastLoopAnchor, podcastStatus.currentTime, podcastStatus.playing, podcastPlayer]);

  const togglePodcastPlay = useCallback(() => {
    if (!activePodcast?.playbackUrl) {
      setPodcastAudioError("该节目暂无可用音频地址");
      return;
    }
    setPodcastAudioError(null);
    ensureNotificationPermissionOnce();

    try {
      void setAudioModeAsync({
        allowsRecording: false,
        playsInSilentMode: true,
        shouldPlayInBackground: true,
        interruptionMode: "doNotMix"
      }).catch(() => {});

      if (podcastStatus.playing) {
        podcastPlayer.pause();
      } else {
        setVideoPlayingState(false);
        podcastPlayer.play();
        syncLockScreen(activePodcast);
      }
    } catch (e) {
      setPodcastAudioError(e instanceof Error ? e.message : "音频播放出错，请点重试");
    }
  }, [
    activePodcast,
    ensureNotificationPermissionOnce,
    podcastPlayer,
    podcastStatus.playing,
    syncLockScreen
  ]);

  const seekPodcastTo = useCallback(
    (sec: number, autoPlay = false) => {
      if (!activePodcast) return;
      const total = podcastStatus.duration > 0 ? podcastStatus.duration : activePodcast.durationSec ?? 3600;
      const clamped = Math.max(0, Math.min(total, sec));
      const shouldResume = autoPlay || Boolean(podcastStatus.playing || podcastPlayer.playing);
      void podcastPlayer
        .seekTo(clamped)
        .then(() => {
          if (shouldResume) {
            setVideoPlayingState(false);
            podcastPlayer.play();
            try {
              podcastPlayer.setPlaybackRate(podcastRate, "medium");
            } catch {
              // ignore
            }
          }
        })
        .catch(() => {
          if (shouldResume) {
            try {
              podcastPlayer.play();
            } catch {
              // ignore
            }
          }
        });
    },
    [activePodcast, podcastPlayer, podcastRate, podcastStatus.duration, podcastStatus.playing]
  );

  const jumpPodcastBy = useCallback(
    (delta: number) => {
      const current = podcastStatus.currentTime || 0;
      seekPodcastTo(current + delta);
    },
    [podcastStatus.currentTime, seekPodcastTo]
  );

  const togglePodcastLoop = useCallback(() => {
    const current = podcastStatus.currentTime || 0;
    setPodcastLoopAnchor((prev) => (prev === null ? Math.max(0, Math.floor(current)) : null));
  }, [podcastStatus.currentTime]);

  const clearPodcastLoop = useCallback(() => {
    setPodcastLoopAnchor(null);
  }, []);

  const retryPodcastAudio = useCallback(() => {
    if (!activePodcast?.playbackUrl) return;
    setPodcastAudioError(null);
    ensureNotificationPermissionOnce();
    setVideoPlayingState(false);
    try {
      void setAudioModeAsync({
        allowsRecording: false,
        playsInSilentMode: true,
        shouldPlayInBackground: true,
        interruptionMode: "doNotMix"
      }).catch(() => {});
      podcastPlayer.replace(buildAuthedAudioSource(activePodcast.playbackUrl));
      podcastPlayer.play();
      syncLockScreen(activePodcast);
    } catch (e) {
      setPodcastAudioError(e instanceof Error ? e.message : "重新加载音频失败");
    }
  }, [activePodcast, ensureNotificationPermissionOnce, podcastPlayer, syncLockScreen]);

  const closePodcast = useCallback(() => {
    try {
      podcastPlayer.pause();
      podcastPlayer.clearLockScreenControls();
    } catch {
      // ignore
    }
    setPodcastLoopAnchor(null);
    setPodcastAudioError(null);
    setActivePodcast(null);
  }, [podcastPlayer]);

  // ==================== VIDEO ====================
  const samplePlayerDiagnostics = useCallback(async () => {
    try {
      const diag = await videoPlayerRef.current?.getDiagnostics?.();
      if (!diag) return null;
      if (typeof diag.bufferedFraction === "number" && Number.isFinite(diag.bufferedFraction)) {
        setVideoBufferedFraction(diag.bufferedFraction);
        videoBufferedFractionRef.current = diag.bufferedFraction;
      }
      if (typeof diag.userAgent === "string" && diag.userAgent.trim()) {
        setVideoLastUserAgent(diag.userAgent.trim());
        videoLastUserAgentRef.current = diag.userAgent.trim();
      }
      return diag;
    } catch {
      return null;
    }
  }, []);

  const openVideo = useCallback(
    (track: ActiveVideoTrack) => {
      const sameVideo = activeVideoRef.current?.videoId === track.videoId;
      if (sameVideo) {
        // 同一部视频（例如从悬浮小窗回到详情页），保持当前进度与播放状态，只更新元信息
        setActiveVideo(track);
        return;
      }

      clearRecoveryTimers();
      pendingResumeRef.current = null;
      recoveryAttemptRef.current = 0;
      bufferingStartedAtRef.current = null;
      lastFailureAtRef.current = 0;

      setVideoError(null);
      setVideoRecovering(false);
      setVideoRecoveryMessage(null);
      setVideoPlayerState("unstarted");
      setVideoBufferedFraction(null);
      setVideoFullscreen(false);
      setVideoCurrentTime(0);
      setVideoStartAtSec(0);
      setVideoDuration(0);
      setVideoActiveUaMode(videoUaModeRef.current);
      lastSavedVideoRef.current = 0;
      lastPushedVideoRef.current = 0;
      setVideoPlayingState(false);
      setActiveVideo(track);
    },
    [clearRecoveryTimers]
  );

  const seekVideoTo = useCallback((sec: number) => {
    const target = Math.max(0, sec);
    bufferingStartedAtRef.current = null;
    try {
      videoPlayerRef.current?.seekTo(target, true);
    } catch {
      // ignore
    }
    setVideoCurrentTime(target);
    videoCurrentTimeRef.current = target;
  }, []);

  const probeVideoDuration = useCallback(async () => {
    try {
      const d = await videoPlayerRef.current?.getDuration();
      if (typeof d === "number" && d > 0) {
        setVideoDuration(d);
        videoDurationRef.current = d;
        return d;
      }
    } catch {
      // ignore
    }
    return null;
  }, []);

  const reloadVideo = useCallback(
    (options?: ReloadVideoOptions) => {
      const track = activeVideoRef.current;
      if (!track) return;

      clearRecoveryTimers();
      recoveryAttemptRef.current = 0;
      bufferingStartedAtRef.current = null;

      const resumeSec = Math.max(0, options?.fromSec ?? videoCurrentTimeRef.current);
      const autoPlay = options?.autoPlay ?? true;
      const nextUaMode = options?.uaModeOverride ?? videoUaModeRef.current;

      pendingResumeRef.current = {
        sec: resumeSec,
        autoPlay,
        attempt: 0,
        fromError: videoErrorRef.current,
        uaMode: nextUaMode
      };

      void logVideoDiagnostic({
        event: "manual_reload",
        videoId: track.videoId,
        title: track.title,
        errorCode: videoErrorRef.current,
        detail: options?.reason ?? "manual_reload",
        positionSec: resumeSec,
        durationSec: videoDurationRef.current,
        playbackRate: videoRateRef.current,
        playerState: videoPlayerStateRef.current,
        bufferedFraction: videoBufferedFractionRef.current,
        uaMode: nextUaMode,
        actualUserAgent: videoLastUserAgentRef.current,
        appState: appStateRef.current,
        fullscreen: videoFullscreenRef.current,
        bgEnabled: videoBgEnabledRef.current
      });

      setVideoPlayingState(false);
      setVideoError(null);
      setVideoPlayerState("unstarted");
      setVideoRecovering(true);
      setVideoRecoveryMessage(
        resumeSec > 1
          ? `正在从 ${formatBriefClock(resumeSec)} 重新加载播放器…`
          : "正在重新加载播放器…"
      );
      setVideoStartAtSec(Math.floor(resumeSec));
      setVideoActiveUaMode(nextUaMode);
      setVideoReloadNonce((n) => n + 1);
    },
    [clearRecoveryTimers]
  );

  const switchVideoUaMode = useCallback(
    (mode: VideoUaMode) => {
      setVideoUaModeState(mode);
      videoUaModeRef.current = mode;
      void updatePreferences({ videoUaMode: mode });

      const track = activeVideoRef.current;
      void logVideoDiagnostic({
        event: "ua_mode_switched",
        videoId: track?.videoId ?? "-",
        title: track?.title,
        detail: mode === "system" ? "切换到 Android 系统默认 WebView" : "切换到旧版 Chrome 77 模拟",
        positionSec: videoCurrentTimeRef.current,
        durationSec: videoDurationRef.current,
        playbackRate: videoRateRef.current,
        playerState: videoPlayerStateRef.current,
        bufferedFraction: videoBufferedFractionRef.current,
        uaMode: mode,
        actualUserAgent: videoLastUserAgentRef.current,
        appState: appStateRef.current,
        fullscreen: videoFullscreenRef.current,
        bgEnabled: videoBgEnabledRef.current
      });

      if (track) {
        reloadVideo({
          autoPlay: videoPlayingRef.current || Boolean(videoErrorRef.current),
          reason: `switch_ua_to_${mode}`,
          uaModeOverride: mode
        });
      } else {
        setVideoActiveUaMode(mode);
      }
    },
    [reloadVideo]
  );

  const toggleVideoPlay = useCallback(() => {
    if (videoRecoveringRef.current) return;
    // 若播放器正处于报错态，点播放键直接触发断点重载，而不是给坏掉的 iframe 发无效指令
    if (videoErrorRef.current) {
      reloadVideo({
        autoPlay: true,
        reason: "user_play_after_error"
      });
      return;
    }
    setVideoPlaying((prev) => !prev);
  }, [reloadVideo, setVideoPlaying]);

  const handleVideoReady = useCallback(() => {
    void probeVideoDuration();
    void samplePlayerDiagnostics();

    const pending = pendingResumeRef.current;
    if (!pending) return;

    if (pending.sec > 1.5) {
      try {
        videoPlayerRef.current?.seekTo(pending.sec, true);
      } catch {
        // ignore
      }
      setVideoCurrentTime(pending.sec);
      videoCurrentTimeRef.current = pending.sec;
    }

    if (pending.autoPlay) {
      setVideoPlaying(true);
    } else {
      pendingResumeRef.current = null;
      setVideoRecovering(false);
      setVideoRecoveryMessage(null);
    }
  }, [probeVideoDuration, samplePlayerDiagnostics, setVideoPlaying]);

  const handleVideoStateChange = useCallback(
    (state: string) => {
      const normalizedState = state || "unknown";
      setVideoPlayerState(normalizedState);
      videoPlayerStateRef.current = normalizedState;

      if (normalizedState === "buffering") {
        if (bufferingStartedAtRef.current === null) {
          bufferingStartedAtRef.current = Date.now();
          bufferingBaselineSecRef.current = videoCurrentTimeRef.current;
        }
        return;
      }

      bufferingStartedAtRef.current = null;

      if (normalizedState === "playing") {
        setVideoPlaying(true);
        // 播放恢复正常后立即清除历史错误态
        if (videoErrorRef.current) {
          setVideoError(null);
        }
        void probeVideoDuration();
        void samplePlayerDiagnostics();

        const pending = pendingResumeRef.current;
        if (pending || videoRecoveringRef.current) {
          pendingResumeRef.current = null;
          setVideoRecovering(false);
          setVideoRecoveryMessage(null);
          const track = activeVideoRef.current;
          if (track) {
            void logVideoDiagnostic({
              event: "recovery_succeeded",
              videoId: track.videoId,
              title: track.title,
              errorCode: pending?.fromError ?? null,
              positionSec: videoCurrentTimeRef.current,
              durationSec: videoDurationRef.current,
              playbackRate: videoRateRef.current,
              playerState: normalizedState,
              bufferedFraction: videoBufferedFractionRef.current,
              uaMode: videoActiveUaModeRef.current,
              actualUserAgent: videoLastUserAgentRef.current,
              appState: appStateRef.current,
              fullscreen: videoFullscreenRef.current,
              bgEnabled: videoBgEnabledRef.current,
              attempt: pending?.attempt,
              recoveryResult: `已从 ${formatBriefClock(pending?.sec ?? videoCurrentTimeRef.current)} 恢复播放`
            });
          }
        }

        // 连续稳定播放 25 秒后重置自动恢复计数，避免单次偶发错误耗尽后续整场播放的恢复机会
        if (healthyResetTimerRef.current) clearTimeout(healthyResetTimerRef.current);
        healthyResetTimerRef.current = setTimeout(() => {
          if (videoPlayingRef.current && videoPlayerStateRef.current === "playing") {
            recoveryAttemptRef.current = 0;
          }
        }, HEALTHY_PLAY_RESET_MS);
        return;
      }

      if (normalizedState === "paused" || normalizedState === "ended") {
        if (healthyResetTimerRef.current) {
          clearTimeout(healthyResetTimerRef.current);
          healthyResetTimerRef.current = null;
        }
        // 断点自动恢复的 onReady -> seekTo 过渡期间忽略瞬态 paused
        if (!pendingResumeRef.current) {
          setVideoPlayingState(false);
        }
      }
    },
    [probeVideoDuration, samplePlayerDiagnostics, setVideoPlaying]
  );

  const handleVideoFailure = useCallback(
    (
      rawCode: string,
      eventType: VideoDiagnosticEventType = "player_error",
      detail?: string
    ) => {
      const track = activeVideoRef.current;
      if (!track) return;

      const now = Date.now();
      // 1.2 秒内同源重复事件防抖，避免 WebView 和 IFrame 同时报错连耗两次重试
      if (now - lastFailureAtRef.current < 1200) return;
      lastFailureAtRef.current = now;

      const code = (rawCode || eventType || "unknown_error").trim();
      const wasPlaying = videoPlayingRef.current || Boolean(pendingResumeRef.current?.autoPlay);
      const prevPlayerState = videoPlayerStateRef.current;
      const resumeSec = Math.max(0, videoCurrentTimeRef.current);

      // 核心修复：报错后立刻把播放状态置为 false，防止按钮卡在“暂停”且点击反而发送 pauseVideo
      clearRecoveryTimers();
      bufferingStartedAtRef.current = null;
      setVideoPlayingState(false);

      const { recoverable } = describeVideoError(code);
      const currentAttempt = recoveryAttemptRef.current;
      const shouldAutoRecover = recoverable && currentAttempt < MAX_AUTO_RECOVERY_ATTEMPTS;

      void (async () => {
        const diag =
          eventType === "render_process_gone" ? null : await samplePlayerDiagnostics();
        const exactSec =
          typeof diag?.currentTime === "number" && diag.currentTime > 0
            ? diag.currentTime
            : resumeSec;
        const buffered =
          typeof diag?.bufferedFraction === "number"
            ? diag.bufferedFraction
            : videoBufferedFractionRef.current;
        const ua = diag?.userAgent || videoLastUserAgentRef.current;

        await logVideoDiagnostic({
          event: eventType,
          videoId: track.videoId,
          title: track.title,
          errorCode: code,
          detail: detail ?? null,
          positionSec: exactSec,
          durationSec: videoDurationRef.current,
          playbackRate: videoRateRef.current,
          playerState: prevPlayerState,
          bufferedFraction: buffered,
          uaMode: videoActiveUaModeRef.current,
          actualUserAgent: ua,
          appState: appStateRef.current,
          fullscreen: videoFullscreenRef.current,
          bgEnabled: videoBgEnabledRef.current,
          attempt: currentAttempt > 0 ? currentAttempt : undefined,
          recoveryResult: shouldAutoRecover
            ? `准备第 ${currentAttempt + 1}/${MAX_AUTO_RECOVERY_ATTEMPTS} 次自动断点恢复`
            : recoverable
              ? "已达自动恢复上限，等待手动重试"
              : "不可自动恢复错误"
        });
      })();

      if (!shouldAutoRecover) {
        pendingResumeRef.current = null;
        setVideoRecovering(false);
        setVideoRecoveryMessage(null);
        setVideoError(code);
        if (recoverable) {
          void logVideoDiagnostic({
            event: "recovery_exhausted",
            videoId: track.videoId,
            title: track.title,
            errorCode: code,
            positionSec: resumeSec,
            durationSec: videoDurationRef.current,
            playbackRate: videoRateRef.current,
            playerState: prevPlayerState,
            bufferedFraction: videoBufferedFractionRef.current,
            uaMode: videoActiveUaModeRef.current,
            actualUserAgent: videoLastUserAgentRef.current,
            appState: appStateRef.current,
            fullscreen: videoFullscreenRef.current,
            bgEnabled: videoBgEnabledRef.current,
            attempt: currentAttempt,
            recoveryResult: "自动恢复失败，已展示手动重载入口"
          });
        }
        return;
      }

      const nextAttempt = currentAttempt + 1;
      recoveryAttemptRef.current = nextAttempt;

      // 第 1 次保持当前 UA 原地断点重载；第 2 次自动切换备用 UA 身份尝试自愈
      const nextUaMode: VideoUaMode =
        nextAttempt >= 2
          ? videoActiveUaModeRef.current === "system"
            ? "chrome77"
            : "system"
          : videoActiveUaModeRef.current;

      setVideoError(null);
      setVideoRecovering(true);
      setVideoRecoveryMessage(
        nextAttempt >= 2
          ? `正在切换兼容内核并从 ${formatBriefClock(resumeSec)} 恢复（第 ${nextAttempt}/${MAX_AUTO_RECOVERY_ATTEMPTS} 次）…`
          : `播放中断，正在从 ${formatBriefClock(resumeSec)} 自动恢复（第 ${nextAttempt}/${MAX_AUTO_RECOVERY_ATTEMPTS} 次）…`
      );

      const delayMs = nextAttempt === 1 ? 750 : 1800;
      recoveryTimerRef.current = setTimeout(() => {
        recoveryTimerRef.current = null;
        if (activeVideoRef.current?.videoId !== track.videoId) return;

        pendingResumeRef.current = {
          sec: resumeSec,
          autoPlay: wasPlaying || true,
          attempt: nextAttempt,
          fromError: code,
          uaMode: nextUaMode
        };

        void logVideoDiagnostic({
          event: "recovery_attempt",
          videoId: track.videoId,
          title: track.title,
          errorCode: code,
          detail:
            nextAttempt >= 2
              ? `切换 UA 至 ${nextUaMode} 并重载`
              : `保持 UA=${nextUaMode} 断点重载`,
          positionSec: resumeSec,
          durationSec: videoDurationRef.current,
          playbackRate: videoRateRef.current,
          playerState: videoPlayerStateRef.current,
          bufferedFraction: videoBufferedFractionRef.current,
          uaMode: nextUaMode,
          actualUserAgent: videoLastUserAgentRef.current,
          appState: appStateRef.current,
          fullscreen: videoFullscreenRef.current,
          bgEnabled: videoBgEnabledRef.current,
          attempt: nextAttempt
        });

        setVideoPlayerState("unstarted");
        setVideoStartAtSec(Math.floor(resumeSec));
        setVideoActiveUaMode(nextUaMode);
        setVideoReloadNonce((n) => n + 1);
      }, delayMs);
    },
    [clearRecoveryTimers, samplePlayerDiagnostics]
  );

  const closeVideo = useCallback(() => {
    clearRecoveryTimers();
    pendingResumeRef.current = null;
    recoveryAttemptRef.current = 0;
    bufferingStartedAtRef.current = null;
    setVideoPlayingState(false);
    setVideoFullscreen(false);
    setVideoError(null);
    setVideoRecovering(false);
    setVideoRecoveryMessage(null);
    setVideoPlayerState("unstarted");
    setVideoBufferedFraction(null);
    setWatchOverlay(null);
    setActiveVideo(null);
  }, [clearRecoveryTimers]);

  const onWatchUnmount = useCallback(() => {
    setWatchOverlay(null);
    // 只有当前正在播放且开启后台播时，才保留悬浮 PiP 播放；否则自动收起
    if (!(videoPlayingRef.current && videoBgEnabledRef.current)) {
      clearRecoveryTimers();
      pendingResumeRef.current = null;
      setVideoPlayingState(false);
      setVideoFullscreen(false);
      setVideoRecovering(false);
      setVideoRecoveryMessage(null);
      setActiveVideo(null);
    }
  }, [clearRecoveryTimers]);

  // 全局视频进度轮询 + 缓冲卡死看门狗 + 定期采样缓冲率/UA
  useEffect(() => {
    if (!activeVideo) return;
    let inFlight = false;
    const timer = setInterval(async () => {
      if (seekingVideoRef.current || inFlight || !videoPlayingRef.current) return;

      // 看门狗：前台播放状态下持续 buffering 超过 18 秒且进度纹丝不动 → 触发自动断点恢复
      if (
        videoPlayerStateRef.current === "buffering" &&
        bufferingStartedAtRef.current !== null &&
        appStateRef.current === "active" &&
        !videoRecoveringRef.current
      ) {
        const stuckMs = Date.now() - bufferingStartedAtRef.current;
        if (stuckMs >= BUFFERING_STALL_TIMEOUT_MS) {
          bufferingStartedAtRef.current = null;
          handleVideoFailure(
            "stall_buffering",
            "stall_buffering",
            `持续缓冲 ${Math.round(stuckMs / 1000)} 秒无进度`
          );
          return;
        }
      }

      inFlight = true;
      try {
        const t = await videoPlayerRef.current?.getCurrentTime();
        if (typeof t === "number" && Number.isFinite(t) && t > 0) {
          if (Math.abs(t - bufferingBaselineSecRef.current) >= 0.35) {
            bufferingStartedAtRef.current = null;
          }
          setVideoCurrentTime((prev) => (Math.abs(t - prev) >= 0.18 ? t : prev));
          const activeTrack = activeVideoRef.current;
          const vid = activeTrack?.videoId;
          if (vid && !activeTrack?.skipProgressPersist) {
            const now = Date.now();
            if (now - lastSavedVideoRef.current > 5000) {
              lastSavedVideoRef.current = now;
              void saveWatchProgress(
                vid,
                t,
                videoDurationRef.current,
                activeTrack.language,
                currentUserIdRef.current
              );
            }
            if (now - lastPushedVideoRef.current > 15000) {
              lastPushedVideoRef.current = now;
              void pushServerProgress(vid, t, videoDurationRef.current);
            }
            if (now - lastDiagSampleRef.current > 10000) {
              lastDiagSampleRef.current = now;
              void samplePlayerDiagnostics();
            }
          }
        }
      } catch {
        // 播放器未就绪时忽略
      } finally {
        inFlight = false;
      }
    }, 450);

    return () => clearInterval(timer);
  }, [activeVideo, handleVideoFailure, samplePlayerDiagnostics]);

  // 尊重「后台播」开关：关闭后台播时切到后台自动暂停视频，同时记录前后台状态供故障日志使用
  useEffect(() => {
    const sub = AppState.addEventListener("change", (nextState: AppStateStatus) => {
      appStateRef.current = nextState;
      if (nextState !== "active" && activeVideoRef.current && !videoBgEnabledRef.current) {
        setVideoPlayingState(false);
      }
    });
    return () => sub.remove();
  }, []);

  const value = useMemo<BackgroundMediaContextValue>(
    () => ({
      activePodcast,
      podcastStatus,
      podcastRate,
      podcastLoopAnchor,
      podcastAudioError,
      openPodcast,
      togglePodcastPlay,
      pausePodcast,
      seekPodcastTo,
      jumpPodcastBy,
      setPodcastRate,
      togglePodcastLoop,
      clearPodcastLoop,
      retryPodcastAudio,
      closePodcast,

      activeVideo,
      videoPlaying,
      videoRate,
      videoBgEnabled,
      videoFullscreen,
      videoCurrentTime,
      videoDuration,
      videoError,
      videoPlayerState,
      videoBufferedFraction,
      videoReloadNonce,
      videoStartAtSec,
      videoRecovering,
      videoRecoveryMessage,
      videoUaMode,
      videoActiveUaMode,
      videoLastUserAgent,
      videoPlayerRef,
      seekingVideoRef,
      watchOverlay,
      openVideo,
      setVideoPlaying,
      toggleVideoPlay,
      setVideoRate,
      setVideoBgEnabled,
      setVideoFullscreen,
      setVideoCurrentTime,
      setVideoDuration,
      setVideoError,
      seekVideoTo,
      probeVideoDuration,
      reloadVideo,
      switchVideoUaMode,
      handleVideoStateChange,
      handleVideoReady,
      handleVideoFailure,
      setWatchOverlay,
      onWatchUnmount,
      closeVideo
    }),
    [
      activePodcast,
      podcastStatus,
      podcastRate,
      podcastLoopAnchor,
      podcastAudioError,
      openPodcast,
      togglePodcastPlay,
      pausePodcast,
      seekPodcastTo,
      jumpPodcastBy,
      togglePodcastLoop,
      clearPodcastLoop,
      retryPodcastAudio,
      closePodcast,
      activeVideo,
      videoPlaying,
      videoRate,
      videoBgEnabled,
      videoFullscreen,
      videoCurrentTime,
      videoDuration,
      videoError,
      videoPlayerState,
      videoBufferedFraction,
      videoReloadNonce,
      videoStartAtSec,
      videoRecovering,
      videoRecoveryMessage,
      videoUaMode,
      videoActiveUaMode,
      videoLastUserAgent,
      watchOverlay,
      openVideo,
      setVideoPlaying,
      toggleVideoPlay,
      seekVideoTo,
      probeVideoDuration,
      reloadVideo,
      switchVideoUaMode,
      handleVideoStateChange,
      handleVideoReady,
      handleVideoFailure,
      onWatchUnmount,
      closeVideo
    ]
  );

  return (
    <BackgroundMediaContext.Provider value={value}>{children}</BackgroundMediaContext.Provider>
  );
}

export function useBackgroundMedia() {
  const ctx = useContext(BackgroundMediaContext);
  if (!ctx) {
    throw new Error("useBackgroundMedia must be used within BackgroundMediaProvider");
  }
  return ctx;
}
