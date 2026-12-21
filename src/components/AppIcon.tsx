// Timestamp: 2026-12-21 11:34
import { SymbolView } from "expo-symbols";
import type { ColorValue } from "react-native";

export type AppIconName =
  | "search"
  | "headphones"
  | "mic"
  | "grammar"
  | "phonics"
  | "book"
  | "shelf"
  | "play"
  | "pause"
  | "prev"
  | "next"
  | "rewind5"
  | "forward5"
  | "fullscreen"
  | "fullscreenExit"
  | "back"
  | "loop"
  | "refresh"
  | "diagnostics"
  | "download"
  | "settings"
  | "credits"
  | "update"
  | "chevron"
  | "close"
  | "speak";

const ICON_MAP = {
  search: { ios: "magnifyingglass", android: "search", web: "search" },
  headphones: { ios: "headphones", android: "headphones", web: "headphones" },
  mic: { ios: "mic.fill", android: "mic", web: "mic" },
  grammar: { ios: "puzzlepiece.extension.fill", android: "extension", web: "extension" },
  phonics: { ios: "textformat.abc", android: "spellcheck", web: "spellcheck" },
  book: { ios: "book.fill", android: "menu_book", web: "menu_book" },
  shelf: { ios: "books.vertical.fill", android: "library_books", web: "library_books" },
  play: { ios: "play.fill", android: "play_arrow", web: "play_arrow" },
  pause: { ios: "pause.fill", android: "pause", web: "pause" },
  prev: { ios: "backward.end.fill", android: "skip_previous", web: "skip_previous" },
  next: { ios: "forward.end.fill", android: "skip_next", web: "skip_next" },
  rewind5: { ios: "gobackward.5", android: "replay_5", web: "replay_5" },
  forward5: { ios: "goforward.5", android: "forward_5", web: "forward_5" },
  fullscreen: { ios: "arrow.up.left.and.arrow.down.right", android: "fullscreen", web: "fullscreen" },
  fullscreenExit: { ios: "arrow.down.right.and.arrow.up.left", android: "fullscreen_exit", web: "fullscreen_exit" },
  back: { ios: "chevron.left", android: "chevron_left", web: "chevron_left" },
  loop: { ios: "repeat.1", android: "repeat_one", web: "repeat_one" },
  refresh: { ios: "arrow.clockwise", android: "refresh", web: "refresh" },
  diagnostics: { ios: "waveform.path.ecg", android: "monitor_heart", web: "monitor_heart" },
  download: { ios: "arrow.down.circle.fill", android: "download", web: "download" },
  settings: { ios: "gearshape.fill", android: "settings", web: "settings" },
  credits: { ios: "wallet.bifold.fill", android: "account_balance_wallet", web: "account_balance_wallet" },
  update: { ios: "arrow.triangle.2.circlepath", android: "system_update", web: "system_update" },
  chevron: { ios: "chevron.right", android: "chevron_right", web: "chevron_right" },
  close: { ios: "xmark", android: "close", web: "close" },
  speak: { ios: "speaker.wave.2.fill", android: "volume_up", web: "volume_up" }
} as const;

export function AppIcon({
  name,
  size = 18,
  color
}: {
  name: AppIconName;
  size?: number;
  color: ColorValue;
}) {
  return <SymbolView name={ICON_MAP[name]} size={size} tintColor={color} />;
}
