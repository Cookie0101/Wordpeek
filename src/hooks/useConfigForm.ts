import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { AppConfig, DictMode, DictSourceConfig, MdxDictConfig } from "../types";
import {
  saveSources,
  saveSettings,
  setSelectionDot as saveSelectionDot,
  getFailedHotkeys,
  getAutostart,
  setAutostart,
  pickMdxFile,
  saveMdxDicts,
  saveDictSources,
  getDictCacheStats,
  clearDictCache,
} from "../lib/config";
import type { Theme } from "../lib/theme";

const DEFAULT_DICT_SOURCES: DictSourceConfig[] = [
  { id: "youdao", mode: "offline_first" },
  { id: "cambridge", mode: "offline_first" },
  { id: "eudic", mode: "offline_first" },
];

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
  // 本地离线 .mdx 词典与内置在线/缓存词典配置
  const [mdxDicts, setMdxDicts] = useState<MdxDictConfig[]>([]);
  const [dictSources, setDictSources] = useState<DictSourceConfig[]>(DEFAULT_DICT_SOURCES);
  const [cacheStats, setCacheStats] = useState<Record<string, number>>({});
  const [importingMdx, setImportingMdx] = useState(false);
  const [dictNotice, setDictNotice] = useState("");
  const noticeTimerRef = useRef<number | undefined>(undefined);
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
          setMdxDicts(Array.isArray(cfg.mdx_dicts) ? cfg.mdx_dicts : []);
          setDictSources(
            Array.isArray(cfg.dict_sources) && cfg.dict_sources.length > 0
              ? cfg.dict_sources
              : DEFAULT_DICT_SOURCES
          );
          getDictCacheStats()
            .then((stats) => {
              if (!cancelled) setCacheStats(stats);
            })
            .catch(() => {});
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
      if (noticeTimerRef.current !== undefined) clearTimeout(noticeTimerRef.current);
    };
  }, []);

  const flashSaved = () => {
    setSaved(true);
    if (savedTimerRef.current !== undefined) clearTimeout(savedTimerRef.current);
    savedTimerRef.current = window.setTimeout(() => setSaved(false), 1800);
  };

  const flashNotice = (msg: string) => {
    setDictNotice(msg);
    if (noticeTimerRef.current !== undefined) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => setDictNotice(""), 2600);
  };

  const persistMdx = (next: MdxDictConfig[], notice?: string) => {
    if (loadFailed) return;
    const prev = mdxDicts;
    setMdxDicts(next);
    setSaveError("");
    saveMdxDicts(next)
      .then(() => {
        flashSaved();
        if (notice) flashNotice(notice);
      })
      .catch((e) => {
        setMdxDicts(prev);
        setSaveError(String(e));
      });
  };

  const importMdx = async () => {
    if (loadFailed || importingMdx) return;
    setImportingMdx(true);
    setSaveError("");
    try {
      const picked = await pickMdxFile();
      if (!picked) return;
      const normPath = picked.path.toLowerCase();
      const existsIdx = mdxDicts.findIndex((d) => d.path.toLowerCase() === normPath);
      if (existsIdx >= 0) {
        const next = mdxDicts.map((d, i) => (i === existsIdx ? { ...d, enabled: true } : d));
        persistMdx(next, `「${mdxDicts[existsIdx].name}」已在列表中，已设为启用`);
        return;
      }
      const next: MdxDictConfig[] = [
        ...mdxDicts,
        {
          id: `mdx-${Date.now()}`,
          name: picked.name,
          path: picked.path,
          enabled: true,
        },
      ];
      persistMdx(next, `已导入「${picked.name}」（${picked.count.toLocaleString()} 词条）`);
    } catch (err) {
      setSaveError(String(err));
    } finally {
      setImportingMdx(false);
    }
  };

  const renameMdx = (id: string, rawName: string) => {
    const trimmed = rawName.trim();
    const target = mdxDicts.find((d) => d.id === id);
    if (!target || !trimmed || trimmed === target.name) return;
    const next = mdxDicts.map((d) => (d.id === id ? { ...d, name: trimmed } : d));
    persistMdx(next, `已重命名为「${trimmed}」`);
  };

  const toggleMdx = (id: string, enabled: boolean) => {
    const next = mdxDicts.map((d) => (d.id === id ? { ...d, enabled } : d));
    persistMdx(next);
  };

  const moveMdx = (id: string, dir: -1 | 1) => {
    const idx = mdxDicts.findIndex((d) => d.id === id);
    const to = idx + dir;
    if (idx < 0 || to < 0 || to >= mdxDicts.length) return;
    const next = [...mdxDicts];
    [next[idx], next[to]] = [next[to], next[idx]];
    persistMdx(next);
  };

  const removeMdx = (id: string) => {
    const target = mdxDicts.find((d) => d.id === id);
    const next = mdxDicts.filter((d) => d.id !== id);
    persistMdx(next, target ? `已移除「${target.name}」` : undefined);
  };

  const persistDictSources = (next: DictSourceConfig[]) => {
    if (loadFailed) return;
    const prev = dictSources;
    setDictSources(next);
    setSaveError("");
    saveDictSources(next)
      .then(() => flashSaved())
      .catch((e) => {
        setDictSources(prev);
        setSaveError(String(e));
      });
  };

  const setDictMode = (id: string, mode: DictMode) => {
    const next = dictSources.map((d) => (d.id === id ? { ...d, mode } : d));
    persistDictSources(next);
  };

  const moveDictSource = (id: string, dir: -1 | 1) => {
    const idx = dictSources.findIndex((d) => d.id === id);
    const to = idx + dir;
    if (idx < 0 || to < 0 || to >= dictSources.length) return;
    const next = [...dictSources];
    [next[idx], next[to]] = [next[to], next[idx]];
    persistDictSources(next);
  };

  const clearCache = async (source: string) => {
    setSaveError("");
    try {
      await clearDictCache(source);
      const stats = await getDictCacheStats();
      setCacheStats(stats);
      flashNotice("已清空该词典的本地离线缓存");
    } catch (err) {
      setSaveError(String(err));
    }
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
    mdxDicts,
    dictSources,
    cacheStats,
    importingMdx,
    dictNotice,
    importMdx,
    renameMdx,
    toggleMdx,
    moveMdx,
    removeMdx,
    setDictMode,
    moveDictSource,
    clearCache,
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
