import { useEffect, useMemo, useRef, useState } from "react";
import type { ConfigForm } from "../../../../hooks/useConfigForm";
import { getResolvedTheme, type Theme } from "../../../../lib/theme";
import {
  BASE_INK_TOKENS,
  BG_STYLES,
  MAX_BG_OPACITY,
  MIN_BG_OPACITY,
  PALETTE_PRESETS,
  applyAppearance,
  clampBgOpacity,
  isValidHexColor,
  normalizeHexColor,
  resolveAppearanceTokens,
  type AppearanceConfig,
  type BgStyle,
  type ResolvedTheme,
} from "../../../../lib/appearance";
import s from "../../index.module.css";
import a from "./index.module.css";

const THEME_OPTIONS: { id: Theme; label: string; desc: string }[] = [
  { id: "system", label: "跟随系统", desc: "自动适配" },
  { id: "light", label: "亮色", desc: "清爽纸面" },
  { id: "dark", label: "暗色", desc: "深灰护眼" },
];

function PreviewMiniCard({
  cfg,
  mode,
  title,
}: {
  cfg: AppearanceConfig;
  mode: ResolvedTheme;
  title: string;
}) {
  const tokens = useMemo(() => resolveAppearanceTokens(cfg, mode), [cfg, mode]);
  const ink = BASE_INK_TOKENS[mode];
  const border = mode === "dark" ? "#2F3238" : "#E6E8EC";

  return (
    <div className={a.previewCol}>
      <div className={a.previewLabel}>{title}</div>
      <div
        className={a.previewCard}
        style={{
          backgroundColor: tokens.paper,
          borderColor: border,
          color: ink.ink,
        }}
      >
        <div
          className={a.previewBgLayer}
          style={{
            backgroundImage: tokens.bgLayer,
            opacity: Number(tokens.bgOpacity) || 0,
          }}
        />
        <div className={a.previewHead}>
          <span className={a.previewBrand} style={{ color: ink.ink2 }}>
            Wordpeek
            <span
              className={a.previewBeta}
              style={{
                backgroundColor: tokens.accentWash,
                color: tokens.accent,
              }}
            >
              beta
            </span>
          </span>
          <span
            className={a.previewSource}
            style={{
              backgroundColor: tokens.wash,
              color: ink.ink3,
            }}
          >
            有道词典
          </span>
        </div>
        <div className={a.previewWord}>
          <span className={a.previewHeadword}>serendipity</span>
          <span className={a.previewPhonetic} style={{ color: ink.ink3 }}>
            /ˌserənˈdɪpəti/
          </span>
        </div>
        <div className={a.previewSense} style={{ color: ink.ink }}>
          <span className={a.previewPos} style={{ color: ink.ink3 }}>
            n.
          </span>
          意外发现珍奇事物的本领
        </div>
        <div className={a.previewChips}>
          <span
            className={a.previewTag}
            style={{
              borderColor: tokens.accentLine,
              color: tokens.accent,
              backgroundColor: tokens.accentWash,
            }}
          >
            CET6
          </span>
          <span
            className={a.previewBtn}
            style={{
              backgroundColor: tokens.accentSolid,
              color: tokens.onAccent,
            }}
          >
            查词
          </span>
        </div>
      </div>
    </div>
  );
}

