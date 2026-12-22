// Timestamp: 2026-12-21 11:34
import { useEffect, useState } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { Stack, useRouter, useSegments } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { SafeAreaProvider } from "react-native-safe-area-context";
import "react-native-reanimated";

import { AuthProvider, useAuth } from "@/auth/AuthProvider";
import { checkForUpdate, type AppVersionInfo } from "@/api/appVersion";
import { GlobalMediaHost } from "@/components/GlobalMediaHost";
import { UpdateDialog } from "@/components/UpdateDialog";
import { BackgroundMediaProvider } from "@/context/BackgroundMediaContext";
import { loadPreferences } from "@/lib/preferences";
import { preloadVoices } from "@/lib/speech";
import { setWatchProgressUser } from "@/lib/watchProgress";
import { colors } from "@/theme";

export { ErrorBoundary } from "expo-router";

export const unstable_settings = {
  anchor: "(tabs)"
};

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <AuthProvider>
        <BackgroundMediaProvider>
          <StatusBar style="light" />
          <RootNavigator />
        </BackgroundMediaProvider>
      </AuthProvider>
    </SafeAreaProvider>
  );
}

function RootNavigator() {
  const { status, user } = useAuth();
  const segments = useSegments();
  const router = useRouter();

  // 账号切换/登出时立即隔离本地视频进度命名空间，杜绝跨账号串进度（A1）
  useEffect(() => {
    setWatchProgressUser(status === "signedIn" ? (user?.id ?? null) : null);
  }, [status, user?.id]);

  const [update, setUpdate] = useState<{ current: string; info: AppVersionInfo } | null>(
    null
  );

  // 登录后静默检查一次更新(失败静默,不打扰用户)
  useEffect(() => {
    // 设备偏好(口音/语速/自动朗读)启动时读一次,先到内存,后面各页同步读
    void loadPreferences();
    // 音色表也提前拉:不然第一次朗读时还不知道设备有没有装西语音色,
    // 会静默用默认(英文)音色念西语,用户只听到"发音不对"却没有任何提示
    void preloadVoices();

    if (status !== "signedIn") return;

    let cancelled = false;

    checkForUpdate()
      .then((result) => {
        if (!cancelled && result.hasUpdate) {
          setUpdate({ current: result.current, info: result.latest });
        }
      })
      .catch(() => {
        // 检查更新失败不弹任何东西
      });

    return () => {
      cancelled = true;
    };
  }, [status]);

  useEffect(() => {
    if (status === "loading") return;

    const inSignIn = segments[0] === "sign-in";

    if (status === "signedOut" && !inSignIn) {
      router.replace("/sign-in");
      return;
    }

    if (status === "signedIn" && inSignIn) {
      router.replace("/");
    }
  }, [status, segments, router]);

  if (status === "loading") {
    return (
      <View style={styles.loading}>
        <ActivityIndicator color={colors.brand500} />
      </View>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.bg } }}>
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="sign-in" options={{ animation: "fade" }} />
      </Stack>

      <GlobalMediaHost />

      <UpdateDialog
        current={update?.current ?? ""}
        info={update?.info ?? null}
        onDismiss={() => setUpdate(null)}
        visible={Boolean(update)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  loading: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.bg
  }
});
