import { useEffect, useLayoutEffect, useRef } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { saveSettingsSection } from "../../lib/config";
import { useConfigForm, type SettingsSection, IS_MAC } from "../../hooks/useConfigForm";
import TranslateTab from "./components/TranslateTab";
import HotkeyTab from "./components/HotkeyTab";
import VocabTab from "./components/VocabTab";
import GlossaryTab from "./components/GlossaryTab";
import AppearanceTab from "./components/AppearanceTab";
import ThemeIcons from "./components/ThemeIcons";
import PermTab from "./components/PermTab";
import AboutTab from "./components/AboutTab";
import s from "./index.module.css";

const SECTIONS: { id: SettingsSection; label: string }[] = [
  { id: "translate", label: "翻译源" },
  { id: "hotkey", label: "常规与快捷键" },
  { id: "vocab", label: "历史与生词" },
  { id: "glossary", label: "术语表" },
  { id: "appearance", label: "外观" },
  ...(IS_MAC ? [{ id: "perm" as const, label: "系统权限" }] : []),
  { id: "about", label: "关于" },
];

/** 独立设置窗口：左侧菜单切换分组，用户手动关闭，不会被 blur 隐藏。
 *  各分组的内容在 components/ 下各 Tab，配置状态在 useConfigForm.ts */
export default function SettingsPage() {
  const f = useConfigForm();
  const { section, setSection } = f;
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { panel.current?.scrollTo(0, 0); }, [section]);

  // 窗口由 Rust 按需创建为隐藏态（open_settings），内容挂好了再自己显示，避免先白屏
  useEffect(() => {
    const win = getCurrentWindow();
    win.show().catch(() => {});
    win.setFocus().catch(() => {});
  }, []);

  return (
    <div className={s.layout}>
      {/* macOS 自绘头部：与左侧菜单同色，Windows 下隐藏（原生标题栏还在） */}
      <div className="win-head" data-tauri-drag-region />
      <div className={s.nav}>
        {SECTIONS.map((it) => (
          <button
            key={it.id}
            aria-current={section === it.id ? "page" : undefined}
            type="button"
            className={s.navItem + (section === it.id ? " active" : "")}
            onClick={() => {
              setSection(it.id);
              // 记住一级菜单：设置窗口已改为关掉即销毁，重开要回到这页
              saveSettingsSection(it.id).catch(() => {});
            }}
          >
            {it.label}
          </button>
        ))}
        {/* 主题留在菜单底部：三档图标直接切换，并与「外观」页实时双向同步 */}
        <ThemeIcons value={f.theme} onChange={f.changeTheme} />
      </div>

      <div className={s.content}>
        <div className={s.card} ref={panel}>
          {section !== "appearance" && (
            <h2 className={s.pageTitle}>{SECTIONS.find(it => it.id === section)?.label}</h2>
          )}
          {section === "translate" && <TranslateTab f={f} />}
          {section === "hotkey" && <HotkeyTab f={f} />}
          {section === "vocab" && <VocabTab f={f} />}
          {section === "glossary" && <GlossaryTab />}
          {section === "appearance" && <AppearanceTab f={f} />}
          {section === "perm" && IS_MAC && <PermTab />}
          {/* 常驻不卸载：切 tab 回来时更新检查/下载进度仍在（下载中切走再回来不重置） */}
          <div hidden={section !== "about"}>
            <AboutTab />
          </div>
        </div>
      </div>
    </div>
  );
}
