import { invoke } from "@tauri-apps/api/core";
import type {
  AppearanceConfig,
  CustomDeeplConfig,
  DictSourceConfig,
  MdxDictConfig,
  NiutransConfig,
  PickedMdx,
} from "../types";

/** 各设置模块独立落盘：每处只写自己的字段，互不覆盖（后端按模块合成写盘） */

/** 翻译源：句子源 deepl/bing 勾选（翻译源 tab）；有道词典单词用，内置必用 */
export function saveSources(sources: string[]) {
  return invoke("save_sources", { sources });
}

/** 快捷键（快捷键 tab 的「保存」按钮）；注意 Tauri 参数是 camelCase。
 *  ocrLang 已无 UI，固定传 "auto"：后端 save_settings 仍要求该参数 */
export function saveSettings(fields: {
  hotkey: string;
  screenshotHotkey: string;
  inputHotkey: string;
  iconHotkey: string;
  ocrLang: string;
}) {
  return invoke("save_settings", fields);
}

/** 弹窗宽度（用户拖拽后防抖落盘，重启恢复）；高度自适应不存 */
export function savePopupWidth(width: number) {
  return invoke("save_popup_width", { width });
}

/** 窗口与分栏布局偏好增量持久化（只写传入的字段，互不覆盖） */
export function saveLayoutPrefs(patch: {
  popup_width?: number;
  shot_width?: number;
  input_window?: { width: number; height: number; maximized: boolean };
  settings_window?: { width: number; height: number; maximized: boolean };
  settings_nav_width?: number;
  input_split_ratio?: number;
}) {
  return invoke("save_layout_prefs", { patch });
}

/** 设置窗口当前一级菜单：切页即落盘，重开设置窗口时回到上次页 */
export function saveSettingsSection(section: string) {
  return invoke("save_settings_section", { section });
}

/** 外观主题（外观 tab）：system | light | dark */
export function saveTheme(theme: "system" | "light" | "dark") {
  return invoke("save_theme", { theme });
}

/** 开关本地查词历史记录（关闭后不写入新历史，生词本仍可正常使用） */
export function saveHistoryEnabled(enabled: boolean) {
  return invoke("save_history_enabled", { enabled });
}

/** 保存外观配色与窗口背景配置，后端校验落盘并广播 appearance-changed */
export function saveAppearance(appearance: AppearanceConfig, theme: "system" | "light" | "dark") {
  return invoke<AppearanceConfig>("save_appearance", { appearance, theme });
}

/** 一键恢复默认外观配色与背景，后端落盘并广播 appearance-changed */
export function resetAppearance() {
  return invoke<AppearanceConfig>("reset_appearance");
}

/** 弹出系统文件选择器选取背景图片，后端等比缩放并编码为安全 PNG data URL */
export function pickBackgroundImage() {
  return invoke<string | null>("pick_background_image");
}

/** 设置页直接开关划词轻提示（同步托盘与小点显隐） */
export function setSelectionDot(enabled: boolean) {
  return invoke("set_selection_dot", { enabled });
}

/** 获取最近一次注册失败的快捷键列表（可能被其他程序占用） */
export function getFailedHotkeys() {
  return invoke<string[]>("get_failed_hotkeys");
}

/** 录制快捷键前临时暂停全局热键，避免按到现有热键触发功能 */
export function pauseHotkeys() {
  return invoke("pause_hotkeys");
}

/** 取消录制或离开录制态时恢复当前配置的全局热键 */
export function resumeHotkeys() {
  return invoke("resume_hotkeys");
}

/** 查询当前是否已开启开机自启（Windows 读注册表 Run，macOS 查 LaunchAgent） */
export function getAutostart() {
  return invoke<boolean>("get_autostart");
}

/** 开启或关闭开机自启，返回生效后的真实状态 */
export function setAutostart(enabled: boolean) {
  return invoke<boolean>("set_autostart", { enabled });
}

/** 弹出系统文件选择器导入本地 .mdx 词典，返回路径、默认名称与词条数 */
export function pickMdxFile() {
  return invoke<PickedMdx | null>("pick_mdx_file");
}

/** 保存本地离线 .mdx 词典列表（含重命名、开关、排序、删除） */
export function saveMdxDicts(dicts: MdxDictConfig[]) {
  return invoke("save_mdx_dicts", { dicts });
}

/** 保存在线 / 离线缓存词典源顺序与模式（有道 / 剑桥 / 欧路） */
export function saveDictSources(dictSources: DictSourceConfig[]) {
  return invoke("save_dict_sources", { dictSources });
}

/** 查询内置在线词典各自已缓存的本地词条数量 */
export function getDictCacheStats() {
  return invoke<Record<string, number>>("get_dict_cache_stats");
}

/** 清空指定内置词典的本地离线缓存 */
export function clearDictCache(source: string) {
  return invoke("clear_dict_cache", { source });
}

/** 保存句子翻译完整配置（DeepL 免费开关、优先级顺序、小牛翻译、自建 DeepL/DeepLX 列表） */
export function saveSentenceConfig(payload: {
  sources: string[];
  sentenceOrder: string[];
  niutrans: NiutransConfig;
  customDeepls: CustomDeeplConfig[];
}) {
  return invoke("save_sentence_config", payload);
}

/** 测试小牛翻译 API Key 连通性 */
export function testNiutrans(apiKey: string) {
  return invoke<string>("test_niutrans", { apiKey });
}

/** 测试自建 DeepL / DeepLX 端点连通性 */
export function testCustomDeepl(endpoint: string, token: string) {
  return invoke<string>("test_custom_deepl", { endpoint, token });
}
