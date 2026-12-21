import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { AppConfig } from "../types";
import { saveLayoutPrefs } from "../lib/config";
import {
  DEFAULT_INPUT_WINDOW,
  DEFAULT_SETTINGS_WINDOW,
  INPUT_WINDOW_BOUNDS,
  SETTINGS_WINDOW_BOUNDS,
  nextWindowLayoutAfterResize,
  normalizeWindowLayout,
  sameWindowLayout,
  type WindowLayout,
} from "../lib/layout";

/**
 * 常规可缩放窗口（设置窗 / 输入翻译窗）的显示、最大化恢复与尺寸持久化。
 * 窗口初始由 Rust 隐藏态创建；挂载后先读配置恢复最大化态再 show + focus，避免闪白或先小后大。
 */
export function useWindowLayoutPersistence(
  kind: "settings" | "input",
  onConfigLoaded?: (cfg: AppConfig) => void
) {
  useEffect(() => {
    let disposed = false;
    const win = getCurrentWindow();
    const defaults = kind === "settings" ? DEFAULT_SETTINGS_WINDOW : DEFAULT_INPUT_WINDOW;
    const bounds = kind === "settings" ? SETTINGS_WINDOW_BOUNDS : INPUT_WINDOW_BOUNDS;
    let layout: WindowLayout = { ...defaults };
    let savedLayout: WindowLayout = { ...defaults };
    let saveTimer: number | undefined;
    let unlistenResize: (() => void) | undefined;
    let readyToSave = false;

    const flushSave = (next: WindowLayout) => {
      if (sameWindowLayout(next, savedLayout)) return;
      savedLayout = next;
      const patch =
        kind === "settings" ? { settings_window: next } : { input_window: next };
      saveLayoutPrefs(patch).catch(() => {});
    };

    const scheduleSave = (next: WindowLayout) => {
      if (!readyToSave) return;
      if (saveTimer !== undefined) clearTimeout(saveTimer);
      saveTimer = window.setTimeout(() => {
        saveTimer = undefined;
        if (!disposed) flushSave(next);
      }, 350);
    };

    const init = async () => {
      let cfg: AppConfig | null = null;
      try {
        // 限制等待时间：即使配置读取慢，也不能阻断窗口显示
        cfg = await Promise.race([
          invoke<AppConfig>("get_config"),
          new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 200)),
        ]);
      } catch {
        cfg = null;
      }
      if (disposed) return;

      if (cfg) {
        const raw = kind === "settings" ? cfg.settings_window : cfg.input_window;
        layout = normalizeWindowLayout(raw, defaults, bounds);
        savedLayout = { ...layout };
        onConfigLoaded?.(cfg);
      }

      try {
        await win.show();
        if (!disposed && layout.maximized) {
          await win.maximize();
        }
        if (!disposed) {
          await win.setFocus();
        }
      } catch {
        // 窗口展示或最大化偶发失败时仍继续监听后续缩放
      }
      if (disposed) return;

      // show/maximize 引发的初始 resize 稍作让步，避免覆盖刚恢复的状态
      window.setTimeout(() => {
        readyToSave = true;
      }, 250);

      const off = await win.onResized(async (e) => {
        if (disposed) return;
        try {
          const [scale, maximized] = await Promise.all([
            win.scaleFactor(),
            win.isMaximized(),
          ]);
          if (disposed) return;
          const next = nextWindowLayoutAfterResize(
            layout,
            {
              width: e.payload.width / scale,
              height: e.payload.height / scale,
              maximized,
            },
            bounds
          );
          if (sameWindowLayout(next, layout)) return;
          layout = next;
          scheduleSave(next);
        } catch {
          // 忽略瞬态查询失败
        }
      });
      if (disposed) off();
      else unlistenResize = off;
    };

    void init();

    return () => {
      disposed = true;
      unlistenResize?.();
      if (saveTimer !== undefined) {
        clearTimeout(saveTimer);
        saveTimer = undefined;
      }
      if (readyToSave && !sameWindowLayout(layout, savedLayout)) {
        flushSave(layout);
      }
    };
    // onConfigLoaded 仅在首次挂载读取配置时触发一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind]);
}
