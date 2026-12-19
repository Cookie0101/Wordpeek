import { invoke } from "@tauri-apps/api/core";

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

/** 设置窗口当前一级菜单：切页即落盘，重开设置窗口时回到上次页 */
export function saveSettingsSection(section: string) {
  return invoke("save_settings_section", { section });
}

/** 外观主题（外观 tab）：system | light | dark */
export function saveTheme(theme: "system" | "light" | "dark") {
  return invoke("save_theme", { theme });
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
