// Timestamp: 2026-12-21 11:34

/**
 * LinguaMind Android 深空极光（Deep Space Aurora）设计 Token
 * - 统一暗夜深空底色（#080D1A）+ 半透明玻璃卡片 + 翡翠/靛蓝/青色微光
 * - 所有前景文字与微光底色保持高对比度（WCAG AA+）
 */
export const colors = {
  brand50: "rgba(16, 185, 129, 0.16)",
  brand100: "rgba(16, 185, 129, 0.30)",
  brand500: "#10B981",
  brand600: "#34D399",
  brand700: "#6EE7B7",

  indigo50: "rgba(99, 102, 241, 0.18)",
  indigo600: "#818CF8",
  amber50: "rgba(245, 158, 11, 0.16)",
  amber700: "#FBBF24",
  sky50: "rgba(14, 165, 233, 0.16)",
  sky600: "#38BDF8",

  bg: "#080D1A",
  bgSubtle: "#060A14",
  surface: "#11192C",
  surfaceElevated: "#16213A",
  surfaceMuted: "#1A243C",

  text: "#F8FAFC",
  textSecondary: "#CBD5E1",
  textTertiary: "#7E8DA8",

  border: "rgba(148, 163, 184, 0.16)",
  borderSubtle: "rgba(148, 163, 184, 0.10)",

  glowEmerald: "rgba(16, 185, 129, 0.34)",
  glowIndigo: "rgba(99, 102, 241, 0.28)",
  glowCyan: "rgba(56, 189, 248, 0.24)",
  glowAmber: "rgba(245, 158, 11, 0.28)",

  danger: "#F87171",
  dangerBg: "rgba(239, 68, 68, 0.18)"
} as const;

export const radius = {
  sm: 10,
  md: 14,
  lg: 18,
  xl: 22,
  pill: 999
} as const;

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 22,
  xxl: 32
} as const;
