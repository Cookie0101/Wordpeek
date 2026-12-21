import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { saveLayoutPrefs, saveSettingsSection } from "../../lib/config";
import {
  DEFAULT_SETTINGS_NAV_WIDTH,
  SETTINGS_NAV_RANGE,
  clampNavWidth,
} from "../../lib/layout";
import { useConfigForm, type SettingsSection, IS_MAC } from "../../hooks/useConfigForm";
import { useWindowLayoutPersistence } from "../../hooks/useWindowLayoutPersistence";
import SplitHandle from "../SplitHandle";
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

const destinations: [SettingsSection, number, string][] = [
  ["translate", 0, "单词词典 在线 离线 缓存 有道 剑桥 欧路"],
  ["translate", 1, "句子翻译 长文 必应 小牛 DeepL DeepLX API Key 测试连接"],
  ["translate", 2, "本地词典 MDX 导入"],
  ["hotkey", 1, "常规 开机 自启动 自动启动 划词小点 轻提示"],
  ["hotkey", 0, "快捷键 输入 截图 OCR 热键"],
  ["appearance", 1, "窗口背景 图片 不透明度"],
  ["appearance", 2, "预设"],
  ["appearance", 0, "主题 配色 强调色 浅色 深色"],
  ["vocab", 1, "生词本 收藏 星标 Anki TSV 导出 标签"],
  ["vocab", 0, "查词历史 记录 清空"],
  ["glossary", 0, "术语 项目 导入"],
  ["about", 0, "更新 版本 反馈 GitHub 配置目录"],
];

/** 独立设置窗口：左侧菜单切换分组，用户手动关闭，不会被 blur 隐藏。
 *  各分组的内容在 components/ 下各 Tab，配置状态在 useConfigForm.ts */
export default function SettingsPage() {
  const f = useConfigForm();
  const { section, setSection } = f;
  const [search, setSearch] = useState("");
  const [jump, setJump] = useState<{ tab: number }>();
  const query = search.trim().toLowerCase();
  const match = (id: SettingsSection) => destinations.find(([section, , terms]) =>
    section === id && query && terms.toLowerCase().includes(query));
  const filtered = SECTIONS.filter(it => it.label.includes(query) || match(it.id));
  const open = (id: SettingsSection) => {
    if (query || section !== id) setJump({ tab: match(id)?.[1] ?? 0 });
    setSearch("");
    setSection(id);
    saveSettingsSection(id).catch(() => {});
  };
  const panel = useRef<HTMLDivElement>(null);
  const layoutRef = useRef<HTMLDivElement>(null);
  const [layoutWidth, setLayoutWidth] = useState(() => window.innerWidth);
  const [navWidth, setNavWidth] = useState(DEFAULT_SETTINGS_NAV_WIDTH);
  const navDragStartRef = useRef(DEFAULT_SETTINGS_NAV_WIDTH);
  const navLatestRef = useRef(DEFAULT_SETTINGS_NAV_WIDTH);

  useLayoutEffect(() => { panel.current?.scrollTo(0, 0); }, [section]);

  useEffect(() => {
    const el = layoutRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w && w > 0) setLayoutWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useWindowLayoutPersistence("settings", (cfg) => {
    const loaded = clampNavWidth(cfg.settings_nav_width, layoutRef.current?.clientWidth);
    navLatestRef.current = loaded;
    setNavWidth(loaded);
  });

  const effectiveNavWidth = clampNavWidth(navWidth, layoutWidth);
  const maxNavWidth = clampNavWidth(SETTINGS_NAV_RANGE.max, layoutWidth);
  const commitNavWidth = (next: number) => {
    const clamped = clampNavWidth(next, layoutRef.current?.clientWidth ?? layoutWidth);
    navLatestRef.current = clamped;
    setNavWidth(clamped);
    saveLayoutPrefs({ settings_nav_width: clamped }).catch(() => {});
  };

  return (
    <div className={s.layout} ref={layoutRef}>
      {/* macOS 自绘头部：与左侧菜单同色，Windows 下隐藏（原生标题栏还在） */}
      <div className="win-head" data-tauri-drag-region />
      <div
        className={s.nav}
        style={{ width: effectiveNavWidth, flexBasis: effectiveNavWidth }}
      >
        <input type="search" className={s.navSearch} value={search} aria-label="搜索设置"
          placeholder="搜索设置" onChange={e => setSearch(e.target.value)}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Escape") setSearch("");
            if (e.key === "Enter" && filtered.length) open(filtered[0].id);
          }} />
        {!filtered.length && <span className={s.noMatch}>无匹配项</span>}
        {filtered.map((it) => (
          <button
            key={it.id}
            aria-current={section === it.id ? "page" : undefined}
            type="button"
            className={s.navItem + (section === it.id ? " active" : "")}
            onClick={() => open(it.id)}
          >
            {it.label}
          </button>
        ))}
        {/* 主题留在菜单底部：三档图标直接切换，并与「外观」页实时双向同步 */}
        <ThemeIcons value={f.theme} onChange={f.changeTheme} />
      </div>

      <SplitHandle
        label="调整左侧导航栏宽度"
        variant="gutter"
        valueNow={effectiveNavWidth}
        valueMin={SETTINGS_NAV_RANGE.min}
        valueMax={maxNavWidth}
        onDragStart={() => {
          navDragStartRef.current = effectiveNavWidth;
        }}
        onDragDelta={(dx) => {
          const next = clampNavWidth(
            navDragStartRef.current + dx,
            layoutRef.current?.clientWidth ?? layoutWidth
          );
          navLatestRef.current = next;
          setNavWidth(next);
        }}
        onDragEnd={() => {
          saveLayoutPrefs({ settings_nav_width: navLatestRef.current }).catch(() => {});
        }}
        onStep={(dir) => commitNavWidth(effectiveNavWidth + dir * 12)}
        onReset={() => commitNavWidth(DEFAULT_SETTINGS_NAV_WIDTH)}
      />

      <div className={s.content}>
        <div className={s.card} ref={panel}>
          {section !== "appearance" && (
            <h2 className={s.pageTitle}>{SECTIONS.find(it => it.id === section)?.label}</h2>
          )}
          {section === "translate" && <TranslateTab f={f} jump={jump} />}
          {section === "hotkey" && <HotkeyTab f={f} jump={jump} />}
          {section === "vocab" && <VocabTab f={f} jump={jump} />}
          {section === "glossary" && <GlossaryTab />}
          {section === "appearance" && <AppearanceTab f={f} jump={jump} />}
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
