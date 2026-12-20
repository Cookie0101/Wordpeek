/** 外观主题：system 跟随系统，light/dark 强制。DOM 上只落 <html data-theme="light|dark">，
 *  样式表里就是两套 token；透明浮层窗（icon/screenshot/hud）统一通过 isTransparentOverlayPage 豁免
 *  原生 setTheme、set_caption_color 与非透明背景 */
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import {
  applyDomThemeWithRuntime,
  applyThemeWithRuntime,
  isTransparentOverlayElement,
  isTransparentOverlayPage,
  syncCaptionColorWithRuntime,
  type ResolvedTheme,
  type ThemeMode,
  type ThemeSyncRuntime,
} from "./appearance";

export type Theme = ThemeMode;
export { isTransparentOverlayPage };

/** 本窗口此刻生效的设置档，跟随判断以它为准（main.tsx 的模块变量不会随设置页点选更新） */
let applied: Theme = "system";

function getDarkQuery(): MediaQueryList | null {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return null;
  }
  return window.matchMedia("(prefers-color-scheme: dark)");
}

function defaultRuntime(): ThemeSyncRuntime {
  return {
    prefersDark: () => getDarkQuery()?.matches ?? false,
    setNativeTheme: (next: ResolvedTheme | null) => getCurrentWindow().setTheme(next),
    setCaptionColor: (bg: string, fg: string) =>
      invoke<void>("set_caption_color", { bg, fg }),
  };
}

export function isTransparentOverlay(): boolean {
  return isTransparentOverlayElement();
}

export function getResolvedTheme(): ResolvedTheme {
  if (typeof document === "undefined") return "light";
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

/** 系统标题栏跟窗口外壳 --wash 同色（透明浮层窗直接跳过） */
export function syncCaptionColor() {
  syncCaptionColorWithRuntime(defaultRuntime());
}

export function applyTheme(theme: Theme) {
  applied = theme;
  applyThemeWithRuntime(theme, defaultRuntime());
}

/** 系统外观变化时重新落地。Windows 的 WebView2 只翻转 prefers-color-scheme 状态、
 *  不派发 change 回调，以 Rust 在原生 ThemeChanged 时广播的解析值为准；
 *  标题栏重绘也由 Rust 侧统一处理。macOS/纯浏览器仍走媒体查询监听兜底 */
export function watchTheme() {
  const darkQuery = getDarkQuery();
  const onMediaChange = () => applyTheme(applied);
  darkQuery?.addEventListener("change", onMediaChange);

  let unlisten: (() => void) | undefined;
  let disposed = false;
  listen<ResolvedTheme>("system-theme-changed", (e) => {
    if (applied === "system") {
      applyDomThemeWithRuntime(e.payload === "dark", defaultRuntime());
    }
  })
    .then((u) => (disposed ? u() : (unlisten = u)))
    .catch(() => {});

  return () => {
    disposed = true;
    darkQuery?.removeEventListener("change", onMediaChange);
    unlisten?.();
  };
}