/** 「外观」设置页：亮暗模式、6 套精选配色 + 自定义强调色、5 种背景风格 + 本地背景图与透明度、浅/深双卡实时预览、一键恢复默认 */
export default function AppearanceTab({ f }: { f: ConfigForm }) {
  const { appearance } = f;
  const [hexDraft, setHexDraft] = useState(appearance.custom_accent ?? "#2B5CFF");
  const [hexError, setHexError] = useState("");
  const [opacityDraft, setOpacityDraft] = useState(appearance.bg_opacity);
  const debounceRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (appearance.custom_accent) {
      setHexDraft(appearance.custom_accent);
    }
  }, [appearance.custom_accent]);

  useEffect(() => {
    setOpacityDraft(appearance.bg_opacity);
  }, [appearance.bg_opacity]);

  useEffect(() => {
    return () => {
      if (debounceRef.current !== undefined) clearTimeout(debounceRef.current);
    };
  }, []);

  const commitCustomHex = (raw: string) => {
    const trimmed = raw.trim();
    const withHash = trimmed.startsWith("#") ? trimmed : `#${trimmed}`;
    if (!isValidHexColor(withHash)) {
      setHexError("请输入 6 位十六进制色值，如 #2B5CFF");
      return;
    }
    const normalized = normalizeHexColor(withHash)!;
    setHexError("");
    setHexDraft(normalized);
    void f.updateAppearance({ palette: "custom", custom_accent: normalized });
  };

  const handleColorPicker = (hex: string) => {
    const normalized = normalizeHexColor(hex);
    if (!normalized) return;
    setHexError("");
    setHexDraft(normalized);
    applyAppearance(
      { ...appearance, palette: "custom", custom_accent: normalized },
      { mode: getResolvedTheme() }
    );
    if (debounceRef.current !== undefined) clearTimeout(debounceRef.current);
    debounceRef.current = window.setTimeout(() => {
      void f.updateAppearance({ palette: "custom", custom_accent: normalized });
    }, 100);
  };

  const handleBgStylePick = (styleId: BgStyle) => {
    if (f.loadFailed) return;
    void f.updateAppearance({ bg_style: styleId });
  };

  const handleOpacityInput = (pct: number) => {
    const next = clampBgOpacity(pct / 100);
    setOpacityDraft(next);
    applyAppearance({ ...appearance, bg_opacity: next }, { mode: getResolvedTheme() });
    if (debounceRef.current !== undefined) clearTimeout(debounceRef.current);
    debounceRef.current = window.setTimeout(() => {
      void f.updateAppearance({ bg_opacity: next });
    }, 80);
  };

  const previewConfig: AppearanceConfig = {
    ...appearance,
    bg_opacity: opacityDraft,
  };

  const colorPickerValue = normalizeHexColor(hexDraft) ?? appearance.custom_accent ?? "#2B5CFF";
  const showImagePanel = appearance.bg_style === "image" || Boolean(appearance.bg_image);
  const opacityPercent = Math.round(opacityDraft * 100);

  return (
    <>
      <div className={s.groupTitle}>主题模式</div>
      <div className={a.themeGrid} role="group" aria-label="主题模式">
        {THEME_OPTIONS.map((opt) => {
          const active = f.theme === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              className={a.themeCard + (active ? ` ${a.active}` : "")}
              aria-pressed={active}
              onClick={() => f.changeTheme(opt.id)}
            >
              <span className={a.themeCardTitle}>{opt.label}</span>
              <span className={a.themeCardDesc}>{opt.desc}</span>
            </button>
          );
        })}
      </div>

      <div className={s.groupTitle}>主题配色</div>
      <div className={s.accList}>
        <div className={a.paletteGrid} role="group" aria-label="精选配色预设">
          {PALETTE_PRESETS.map((preset) => {
            const active = appearance.palette === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                disabled={f.loadFailed}
                className={a.paletteCard + (active ? ` ${a.active}` : "")}
                aria-pressed={active}
                onClick={() => {
                  setHexError("");
                  void f.updateAppearance({ palette: preset.id });
                }}
              >
                <span className={a.swatchDot} style={{ backgroundColor: preset.swatch }} aria-hidden />
                <span className={a.paletteMeta}>
                  <span className={a.paletteName}>{preset.name}</span>
                  <span className={a.paletteHint}>{preset.hint}</span>
                </span>
              </button>
            );
          })}
        </div>

        <div className={a.customRow}>
          <div className={a.customHead}>
            <span className={a.customTitle}>自定义强调色</span>
            {appearance.palette === "custom" && <span className={a.customBadge}>已启用</span>}
          </div>
          <div className={a.customControls}>
            <label className={a.colorPickerWrap} title="点选自定义颜色">
              <input
                type="color"
                className={a.colorPicker}
                value={colorPickerValue}
                disabled={f.loadFailed}
                aria-label="自定义强调色取色器"
                onChange={(e) => handleColorPicker(e.target.value)}
              />
            </label>
            <input
              type="text"
              className={a.hexInput}
              value={hexDraft}
              maxLength={7}
              spellCheck={false}
              disabled={f.loadFailed}
              placeholder="#2B5CFF"
              aria-label="十六进制强调色"
              onChange={(e) => {
                setHexDraft(e.target.value);
                if (hexError) setHexError("");
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") commitCustomHex(hexDraft);
              }}
              onBlur={() => {
                if (hexDraft.trim() && hexDraft.trim().toUpperCase() !== appearance.custom_accent) {
                  if (isValidHexColor(hexDraft.trim())) commitCustomHex(hexDraft);
                }
              }}
            />
            <button
              type="button"
              className={s.updateBtn}
              disabled={f.loadFailed}
              onClick={() => commitCustomHex(hexDraft)}
            >
              应用
            </button>
          </div>
          {hexError && <div className={a.inlineError}>{hexError}</div>}
        </div>
      </div>

      <div className={`${s.groupTitle} ${a.sectionGap}`}>窗口背景</div>
      <div className={s.accList}>
        <div className={a.bgGrid} role="group" aria-label="背景风格">
          {BG_STYLES.map((st) => {
            const active = appearance.bg_style === st.id;
            return (
              <button
                key={st.id}
                type="button"
                disabled={f.loadFailed}
                className={a.bgCard + (active ? ` ${a.active}` : "")}
                aria-pressed={active}
                onClick={() => handleBgStylePick(st.id)}
              >
                <span className={`${a.bgThumb} ${a[`bgThumb_${st.id}`]}`} aria-hidden />
                <span className={a.bgMeta}>
                  <span className={a.bgName}>{st.name}</span>
                  <span className={a.bgDesc}>{st.desc}</span>
                </span>
              </button>
            );
          })}
        </div>

        {showImagePanel && (
          <div className={a.imagePanel}>
            <div className={a.imageRow}>
              <div className={a.imageThumbBox}>
                {appearance.bg_image ? (
                  <img src={appearance.bg_image} alt="自定义背景预览" className={a.imageThumb} />
                ) : (
                  <span className={a.imageEmpty}>未选图片</span>
                )}
              </div>
              <div className={a.imageActions}>
                <div className={a.imageBtnRow}>
                  <button
                    type="button"
                    className={s.updateBtn}
                    disabled={f.loadFailed || f.pickingBgImage}
                    onClick={() => void f.pickBgImage()}
                  >
                    {f.pickingBgImage ? "处理中…" : appearance.bg_image ? "更换图片" : "选择图片"}
                  </button>
                  <button
                    type="button"
                    className={s.updateBtn}
                    disabled={f.loadFailed || !appearance.bg_image}
                    onClick={() => void f.clearBgImage()}
                  >
                    清除图片
                  </button>
                </div>
                <div className={a.imageHint}>
                  支持 PNG / JPG / WebP，自动等比缩放至 1280px 内并本地保存
                </div>
              </div>
            </div>

            <label className={a.sliderRow}>
              <span className={a.sliderHead}>
                <span>背景图层不透明度</span>
                <span className={a.sliderVal}>{opacityPercent}%</span>
              </span>
              <input
                type="range"
                className={a.slider}
                min={Math.round(MIN_BG_OPACITY * 100)}
                max={Math.round(MAX_BG_OPACITY * 100)}
                step={1}
                value={opacityPercent}
                disabled={f.loadFailed}
                onChange={(e) => handleOpacityInput(Number(e.target.value))}
              />
            </label>
          </div>
        )}
      </div>

      <div className={`${s.groupTitle} ${a.sectionGap}`}>实时预览</div>
      <div className={a.previewGrid}>
        <PreviewMiniCard cfg={previewConfig} mode="light" title="浅色模式" />
        <PreviewMiniCard cfg={previewConfig} mode="dark" title="深色模式" />
      </div>

      <div className={s.hotkeyFooter}>
        <div className={s.hotkeyStatus}>
          {f.saveError ? (
            <span className={s.saveErrorInline}>{f.saveError}</span>
          ) : f.saved ? (
            <span className={s.savedTip}>外观已保存并即时生效</span>
          ) : (
            <span className={s.guideTip}>
              仅作用于翻译弹窗、输入窗与设置窗；划词小点与截图遮罩保持纯透明
            </span>
          )}
        </div>
        <button
          type="button"
          className={s.updateBtn}
          disabled={f.loadFailed || f.isDefaultAppearance}
          onClick={() => {
            setHexError("");
            void f.resetAppearanceConfig();
          }}
        >
          恢复默认
        </button>
      </div>
    </>
  );
}
