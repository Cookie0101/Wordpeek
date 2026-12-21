import React from "react";
import ReactDOM from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import App from "./App";
import { applyTheme, getResolvedTheme, syncCaptionColor, watchTheme, type Theme } from "./lib/theme";
import {
  applyAppearance,
  DEFAULT_APPEARANCE,
  isTransparentOverlayPage,
  readCachedAppearance,
  type AppearanceConfig,
} from "./lib/appearance";
import "./styles/fonts.css";
import "./styles/global.css";

// 各窗口共用这一份入口：主题与外观配色在这里统一落地，页面组件不必各自处理
// 设置/输入窗口在 macOS 上自绘标题栏（Rust 侧 TitleBarStyle::Overlay），CSS 靠 data-os 决定要不要让出头部
if (navigator.userAgent.includes("Mac")) document.documentElement.dataset.os = "mac";

// 透明浮层小窗（划词小点 / 截图遮罩 / HUD）：统一判定并锁死透明守卫，禁止应用任何背景或表面自定义
const currentPage = new URLSearchParams(window.location.search).get("page");
const transparentOverlay = isTransparentOverlayPage(currentPage);
if (transparentOverlay) {
  document.documentElement.dataset.transparent = "true";
}

let theme: Theme = "system";
let appearance: AppearanceConfig = transparentOverlay ? DEFAULT_APPEARANCE : readCachedAppearance();

// 常规窗口先用轻量缓存落地一次外观，等 get_config 返回后再与磁盘配置（含背景图）对齐
if (!transparentOverlay) {
  applyAppearance(appearance, { mode: getResolvedTheme(), onSyncCaption: syncCaptionColor });
}

const syncVisualConfig = () =>
  invoke<{ theme?: Theme; appearance?: AppearanceConfig }>("get_config")
    .then((cfg) => {
      theme = cfg.theme ?? "system";
      appearance = transparentOverlay ? DEFAULT_APPEARANCE : (cfg.appearance ?? DEFAULT_APPEARANCE);
      // 先落地外观配置（若透明浮层则自动清空并忽略），再应用主题同步原生窗口与标题栏
      applyAppearance(appearance, {
        mode: getResolvedTheme(),
        onSyncCaption: transparentOverlay ? undefined : syncCaptionColor,
      });
      applyTheme(theme);
    })
    .catch(() => applyTheme(theme));

syncVisualConfig();
// 设置页改了主题或外观后，已存在的常规窗口下次获得焦点时兜底同步
// 设置窗口自己维护最新草稿，忽略自身写入的延迟回播。
if (currentPage !== "settings") window.addEventListener("focus", syncVisualConfig);
watchTheme();

// 实时监听主题与外观广播事件（透明浮层窗口严禁应用任何背景/表面自定义）
listen<AppearanceConfig>("appearance-changed", (e) => {
  if (transparentOverlay || currentPage === "settings") return;
  appearance = e.payload ?? DEFAULT_APPEARANCE;
  applyAppearance(appearance, {
    mode: getResolvedTheme(),
    onSyncCaption: syncCaptionColor,
  });
}).catch(() => {});

listen<Theme>("theme-changed", (e) => {
  if (currentPage === "settings") return;
  theme = e.payload ?? "system";
  applyTheme(theme);
}).catch(() => {});

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
