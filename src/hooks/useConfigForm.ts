import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { AppConfig } from "../types";
import {
  saveSources,
  saveSettings,
  setSelectionDot as saveSelectionDot,
  getFailedHotkeys,
  getAutostart,
  setAutostart,
} from "../lib/config";
import type { Theme } from "../lib/theme";

export type SettingsSection = "translate" | "hotkey" | "perm" | "about";
export type HotkeyField = "hotkey" | "iconHotkey" | "inputHotkey" | "screenshotHotkey";

export const DEFAULT_HOTKEYS: Record<HotkeyField, string> = {
  hotkey: "Alt+Z",
  iconHotkey: "Alt+W",
  inputHotkey: "Alt+X",
  screenshotHotkey: "Alt+S",
};

const HOTKEY_LABELS: Record<HotkeyField, string> = {
  hotkey: "划词直接翻译",
  iconHotkey: "切换划词轻提示",
  inputHotkey: "输入翻译",
  screenshotHotkey: "截图翻译",
};

/** macOS 需要在系统设置里手动授权；Windows 无此概念，菜单也不显示 */
export const IS_MAC = navigator.userAgent.includes("Macintosh");

/** 项目仓库地址，推荐/反馈共用 */
export const REPO_URL = "https://github.com/Cookie0101/Wordpeek";

/** 设置窗口各页共用的配置表单状态与动作。
 *  状态全在这一处（切页不丢），各 Tab 组件只管渲染自己那一块 */
