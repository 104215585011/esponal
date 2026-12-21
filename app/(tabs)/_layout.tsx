// Timestamp: 2026-12-21 14:49
import { type ColorValue, StyleSheet, View } from "react-native";
import { SymbolView } from "expo-symbols";
import { Tabs } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { colors } from "@/theme";

function TabIconWithDot({
  name,
  color,
  focused
}: {
  name: { ios: string; android: string; web: string };
  color: ColorValue;
  focused: boolean;
}) {
  return (
    <View style={styles.iconWrap}>
      <SymbolView name={name as never} tintColor={color} size={focused ? 22 : 20} />
      <View style={[styles.glowDot, focused && styles.glowDotActive]} />
    </View>
  );
}

export default function TabLayout() {
  const insets = useSafeAreaInsets();
  const bottomPad = Math.max(insets.bottom, 8);

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: colors.brand600,
        tabBarInactiveTintColor: colors.textTertiary,
        tabBarStyle: {
          height: 56 + bottomPad,
          paddingTop: 6,
          paddingBottom: bottomPad,
          borderTopWidth: 1,
          borderTopColor: "rgba(148, 163, 184, 0.16)",
          backgroundColor: "#0C1426",
          elevation: 16
        },
        tabBarLabelStyle: {
          fontSize: 11.5,
          fontWeight: "700",
          marginTop: 1
        }
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: "首页",
          tabBarIcon: ({ color, focused }) => (
            <TabIconWithDot
              color={color}
              focused={focused}
              name={{ ios: "house.fill", android: "home", web: "home" }}
            />
          )
        }}
      />
      <Tabs.Screen
        name="watch"
        options={{
          title: "视频",
          tabBarIcon: ({ color, focused }) => (
            <TabIconWithDot
              color={color}
              focused={focused}
              name={{ ios: "play.rectangle.fill", android: "play_circle", web: "play_circle" }}
            />
          )
        }}
      />
      <Tabs.Screen
        name="lectura"
        options={{
          title: "阅读",
          tabBarIcon: ({ color, focused }) => (
            <TabIconWithDot
              color={color}
              focused={focused}
              name={{ ios: "book.fill", android: "menu_book", web: "menu_book" }}
            />
          )
        }}
      />
      <Tabs.Screen
        name="review"
        options={{
          title: "复习",
          tabBarIcon: ({ color, focused }) => (
            <TabIconWithDot
              color={color}
              focused={focused}
              name={{ ios: "arrow.clockwise", android: "refresh", web: "refresh" }}
            />
          )
        }}
      />
      <Tabs.Screen
        name="me"
        options={{
          title: "我的",
          tabBarIcon: ({ color, focused }) => (
            <TabIconWithDot
              color={color}
              focused={focused}
              name={{ ios: "person.fill", android: "person", web: "person" }}
            />
          )
        }}
      />
    </Tabs>
  );
}

const styles = StyleSheet.create({
  iconWrap: {
    alignItems: "center",
    justifyContent: "center",
    gap: 2
  },
  glowDot: {
    width: 4.5,
    height: 4.5,
    borderRadius: 2.25,
    backgroundColor: "transparent"
  },
  glowDotActive: {
    backgroundColor: colors.brand600,
    shadowColor: colors.brand500,
    shadowOpacity: 0.9,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 0 },
    elevation: 4
  }
});
