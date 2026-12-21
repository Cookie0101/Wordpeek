import { useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type {
  AppConfig,
  AppearanceConfig,
  CustomDeeplConfig,
  DictMode,
  DictSourceConfig,
  MdxDictConfig,
  NiutransConfig,
} from "../types";
import {
  saveHistoryEnabled,
  saveSentenceConfig,
  saveSettings,
  saveAppearance,
  pickBackgroundImage,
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
import { applyTheme, getResolvedTheme, syncCaptionColor, type Theme } from "../lib/theme";
import {
  applyAppearance,
  DEFAULT_APPEARANCE,
  isDefaultAppearance,
  normalizeAppearance,
} from "../lib/appearance";

const DEFAULT_DICT_SOURCES: DictSourceConfig[] = [
  { id: "youdao", mode: "offline_first" },
  { id: "cambridge", mode: "offline_first" },
  { id: "eudic", mode: "offline_first" },
];

const DEFAULT_NIUTRANS: NiutransConfig = { api_key: "", enabled: false };

function makeId(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
}

function normalizeSentenceOrder(
  raw: string[] | undefined,
  customs: CustomDeeplConfig[]
): string[] {
  const validCustoms = customs.map((c) => `custom:${c.id}`);
  const validSet = new Set(["niutrans", "deepl", ...validCustoms]);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const id of raw ?? []) {
    if (validSet.has(id) && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  for (const id of [...validCustoms, "niutrans", "deepl"]) {
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

export type SettingsSection = "translate" | "hotkey" | "vocab" | "glossary" | "appearance" | "perm" | "about";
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
  const [sentenceOrder, setSentenceOrder] = useState<string[]>(["niutrans", "deepl"]);
  const [niutrans, setNiutrans] = useState<NiutransConfig>(DEFAULT_NIUTRANS);
  const [customDeepls, setCustomDeepls] = useState<CustomDeeplConfig[]>([]);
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
  const [historyEnabled, setHistoryEnabledState] = useState(true);
  const [autostart, setAutostartState] = useState(false);
  const [theme, setTheme] = useState<Theme>("system");
  const [appearance, setAppearance] = useState<AppearanceConfig>(DEFAULT_APPEARANCE);
  const [savingAppearance, setSavingAppearance] = useState(false);
  const visual = useRef({ theme, appearance });
  const persistedVisual = useRef<typeof visual.current | null>(null);
  const writing = useRef<Promise<void> | null>(null);
  const [pickingBgImage, setPickingBgImage] = useState(false);
  // 一级菜单：上次停留的页面（老配置里可能存着已删掉的 shot/other，按白名单回落）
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
          const loadedCustoms = Array.isArray(cfg.custom_deepls) ? cfg.custom_deepls : [];
          setCustomDeepls(loadedCustoms);
          setNiutrans(cfg.niutrans ?? DEFAULT_NIUTRANS);
          setSentenceOrder(normalizeSentenceOrder(cfg.sentence_order, loadedCustoms));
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
          setHistoryEnabledState(cfg.history_enabled ?? true);
          setTheme(cfg.theme ?? "system");
          const loaded = normalizeAppearance(cfg.appearance);
          setAppearance(loaded);
          persistedVisual.current = visual.current = { theme: cfg.theme ?? "system", appearance: loaded };
          const sec = cfg.settings_section;
          if (
            sec === "translate" ||
            sec === "hotkey" ||
            sec === "vocab" ||
            sec === "glossary" ||
            sec === "appearance" ||
            sec === "about" ||
            (sec === "perm" && IS_MAC)
          ) {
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

    // 关闭时等待最后一帧外观写入落盘，切换设置子页不会卸载本 hook。
    // Tauri v2 注册 onCloseRequested 后会自动在回调结束后调 destroy()，无需 preventDefault 再递归 close()；
    // 加重入标记和 2s 超时兜底，确保连点关闭或写盘异常时绝不卡死关窗。
    const win = getCurrentWindow();
    let closingNow = false;
    let unlistenClose: (() => void) | undefined;
    win.onCloseRequested(async (event) => {
      if (cancelled) return;
      if (closingNow) {
        event.preventDefault();
        return;
      }
      closingNow = true;
      const pending = writing.current;
      if (pending) {
        await Promise.race([
          pending.catch(() => {}),
          new Promise<void>((resolve) => window.setTimeout(resolve, 2000)),
        ]);
      }
    }).then((off) => {
      if (cancelled) off();
      else unlistenClose = off;
    }).catch(() => {});

    // 设置窗常驻打开期间在外部划词后，切回设置页自动刷新各词典缓存词条数
    const onFocus = () => {
      getDictCacheStats()
        .then((stats) => {
          if (!cancelled) setCacheStats(stats);
        })
        .catch(() => {});
    };
    window.addEventListener("focus", onFocus);

    return () => {
      cancelled = true;
      unlistenDot?.();
      unlistenClose?.();
      window.removeEventListener("focus", onFocus);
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
          id: makeId("mdx"),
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

  const moveMdx = (id: string, dir: number) => {
    const idx = mdxDicts.findIndex((d) => d.id === id);
    const to = idx + dir;
    if (idx < 0 || to < 0 || to >= mdxDicts.length) return;
    const next = [...mdxDicts];
    next.splice(to, 0, ...next.splice(idx, 1));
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

  const moveDictSource = (id: string, dir: number) => {
    const idx = dictSources.findIndex((d) => d.id === id);
    const to = idx + dir;
    if (idx < 0 || to < 0 || to >= dictSources.length) return;
    const next = [...dictSources];
    next.splice(to, 0, ...next.splice(idx, 1));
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

  const persistSentence = (
    nextSources: string[],
    nextOrder: string[],
    nextNiutrans: NiutransConfig,
    nextCustoms: CustomDeeplConfig[],
    notice?: string
  ) => {
    if (loadFailed) return Promise.resolve(false);
    const prev = { sources, sentenceOrder, niutrans, customDeepls };
    const normOrder = normalizeSentenceOrder(nextOrder, nextCustoms);
    setSources(nextSources);
    setSentenceOrder(normOrder);
    setNiutrans(nextNiutrans);
    setCustomDeepls(nextCustoms);
    setSaveError("");
    return saveSentenceConfig({
      sources: nextSources,
      sentenceOrder: normOrder,
      niutrans: nextNiutrans,
      customDeepls: nextCustoms,
    })
      .then(() => {
        flashSaved();
        if (notice) flashNotice(notice);
        return true;
      })
      .catch((e) => {
        setSources(prev.sources);
        setSentenceOrder(prev.sentenceOrder);
        setNiutrans(prev.niutrans);
        setCustomDeepls(prev.customDeepls);
        setSaveError(String(e));
        return false;
      });
  };

  // DeepL 免费源开关：勾上 = DeepL 进入句子链；取消 = 跳过免费 DeepL（必应仍在链尾兜底）
  const toggleDeepl = (on: boolean) => {
    const next = [on ? "deepl" : "bing"];
    void persistSentence(next, sentenceOrder, niutrans, customDeepls);
  };

  const updateNiutrans = (next: NiutransConfig, notice?: string) => {
    return persistSentence(sources, sentenceOrder, next, customDeepls, notice);
  };

  const addCustomDeepl = (): string | null => {
    if (loadFailed) return null;
    const id = makeId("deeplx");
    const idx = customDeepls.length + 1;
    const item: CustomDeeplConfig = {
      id,
      name: idx === 1 ? "自建 DeepL" : `自建 DeepL ${idx}`,
      endpoint: "",
      token: "",
      enabled: false,
    };
    const nextCustoms = [...customDeepls, item];
    const nextOrder = [`custom:${id}`, ...sentenceOrder];
    void persistSentence(sources, nextOrder, niutrans, nextCustoms);
    return id;
  };

  const updateCustomDeepl = (item: CustomDeeplConfig, notice?: string) => {
    const nextCustoms = customDeepls.map((c) => (c.id === item.id ? item : c));
    return persistSentence(sources, sentenceOrder, niutrans, nextCustoms, notice);
  };

  const removeCustomDeepl = (id: string) => {
    const target = customDeepls.find((c) => c.id === id);
    const nextCustoms = customDeepls.filter((c) => c.id !== id);
    const nextOrder = sentenceOrder.filter((k) => k !== `custom:${id}`);
    void persistSentence(
      sources,
      nextOrder,
      niutrans,
      nextCustoms,
      target ? `已移除「${target.name}」` : undefined
    );
  };

  const moveSentenceSource = (key: string, dir: number) => {
    const idx = sentenceOrder.indexOf(key);
    const to = idx + dir;
    if (idx < 0 || to < 0 || to >= sentenceOrder.length) return;
    const nextOrder = [...sentenceOrder];
    nextOrder.splice(to, 0, ...nextOrder.splice(idx, 1));
    void persistSentence(sources, nextOrder, niutrans, customDeepls);
  };

  // 划词轻提示开关：即时落盘并同步托盘
  const toggleSelectionDot = (on: boolean) => {
    setSelectionDotState(on);
    saveSelectionDot(on).catch((e) => setSaveError(String(e)));
  };

  // 本地查词历史记录开关：即时落盘，关闭后不影响生词本增删查改
  const toggleHistoryEnabled = (on: boolean) => {
    if (loadFailed) return;
    const prev = historyEnabled;
    setHistoryEnabledState(on);
    setSaveError("");
    saveHistoryEnabled(on)
      .then(() => flashSaved())
      .catch((e) => {
        setHistoryEnabledState(prev);
        setSaveError(String(e));
      });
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

  const showVisual = (next: typeof visual.current) => {
    const changedTheme = visual.current.theme !== next.theme;
    visual.current = next;
    setTheme(next.theme);
    setAppearance(next.appearance);
    if (changedTheme) applyTheme(next.theme);
    applyAppearance(next.appearance, { mode: getResolvedTheme(), onSyncCaption: syncCaptionColor });
  };

  // 第一笔立即保存。写入期间只保留最新完整快照，避免旧回包覆盖预览。
  const updateAppearance = (patch: Partial<AppearanceConfig>, mode = visual.current.theme) => {
    if (loadFailed || !persistedVisual.current) return;
    showVisual({ theme: mode, appearance: normalizeAppearance({ ...visual.current.appearance, ...patch }) });
    setSaveError("");
    if (writing.current) return writing.current;
    setSavingAppearance(true);
    writing.current = Promise.resolve().then(async () => {
      try {
        while (visual.current !== persistedVisual.current) {
          const snapshot = visual.current;
          try {
            const saved = await saveAppearance(snapshot.appearance, snapshot.theme);
            persistedVisual.current = { theme: snapshot.theme, appearance: normalizeAppearance(saved) };
            if (snapshot === visual.current) {
              showVisual(persistedVisual.current);
              flashSaved();
            }
          } catch (err) {
            if (snapshot === visual.current) {
              showVisual(persistedVisual.current!);
              setSaveError(String(err));
            }
          }
        }
      } finally {
        writing.current = null;
        setSavingAppearance(false);
      }
    });
    return writing.current;
  };

  const changeTheme = (mode: Theme) => { void updateAppearance({}, mode); };

  const pickBgImage = async () => {
    if (loadFailed || pickingBgImage) return;
    setPickingBgImage(true);
    setSaveError("");
    try {
      const dataUrl = await pickBackgroundImage();
      if (!dataUrl) return;
      await updateAppearance({ bg_style: "image", bg_image: dataUrl });
    } catch (err) {
      setSaveError(String(err));
    } finally {
      setPickingBgImage(false);
    }
  };

  const clearBgImage = async () => {
    if (loadFailed) return;
    const nextStyle = appearance.bg_style === "image" ? "solid" : appearance.bg_style;
    await updateAppearance({ bg_style: nextStyle, bg_image: null });
  };

  const resetAppearanceConfig = () => updateAppearance(DEFAULT_APPEARANCE, "system");

  const isDefaultAppearanceState = isDefaultAppearance(appearance) && theme === "system";

  return {
    sources,
    sentenceOrder,
    niutrans,
    customDeepls,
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
    updateNiutrans,
    addCustomDeepl,
    updateCustomDeepl,
    removeCustomDeepl,
    moveSentenceSource,
    hotkey, setHotkey, screenshotHotkey, setScreenshotHotkey,
    inputHotkey, setInputHotkey, iconHotkey, setIconHotkey,
    selectionDot, toggleSelectionDot,
    historyEnabled, toggleHistoryEnabled,
    autostart, toggleAutostart,
    theme, setTheme, changeTheme,
    appearance, pickingBgImage, savingAppearance,
    updateAppearance, pickBgImage, clearBgImage, resetAppearanceConfig,
    isDefaultAppearance: isDefaultAppearanceState,
    section, setSection,
    saveError, setSaveError, failedHotkeys, loadFailed, saved,
    toggleDeepl,
    updateHotkey,
    resetHotkeys,
    isDefaultHotkeys,
  };
}

export type ConfigForm = ReturnType<typeof useConfigForm>;