export function useConfigForm() {
  // 句子翻译源：默认只有必应；勾选 DeepL 后变成 ["deepl"]（必应仍在链尾兜底）
  const [sources, setSources] = useState<string[]>(["bing"]);
  const [hotkey, setHotkey] = useState(DEFAULT_HOTKEYS.hotkey);
  const [screenshotHotkey, setScreenshotHotkey] = useState(DEFAULT_HOTKEYS.screenshotHotkey);
  const [inputHotkey, setInputHotkey] = useState(DEFAULT_HOTKEYS.inputHotkey);
  // 切换划词图标的快捷键（默认 Alt+W）
  const [iconHotkey, setIconHotkey] = useState(DEFAULT_HOTKEYS.iconHotkey);
  const [selectionDot, setSelectionDotState] = useState(true);
  const [autostart, setAutostartState] = useState(false);
  const [theme, setTheme] = useState<Theme>("system");
  // 一级菜单：上次停留的页面（老配置里可能存着已删掉的 shot/appearance/other，按白名单回落）
  const [section, setSection] = useState<SettingsSection>("translate");
  const [saveError, setSaveError] = useState("");
  const [failedHotkeys, setFailedHotkeys] = useState<string[]>([]);
  // get_config 重试耗尽：表单停在默认值，此时绝不能允许保存（会把默认值覆盖到真配置上）
  const [loadFailed, setLoadFailed] = useState(false);
  const [saved, setSaved] = useState(false);
  const savedTimerRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    // 设置窗口加载可能早于后端就绪：get_config 失败不能静默放弃，
    // 否则表单停在默认值，之后任何一次保存都会把真配置（密钥/快捷键）覆盖掉
    let cancelled = false;
    const load = (tries: number) => {
      invoke<AppConfig>("get_config")
        .then((cfg) => {
          if (cancelled) return;
          setSources(
            Array.isArray(cfg.sources) && cfg.sources.length > 0
              ? cfg.sources
              : ["bing"]
          );
          setHotkey(cfg.hotkey || DEFAULT_HOTKEYS.hotkey);
          setScreenshotHotkey(cfg.screenshot_hotkey || DEFAULT_HOTKEYS.screenshotHotkey);
          setInputHotkey(cfg.input_hotkey || DEFAULT_HOTKEYS.inputHotkey);
          setIconHotkey(cfg.icon_hotkey || DEFAULT_HOTKEYS.iconHotkey);
          setSelectionDotState(cfg.selection_dot ?? true);
          setTheme(cfg.theme ?? "system");
          const sec = cfg.settings_section;
          if (sec === "translate" || sec === "hotkey" || sec === "about" || (sec === "perm" && IS_MAC)) {
            setSection(sec);
          }
          getFailedHotkeys()
            .then((list) => {
              if (!cancelled) setFailedHotkeys(list);
            })
            .catch(() => {});
          getAutostart()
            .then((on) => {
              if (!cancelled) setAutostartState(on);
            })
            .catch(() => {});
        })
        .catch(() => {
          if (cancelled) return;
          if (tries > 0) {
            setTimeout(() => load(tries - 1), 300);
          } else {
            setSaveError("配置加载失败，保存已停用（重启应用后再试）");
            setLoadFailed(true);
          }
        });
    };
    load(10);

    // 托盘或全局快捷键切换了划词轻提示时，设置页开关实时同步
    let unlistenDot: (() => void) | undefined;
    listen<boolean>("selection-dot-changed", (e) => {
      if (!cancelled) setSelectionDotState(Boolean(e.payload));
    }).then((fn) => {
      if (cancelled) fn();
      else unlistenDot = fn;
    });

    return () => {
      cancelled = true;
      unlistenDot?.();
      if (savedTimerRef.current !== undefined) clearTimeout(savedTimerRef.current);
    };
  }, []);

  const flashSaved = () => {
    setSaved(true);
    if (savedTimerRef.current !== undefined) clearTimeout(savedTimerRef.current);
    savedTimerRef.current = window.setTimeout(() => setSaved(false), 1800);
  };

  // DeepL 勾选开关：勾上 = DeepL 优先、必应兜底；取消 = 只走必应（必应不可关，所以永远至少有一个句子源）
  const toggleDeepl = (on: boolean) => {
    const next = [on ? "deepl" : "bing"];
    setSources(next);
    saveSources(next).catch((e) => setSaveError(String(e)));
  };

  // 划词轻提示开关：即时落盘并同步托盘
  const toggleSelectionDot = (on: boolean) => {
    setSelectionDotState(on);
    saveSelectionDot(on).catch((e) => setSaveError(String(e)));
  };

  // 开机自启开关：直接写系统启动项，失败时回滚并提示
  const toggleAutostart = (on: boolean) => {
    const prev = autostart;
    setAutostartState(on);
    setSaveError("");
    setAutostart(on)
      .then((actual) => {
        setAutostartState(actual);
        flashSaved();
      })
      .catch((e) => {
        setAutostartState(prev);
        setSaveError(String(e));
      });
  };

  // 统一持久化四个快捷键并刷新冲突状态
  const persistHotkeys = async (next: Record<HotkeyField, string>) => {
    if (loadFailed) return false;
    setSaved(false);
    setSaveError("");
    try {
      await saveSettings({
        hotkey: next.hotkey,
        screenshotHotkey: next.screenshotHotkey,
        inputHotkey: next.inputHotkey,
        iconHotkey: next.iconHotkey,
        ocrLang: "auto",
      });
      setFailedHotkeys([]);
      flashSaved();
      return true;
    } catch (err) {
      setSaveError(String(err));
      getFailedHotkeys().then(setFailedHotkeys).catch(() => {});
      return false;
    }
  };

  // 单项快捷键录完即检重并自动保存；冲突时返回具体提示文案，不覆盖原值
  const updateHotkey = async (field: HotkeyField, value: string): Promise<string | null> => {
    const current: Record<HotkeyField, string> = {
      hotkey,
      iconHotkey,
      inputHotkey,
      screenshotHotkey,
    };
    const norm = value.trim().toLowerCase();
    for (const k of Object.keys(current) as HotkeyField[]) {
      if (k !== field && current[k].trim().toLowerCase() === norm) {
        return `与「${HOTKEY_LABELS[k]}」快捷键重复，请换一个组合键`;
      }
    }
    const next = { ...current, [field]: value };
    if (field === "hotkey") setHotkey(value);
    else if (field === "iconHotkey") setIconHotkey(value);
    else if (field === "inputHotkey") setInputHotkey(value);
    else setScreenshotHotkey(value);
    await persistHotkeys(next);
    return null;
  };

  // 一键恢复默认快捷键并立即生效
  const resetHotkeys = async () => {
    if (loadFailed) return;
    setHotkey(DEFAULT_HOTKEYS.hotkey);
    setIconHotkey(DEFAULT_HOTKEYS.iconHotkey);
    setInputHotkey(DEFAULT_HOTKEYS.inputHotkey);
    setScreenshotHotkey(DEFAULT_HOTKEYS.screenshotHotkey);
    await persistHotkeys(DEFAULT_HOTKEYS);
  };

  const isDefaultHotkeys =
    hotkey === DEFAULT_HOTKEYS.hotkey &&
    iconHotkey === DEFAULT_HOTKEYS.iconHotkey &&
    inputHotkey === DEFAULT_HOTKEYS.inputHotkey &&
    screenshotHotkey === DEFAULT_HOTKEYS.screenshotHotkey;

  return {
    sources,
    hotkey, setHotkey, screenshotHotkey, setScreenshotHotkey,
    inputHotkey, setInputHotkey, iconHotkey, setIconHotkey,
    selectionDot, toggleSelectionDot,
    autostart, toggleAutostart,
    theme, setTheme, section, setSection,
    saveError, setSaveError, failedHotkeys, loadFailed, saved,
    toggleDeepl,
    updateHotkey,
    resetHotkeys,
    isDefaultHotkeys,
  };
}

export type ConfigForm = ReturnType<typeof useConfigForm>;
