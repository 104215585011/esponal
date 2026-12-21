// Timestamp: 2026-12-21 14:49
import { Link, Stack, useRouter } from "expo-router";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { colors, radius, spacing } from "@/theme";

export default function NotFoundScreen() {
  const router = useRouter();
  const canGoBack = router.canGoBack();

  return (
    <>
      <Stack.Screen options={{ headerShown: true, title: "找不到页面" }} />
      <View style={styles.container}>
        <Text style={styles.title}>这个页面不存在或已迁移</Text>
        <Text style={styles.hint}>你可以返回上一页，或直接回到首页继续学习。</Text>
        <View style={styles.actions}>
          {canGoBack ? (
            <Pressable onPress={() => router.back()} style={styles.primaryBtn}>
              <Text style={styles.primaryBtnText}>返回上一页</Text>
            </Pressable>
          ) : null}
          <Link asChild href="/" replace>
            <Pressable style={canGoBack ? styles.secondaryBtn : styles.primaryBtn}>
              <Text style={canGoBack ? styles.secondaryBtnText : styles.primaryBtnText}>
                回到首页
              </Text>
            </Pressable>
          </Link>
        </View>
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: spacing.xl,
    backgroundColor: colors.bgSubtle,
    gap: spacing.sm
  },
  title: { fontSize: 18, fontWeight: "800", color: colors.text, textAlign: "center" },
  hint: { fontSize: 13.5, color: colors.textSecondary, textAlign: "center", lineHeight: 20 },
  actions: { flexDirection: "row", gap: 10, marginTop: spacing.md },
  primaryBtn: {
    paddingHorizontal: 18,
    paddingVertical: 11,
    borderRadius: radius.pill,
    backgroundColor: colors.brand500
  },
  primaryBtnText: { fontSize: 14, fontWeight: "800", color: "#080D1A" },
  secondaryBtn: {
    paddingHorizontal: 18,
    paddingVertical: 11,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border
  },
  secondaryBtnText: { fontSize: 14, fontWeight: "700", color: colors.text }
});
