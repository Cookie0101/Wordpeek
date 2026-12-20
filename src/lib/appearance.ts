/** 外观配色与窗口背景引擎：
 *  - 保持浅/深两套高对比度 token 体系（WCAG AA ≥ 4.5:1）
 *  - 为 6 套精选预设及任意自定义 #RRGGBB 强调色生成完整语义变量与柔和背景层
 *  - 统一通过 isTransparentOverlayPage 严格豁免 icon / screenshot / hud 透明浮层窗口
 *  - 纯模块无顶层 DOM / Tauri 副作用，供前端运行与 Node 自动化单测共用 */

import type { AppearanceConfig, BgStyle, PaletteId } from "../types";

export type { AppearanceConfig, BgStyle, PaletteId };
export type ResolvedTheme = "light" | "dark";

export const TRANSPARENT_OVERLAY_PAGES = ["icon", "screenshot", "hud"] as const;

/** 统一判定当前 URL ?page= 是否属于无边框透明浮层窗口（严禁写入非透明背景或 color-scheme: dark） */
export function isTransparentOverlayPage(page: string | null | undefined): boolean {
  return page === "icon" || page === "screenshot" || page === "hud";
}

export const MIN_BG_OPACITY = 0.05;
export const MAX_BG_OPACITY = 0.45;
export const DEFAULT_BG_OPACITY = 0.16;

export const DEFAULT_APPEARANCE: AppearanceConfig = {
  palette: "default",
  custom_accent: null,
  bg_style: "solid",
  bg_image: null,
  bg_opacity: DEFAULT_BG_OPACITY,
};

/** localStorage 轻量外观缓存键（仅存调色板与背景风格元数据，不存大体积背景图 base64） */
export const APPEARANCE_CACHE_KEY = "wordpeek-appearance";
/** localStorage 预计算浅/深首屏变量缓存键，供 index.html 内联脚本消除常规窗口首屏闪烁 */
export const APPEARANCE_VARS_CACHE_KEY = "wordpeek-appearance-vars";

/** 由外观系统接管的全部 CSS 自定义属性，恢复默认或遇透明浮层时一键清空 */
export const APPEARANCE_CSS_VARS = [
  "--accent",
  "--accent-solid",
  "--on-accent",
  "--accent-wash",
  "--accent-line",
  "--paper",
  "--paper-raised",
  "--wash",
  "--wash-hover",
  "--app-bg-layer",
  "--app-bg-opacity",
] as const;

export interface AccentScale {
  accent: string;
  accentSolid: string;
  onAccent: string;
  accentWash: string;
  accentLine: string;
}

export interface PalettePreset {
  id: Exclude<PaletteId, "custom">;
  name: string;
  hint: string;
  swatch: string;
  light: AccentScale;
  dark: AccentScale;
}

export const PALETTE_PRESETS: readonly PalettePreset[] = [
  {
    id: "default",
    name: "靛蓝",
    hint: "默认冷调",
    swatch: "#2B5CFF",
    light: {
      accent: "#2B5CFF",
      accentSolid: "#2B5CFF",
      onAccent: "#FFFFFF",
      accentWash: "#EEF2FF",
      accentLine: "#C9D5FF",
    },
    dark: {
      accent: "#8AA4FF",
      accentSolid: "#3A5FE0",
      onAccent: "#FFFFFF",
      accentWash: "#1B2340",
      accentLine: "#34406B",
    },
  },
  {
    id: "vscode",
    name: "冷蓝",
    hint: "编辑器蓝",
    swatch: "#005FB8",
    light: {
      accent: "#005FB8",
      accentSolid: "#005FB8",
      onAccent: "#FFFFFF",
      accentWash: "#E8F1FB",
      accentLine: "#B8D4F2",
    },
    dark: {
      accent: "#58A6FF",
      accentSolid: "#1463C9",
      onAccent: "#FFFFFF",
      accentWash: "#152840",
      accentLine: "#2C4D75",
    },
  },
  {
    id: "emerald",
    name: "松青",
    hint: "沉静绿调",
    swatch: "#0F766E",
    light: {
      accent: "#0F766E",
      accentSolid: "#0F766E",
      onAccent: "#FFFFFF",
      accentWash: "#E8F6F4",
      accentLine: "#B0DDD7",
    },
    dark: {
      accent: "#5EEAD4",
      accentSolid: "#0E7A72",
      onAccent: "#FFFFFF",
      accentWash: "#132E2D",
      accentLine: "#255451",
    },
  },
  {
    id: "amber",
    name: "暖琥珀",
    hint: "书页暖调",
    swatch: "#B45309",
    light: {
      accent: "#A14A07",
      accentSolid: "#A14A07",
      onAccent: "#FFFFFF",
      accentWash: "#FDF3E7",
      accentLine: "#ECCAA0",
    },
    dark: {
      accent: "#F5B84C",
      accentSolid: "#A85200",
      onAccent: "#FFFFFF",
      accentWash: "#312314",
      accentLine: "#5B4122",
    },
  },
  {
    id: "rose",
    name: "绯红",
    hint: "朱砂点缀",
    swatch: "#BE185D",
    light: {
      accent: "#BE185D",
      accentSolid: "#BE185D",
      onAccent: "#FFFFFF",
      accentWash: "#FCECF3",
      accentLine: "#EEB8D0",
    },
    dark: {
      accent: "#FF94BD",
      accentSolid: "#C21D61",
      onAccent: "#FFFFFF",
      accentWash: "#351B28",
      accentLine: "#612E47",
    },
  },
  {
    id: "violet",
    name: "紫罗兰",
    hint: "深紫书韵",
    swatch: "#6D28D9",
    light: {
      accent: "#6D28D9",
      accentSolid: "#6D28D9",
      onAccent: "#FFFFFF",
      accentWash: "#F2ECFE",
      accentLine: "#D1BDF8",
    },
    dark: {
      accent: "#BC9AFF",
      accentSolid: "#6B38DA",
      onAccent: "#FFFFFF",
      accentWash: "#251C3B",
      accentLine: "#473670",
    },
  },
];

export const BG_STYLES: readonly { id: BgStyle; name: string; desc: string }[] = [
  { id: "solid", name: "默认纯色", desc: "经典干净纸面" },
  { id: "paper", name: "护眼暖纸", desc: "柔和微暖底色" },
  { id: "mist", name: "柔雾渐变", desc: "淡雅主题光晕" },
  { id: "tint", name: "主题微染", desc: "随配色轻染色调" },
  { id: "image", name: "自定义图片", desc: "本地背景图叠加" },
];

/** 基准文字颜色（与 global.css 一致，供对比度校核） */
export const BASE_INK_TOKENS = {
  light: { ink: "#17181C", ink2: "#5B6069", ink3: "#676C75" },
  dark: { ink: "#E7E8EC", ink2: "#A6AAB3", ink3: "#8D929C" },
} as const;

interface SurfaceTokens {
  paper: string;
  paperRaised: string;
  wash: string;
  washHover: string;
}

const BASE_SURFACES: Record<ResolvedTheme, SurfaceTokens> = {
  light: {
    paper: "#FFFFFF",
    paperRaised: "#FFFFFF",
    wash: "#F5F6F8",
    washHover: "#ECEEF2",
  },
  dark: {
    paper: "#1C1D21",
    paperRaised: "#26272C",
    wash: "#141519",
    washHover: "#22242A",
  },
};

export interface AppearanceTokens extends AccentScale, SurfaceTokens {
  bgLayer: string;
  bgOpacity: string;
}

const VALID_PALETTE_IDS = new Set<string>([
  "default",
  "vscode",
  "emerald",
  "amber",
  "rose",
  "violet",
  "custom",
]);
const VALID_BG_STYLES = new Set<string>(["solid", "paper", "mist", "tint", "image"]);
const SAFE_DATA_IMAGE_RE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export function isValidHexColor(raw: string): boolean {
  return HEX_COLOR_RE.test(raw);
}

export function normalizeHexColor(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!HEX_COLOR_RE.test(trimmed)) return null;
  return trimmed.toUpperCase();
}

export function isSafeBgImageUrl(raw: string | null | undefined): raw is string {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 4 * 1024 * 1024) {
    return false;
  }
  return SAFE_DATA_IMAGE_RE.test(raw);
}

export function clampBgOpacity(v: number): number {
  if (!Number.isFinite(v)) return DEFAULT_BG_OPACITY;
  const clamped = Math.min(MAX_BG_OPACITY, Math.max(MIN_BG_OPACITY, v));
  return Math.round(clamped * 100) / 100;
}

export function normalizeAppearance(raw?: Partial<AppearanceConfig> | null): AppearanceConfig {
  const paletteRaw = typeof raw?.palette === "string" && VALID_PALETTE_IDS.has(raw.palette)
    ? (raw.palette as PaletteId)
    : "default";
  const customAccent = normalizeHexColor(raw?.custom_accent);
  const palette: PaletteId = paletteRaw === "custom" && !customAccent ? "default" : paletteRaw;
  const bgStyle: BgStyle =
    typeof raw?.bg_style === "string" && VALID_BG_STYLES.has(raw.bg_style)
      ? (raw.bg_style as BgStyle)
      : "solid";
  const bgImage = isSafeBgImageUrl(raw?.bg_image) ? raw.bg_image : null;
  const bgOpacity = clampBgOpacity(typeof raw?.bg_opacity === "number" ? raw.bg_opacity : DEFAULT_BG_OPACITY);
  return {
    palette,
    custom_accent: customAccent,
    bg_style: bgStyle,
    bg_image: bgImage,
    bg_opacity: bgOpacity,
  };
}

export function isDefaultAppearance(cfg: AppearanceConfig): boolean {
  return (
    cfg.palette === "default" &&
    !cfg.custom_accent &&
    cfg.bg_style === "solid" &&
    !cfg.bg_image &&
    Math.abs(cfg.bg_opacity - DEFAULT_BG_OPACITY) < 0.005
  );
}

// ===== sRGB / HSL 与 WCAG 2.1 对比度计算 =====

type Rgb = [number, number, number];

function hexToRgb(hex: string): Rgb {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToHex([r, g, b]: Rgb): string {
  const clamp = (x: number) => Math.max(0, Math.min(255, Math.round(x)));
  return (
    "#" +
    [clamp(r), clamp(g), clamp(b)]
      .map((v) => v.toString(16).padStart(2, "0"))
      .join("")
      .toUpperCase()
  );
}

function rgbToHsl([r, g, b]: Rgb): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return [h * 60, s, l];
}

function hslToRgb(h: number, s: number, l: number): Rgb {
  const hue = ((h % 360) + 360) % 360;
  const sat = Math.max(0, Math.min(1, s));
  const lig = Math.max(0, Math.min(1, l));
  const c = (1 - Math.abs(2 * lig - 1)) * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = lig - c / 2;
  let rp = 0;
  let gp = 0;
  let bp = 0;
  if (hue < 60) [rp, gp, bp] = [c, x, 0];
  else if (hue < 120) [rp, gp, bp] = [x, c, 0];
  else if (hue < 180) [rp, gp, bp] = [0, c, x];
  else if (hue < 240) [rp, gp, bp] = [0, x, c];
  else if (hue < 300) [rp, gp, bp] = [x, 0, c];
  else [rp, gp, bp] = [c, 0, x];
  return [(rp + m) * 255, (gp + m) * 255, (bp + m) * 255];
}

function mixHex(baseHex: string, targetHex: string, weight: number): string {
  const a = hexToRgb(baseHex);
  const b = hexToRgb(targetHex);
  const w = Math.max(0, Math.min(1, weight));
  return rgbToHex([
    a[0] + (b[0] - a[0]) * w,
    a[1] + (b[1] - a[1]) * w,
    a[2] + (b[2] - a[2]) * w,
  ]);
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** 计算两个 #RRGGBB 色值的 WCAG 2.1 对比度（范围 1..21） */
export function contrastRatio(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

/** 保持色相不变，沿亮度轴微调颜色直至对全部目标底色均满足 minRatio 对比度 */
function tuneLightnessForContrast(
  hex: string,
  backgrounds: string[],
  direction: "darker" | "lighter",
  minRatio: number
): string {
  const meets = (candidate: string) =>
    backgrounds.every((bg) => contrastRatio(candidate, bg) >= minRatio);
  if (meets(hex)) return hex;
  const [h, s, l0] = rgbToHsl(hexToRgb(hex));
  let lo = direction === "darker" ? 0.02 : l0;
  let hi = direction === "darker" ? l0 : 0.98;
  let best = direction === "darker" ? "#111318" : "#F5F7FA";
  for (let i = 0; i < 22; i++) {
    const mid = (lo + hi) / 2;
    const cand = rgbToHex(hslToRgb(h, s, mid));
    if (meets(cand)) {
      best = cand;
      if (direction === "darker") lo = mid;
      else hi = mid;
    } else {
      if (direction === "darker") hi = mid;
      else lo = mid;
    }
  }
  return best;
}

function deriveCustomAccentScale(
  customHex: string,
  mode: ResolvedTheme,
  surfaces: SurfaceTokens
): AccentScale {
  const [h, rawS, rawL] = rgbToHsl(hexToRgb(customHex));
  const sat = rawS < 0.06 ? rawS : Math.max(0.42, Math.min(0.86, rawS));

  if (mode === "light") {
    const washTint = rgbToHex(hslToRgb(h, Math.min(sat, 0.72), 0.95));
    const accentWash = mixHex(surfaces.paper, washTint, 0.92);
    const seed = rgbToHex(hslToRgb(h, sat, Math.min(rawL, 0.48)));
    const accent = tuneLightnessForContrast(
      seed,
      [surfaces.paper, surfaces.paperRaised, surfaces.wash, accentWash],
      "darker",
      4.7
    );
    const accentSolid = tuneLightnessForContrast(accent, ["#FFFFFF"], "darker", 4.7);
    const accentLine = mixHex(surfaces.paper, accent, 0.28);
    return {
      accent,
      accentSolid,
      onAccent: "#FFFFFF",
      accentWash,
      accentLine,
    };
  }

  // Dark mode
  const seedBright = rgbToHex(hslToRgb(h, Math.min(0.9, sat), Math.max(rawL, 0.7)));
  const accentWash = mixHex(surfaces.paper, rgbToHex(hslToRgb(h, sat, 0.45)), 0.18);
  const accent = tuneLightnessForContrast(
    seedBright,
    [surfaces.paper, surfaces.paperRaised, surfaces.wash, accentWash],
    "lighter",
    5.0
  );
  const solidSeed = rgbToHex(hslToRgb(h, Math.min(0.82, sat), Math.min(Math.max(rawL, 0.34), 0.46)));
  const accentSolid = tuneLightnessForContrast(solidSeed, ["#FFFFFF"], "darker", 4.7);
  const accentLine = mixHex(surfaces.paper, accent, 0.34);
  return {
    accent,
    accentSolid,
    onAccent: "#FFFFFF",
    accentWash,
    accentLine,
  };
}

function resolveBaseAccentSeed(cfg: AppearanceConfig): string {
  if (cfg.palette === "custom" && cfg.custom_accent) {
    return cfg.custom_accent;
  }
  const preset = PALETTE_PRESETS.find((p) => p.id === cfg.palette) ?? PALETTE_PRESETS[0];
  return preset.swatch;
}

function resolveSurfaces(
  cfg: AppearanceConfig,
  mode: ResolvedTheme,
  seedHex: string
): { surfaces: SurfaceTokens; bgLayer: string; bgOpacity: string } {
  const base = BASE_SURFACES[mode];
  const [h, s] = rgbToHsl(hexToRgb(seedHex));
  const [sr, sg, sb] = hslToRgb(h, Math.max(0.35, Math.min(0.75, s)), mode === "light" ? 0.58 : 0.62);
  const [sr2, sg2, sb2] = hslToRgb(
    (h + 36) % 360,
    Math.max(0.28, Math.min(0.65, s)),
    mode === "light" ? 0.64 : 0.56
  );

  if (cfg.bg_style === "paper") {
    if (mode === "light") {
      return {
        surfaces: {
          paper: "#FCF9F2",
          paperRaised: "#FFFDF9",
          wash: "#F4EFE4",
          washHover: "#EAE3D4",
        },
        bgLayer:
          "linear-gradient(155deg, rgba(235, 220, 192, 0.36) 0%, rgba(255, 252, 244, 0.08) 55%, rgba(226, 209, 178, 0.28) 100%)",
        bgOpacity: "0.75",
      };
    }
    return {
      surfaces: {
        paper: "#1E1C19",
        paperRaised: "#272420",
        wash: "#161513",
        washHover: "#24211D",
      },
      bgLayer:
        "radial-gradient(ellipse at 85% 14%, rgba(212, 176, 128, 0.14) 0%, transparent 62%)",
      bgOpacity: "0.8",
    };
  }

  if (cfg.bg_style === "mist") {
    if (mode === "light") {
      return {
        surfaces: {
          paper: "#FCFDFF",
          paperRaised: "#FFFFFF",
          wash: "#F3F5FA",
          washHover: "#E9EDF5",
        },
        bgLayer: `radial-gradient(ellipse at 12% 8%, rgba(${Math.round(sr)}, ${Math.round(sg)}, ${Math.round(sb)}, 0.18) 0%, transparent 58%), radial-gradient(ellipse at 92% 92%, rgba(${Math.round(sr2)}, ${Math.round(sg2)}, ${Math.round(sb2)}, 0.14) 0%, transparent 60%)`,
        bgOpacity: "0.9",
      };
    }
    return {
      surfaces: {
        paper: "#1B1D23",
        paperRaised: "#24262E",
        wash: "#14151A",
        washHover: "#21232C",
      },
      bgLayer: `radial-gradient(ellipse at 12% 8%, rgba(${Math.round(sr)}, ${Math.round(sg)}, ${Math.round(sb)}, 0.20) 0%, transparent 58%), radial-gradient(ellipse at 92% 92%, rgba(${Math.round(sr2)}, ${Math.round(sg2)}, ${Math.round(sb2)}, 0.14) 0%, transparent 60%)`,
      bgOpacity: "0.9",
    };
  }

  if (cfg.bg_style === "tint") {
    if (mode === "light") {
      // 用高明度色相微染表面，并用 ink3 对比度护栏确保所有色相下文字均 ≥ 4.5:1
      const pastel = rgbToHex(hslToRgb(h, Math.min(0.65, Math.max(0.25, s)), 0.76));
      const washPastel = rgbToHex(hslToRgb(h, Math.min(0.6, Math.max(0.22, s)), 0.82));
      const ink3 = BASE_INK_TOKENS.light.ink3;
      return {
        surfaces: {
          paper: tuneLightnessForContrast(mixHex("#FFFFFF", pastel, 0.055), [ink3], "lighter", 4.6),
          paperRaised: tuneLightnessForContrast(mixHex("#FFFFFF", pastel, 0.025), [ink3], "lighter", 4.6),
          wash: tuneLightnessForContrast(mixHex("#F5F6F8", washPastel, 0.14), [ink3], "lighter", 4.6),
          washHover: mixHex("#ECEEF2", washPastel, 0.18),
        },
        bgLayer: `linear-gradient(180deg, rgba(${Math.round(sr)}, ${Math.round(sg)}, ${Math.round(sb)}, 0.08) 0%, transparent 65%)`,
        bgOpacity: "0.85",
      };
    }
    // 深色下绿/黄等高亮度色相容易推高相对亮度，先降明度再以 ink3 对比度兜底
    const darkTint = rgbToHex(hslToRgb(h, Math.min(0.55, Math.max(0.2, s)), 0.24));
    const ink3 = BASE_INK_TOKENS.dark.ink3;
    return {
      surfaces: {
        paper: tuneLightnessForContrast(mixHex("#1C1D21", darkTint, 0.11), [ink3], "darker", 4.6),
        paperRaised: tuneLightnessForContrast(mixHex("#24252A", darkTint, 0.09), [ink3], "darker", 4.6),
        wash: tuneLightnessForContrast(mixHex("#141519", darkTint, 0.12), [ink3], "darker", 4.6),
        washHover: mixHex("#22242A", darkTint, 0.14),
      },
      bgLayer: `linear-gradient(180deg, rgba(${Math.round(sr)}, ${Math.round(sg)}, ${Math.round(sb)}, 0.12) 0%, transparent 65%)`,
      bgOpacity: "0.85",
    };
  }

  if (cfg.bg_style === "image" && isSafeBgImageUrl(cfg.bg_image)) {
    return {
      surfaces: base,
      bgLayer: `url("${cfg.bg_image}")`,
      bgOpacity: String(clampBgOpacity(cfg.bg_opacity)),
    };
  }

  return {
    surfaces: base,
    bgLayer: "none",
    bgOpacity: "0",
  };
}

/** 计算给定配置与明暗模式下的完整高对比度 CSS token 集合 */
export function resolveAppearanceTokens(
  rawConfig: Partial<AppearanceConfig> | null | undefined,
  mode: ResolvedTheme
): AppearanceTokens {
  const cfg = normalizeAppearance(rawConfig);
  const seedHex = resolveBaseAccentSeed(cfg);
  const { surfaces, bgLayer, bgOpacity } = resolveSurfaces(cfg, mode, seedHex);

  let scale: AccentScale;
  if (cfg.palette === "custom" && cfg.custom_accent) {
    scale = deriveCustomAccentScale(cfg.custom_accent, mode, surfaces);
  } else {
    const preset = PALETTE_PRESETS.find((p) => p.id === cfg.palette) ?? PALETTE_PRESETS[0];
    const baseScale = mode === "dark" ? preset.dark : preset.light;
    // 在护眼暖纸/微染等非默认底色上仍兜底校验对比度 ≥ 4.5:1
    const safeAccent = tuneLightnessForContrast(
      baseScale.accent,
      [surfaces.paper, surfaces.paperRaised, surfaces.wash, baseScale.accentWash],
      mode === "light" ? "darker" : "lighter",
      4.55
    );
    const safeSolid = tuneLightnessForContrast(
      baseScale.accentSolid,
      [baseScale.onAccent],
      "darker",
      4.55
    );
    scale = {
      ...baseScale,
      accent: safeAccent,
      accentSolid: safeSolid,
    };
  }

  return {
    ...scale,
    ...surfaces,
    bgLayer,
    bgOpacity,
  };
}

// ===== DOM 落地与轻量首屏缓存（支持单测注入 mock 元素） =====

export interface StyleTargetLike {
  setProperty(name: string, value: string): void;
  removeProperty(name: string): string | void;
  getPropertyValue?(name: string): string;
}

export interface RootElementLike {
  dataset: Record<string, string | undefined>;
  style: StyleTargetLike;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface ApplyAppearanceOptions {
  root?: RootElementLike;
  page?: string | null;
  storage?: StorageLike | null;
  onSyncCaption?: () => void;
}

/** 清除元素上所有由外观系统写入的 CSS 变量与数据属性 */
export function clearAppearanceFromElement(root: RootElementLike): void {
  for (const prop of APPEARANCE_CSS_VARS) {
    root.style.removeProperty(prop);
  }
  delete root.dataset.palette;
  delete root.dataset.bgStyle;
}

function tokenRecord(tokens: AppearanceTokens): Record<string, string> {
  return {
    "--accent": tokens.accent,
    "--accent-solid": tokens.accentSolid,
    "--on-accent": tokens.onAccent,
    "--accent-wash": tokens.accentWash,
    "--accent-line": tokens.accentLine,
    "--paper": tokens.paper,
    "--paper-raised": tokens.paperRaised,
    "--wash": tokens.wash,
    "--wash-hover": tokens.washHover,
    "--app-bg-layer": tokens.bgLayer,
    "--app-bg-opacity": tokens.bgOpacity,
  };
}

function writeLightweightCache(cfg: AppearanceConfig, storage: StorageLike | null | undefined): void {
  if (!storage) return;
  try {
    if (isDefaultAppearance(cfg)) {
      storage.removeItem(APPEARANCE_CACHE_KEY);
      storage.removeItem(APPEARANCE_VARS_CACHE_KEY);
      return;
    }
    // 轻量缓存绝不写入大体积 base64 背景图，只缓存配色与背景风格元数据 + 无图首屏 token
    const lightCfg: AppearanceConfig = {
      palette: cfg.palette,
      custom_accent: cfg.custom_accent,
      bg_style: cfg.bg_style,
      bg_image: null,
      bg_opacity: cfg.bg_opacity,
    };
    storage.setItem(APPEARANCE_CACHE_KEY, JSON.stringify(lightCfg));
    const varsCache = {
      palette: lightCfg.palette,
      bgStyle: lightCfg.bg_style,
      light: tokenRecord(resolveAppearanceTokens(lightCfg, "light")),
      dark: tokenRecord(resolveAppearanceTokens(lightCfg, "dark")),
    };
    storage.setItem(APPEARANCE_VARS_CACHE_KEY, JSON.stringify(varsCache));
  } catch {
    // 隐私模式或存储配额不足时静默忽略
  }
}

export function readCachedAppearance(storage?: StorageLike | null): AppearanceConfig {
  const target = storage ?? (typeof localStorage !== "undefined" ? localStorage : null);
  if (!target) return DEFAULT_APPEARANCE;
  try {
    const raw = target.getItem(APPEARANCE_CACHE_KEY);
    if (!raw) return DEFAULT_APPEARANCE;
    return normalizeAppearance(JSON.parse(raw) as Partial<AppearanceConfig>);
  } catch {
    return DEFAULT_APPEARANCE;
  }
}

function detectCurrentPage(): string | null {
  if (typeof window === "undefined" || !window.location) return null;
  return new URLSearchParams(window.location.search).get("page");
}

function detectResolvedTheme(root?: RootElementLike): ResolvedTheme {
  const el = root ?? (typeof document !== "undefined" ? document.documentElement : undefined);
  return el?.dataset.theme === "dark" ? "dark" : "light";
}

/** 当前窗口记住的最新外观配置（供主题明暗切换时按同一配置重算 token） */
let currentAppearance: AppearanceConfig = DEFAULT_APPEARANCE;

export function getAppliedAppearance(): AppearanceConfig {
  return currentAppearance;
}

/** 将外观配置应用到指定根元素。
 *  若判定为透明浮层窗口（icon/screenshot/hud 或 data-transparent="true"），
 *  立即清理自定义变量并直接返回 false，严禁写入任何背景/表面/color-scheme 样式或触发标题栏同步 */
export function applyAppearanceToElement(
  rawConfig: Partial<AppearanceConfig> | null | undefined,
  mode: ResolvedTheme,
  options: ApplyAppearanceOptions = {}
): boolean {
  const root = options.root ?? (typeof document !== "undefined" ? document.documentElement : undefined);
  if (!root) return false;

  const page = options.page !== undefined ? options.page : detectCurrentPage();
  const isTransparent = root.dataset.transparent === "true" || isTransparentOverlayPage(page);
  if (isTransparent) {
    root.dataset.transparent = "true";
    clearAppearanceFromElement(root);
    return false;
  }

  const cfg = normalizeAppearance(rawConfig);
  currentAppearance = cfg;

  const storage =
    options.storage !== undefined
      ? options.storage
      : typeof localStorage !== "undefined"
        ? localStorage
        : null;
  writeLightweightCache(cfg, storage);

  if (isDefaultAppearance(cfg)) {
    clearAppearanceFromElement(root);
  } else {
    const tokens = resolveAppearanceTokens(cfg, mode);
    const entries = tokenRecord(tokens);
    for (const [key, val] of Object.entries(entries)) {
      root.style.setProperty(key, val);
    }
    root.dataset.palette = cfg.palette;
    root.dataset.bgStyle = cfg.bg_style;
  }

  options.onSyncCaption?.();
  return true;
}

/** 应用外观配置到当前文档，并按需刷新 Windows 标题栏底色 */
export function applyAppearance(
  rawConfig: Partial<AppearanceConfig> | null | undefined,
  options?: { mode?: ResolvedTheme; onSyncCaption?: () => void }
): boolean {
  const mode = options?.mode ?? detectResolvedTheme();
  return applyAppearanceToElement(rawConfig, mode, {
    onSyncCaption: options?.onSyncCaption,
  });
}

/** 主题明暗翻转后按当前外观配置重算浅/深 token（透明浮层窗口自动跳过并清理） */
export function reapplyAppearanceForTheme(
  mode: ResolvedTheme,
  options: ApplyAppearanceOptions = {}
): boolean {
  return applyAppearanceToElement(currentAppearance, mode, options);
}

// ===== 主题落地与标题栏同步纯运行时（由 theme.ts 接入 Tauri 原生 API，单测直接验证真实分支） =====

export type ThemeMode = "system" | "light" | "dark";

export interface ThemeSyncRuntime {
  root?: RootElementLike;
  search?: string;
  prefersDark?: () => boolean;
  storage?: StorageLike | null;
  setNativeTheme?: (theme: ResolvedTheme | null) => Promise<void>;
  setCaptionColor?: (bg: string, fg: string) => Promise<void>;
  readComputedVar?: (name: string) => string;
}

export function getPageFromSearch(search?: string): string | null {
  const raw =
    search !== undefined
      ? search
      : typeof window !== "undefined" && window.location
        ? window.location.search
        : "";
  return new URLSearchParams(raw).get("page");
}

export function isTransparentOverlayElement(root?: RootElementLike, search?: string): boolean {
  const el = root ?? (typeof document !== "undefined" ? document.documentElement : undefined);
  return el?.dataset.transparent === "true" || isTransparentOverlayPage(getPageFromSearch(search));
}

export function syncCaptionColorWithRuntime(
  runtime: Pick<ThemeSyncRuntime, "root" | "search" | "setCaptionColor" | "readComputedVar"> = {}
): boolean {
  const root = runtime.root ?? (typeof document !== "undefined" ? document.documentElement : undefined);
  if (isTransparentOverlayElement(root, runtime.search)) return false;

  const readVar =
    runtime.readComputedVar ??
    ((name: string) =>
      typeof window !== "undefined" && typeof document !== "undefined"
        ? getComputedStyle(document.documentElement).getPropertyValue(name).trim()
        : "");
  const bg = readVar("--wash");
  const fg = readVar("--ink");
  if (!bg && !fg) return false;
  if (!runtime.setCaptionColor) return false;
  runtime.setCaptionColor(bg, fg).catch(() => {});
  return true;
}

export function applyDomThemeWithRuntime(dark: boolean, runtime: ThemeSyncRuntime = {}): boolean {
  const root = runtime.root ?? (typeof document !== "undefined" ? document.documentElement : undefined);
  if (!root) return false;
  const page = getPageFromSearch(runtime.search);
  const mode: ResolvedTheme = dark ? "dark" : "light";

  if (isTransparentOverlayElement(root, runtime.search)) {
    // 透明浮层窗口：先锁 data-transparent="true"，清理任何自定义外观变量，绝不写 color-scheme: dark 或标题栏底色
    root.dataset.transparent = "true";
    root.dataset.theme = mode;
    if (root.style.getPropertyValue?.("color-scheme") === "dark") {
      root.style.removeProperty("color-scheme");
    }
    reapplyAppearanceForTheme(mode, { root, page, storage: null });
    return false;
  }

  root.dataset.theme = mode;
  // 先按新明暗模式重算配色与表面变量，再将最新的 --wash / --ink 同步到 Windows 标题栏
  reapplyAppearanceForTheme(mode, {
    root,
    page,
    storage: runtime.storage,
    onSyncCaption: () => {
      syncCaptionColorWithRuntime(runtime);
    },
  });
  return true;
}

export function applyThemeWithRuntime(theme: ThemeMode, runtime: ThemeSyncRuntime = {}): {
  resolved: ResolvedTheme;
  transparent: boolean;
} {
  const prefersDark = runtime.prefersDark ?? (() => false);
  const dark = theme === "system" ? prefersDark() : theme === "dark";
  const resolved: ResolvedTheme = dark ? "dark" : "light";
  const transparent = isTransparentOverlayElement(runtime.root, runtime.search);

  applyDomThemeWithRuntime(dark, runtime);

  const storage =
    runtime.storage !== undefined
      ? runtime.storage
      : typeof localStorage !== "undefined"
        ? localStorage
        : null;
  try {
    storage?.setItem("wordpeek-theme", theme);
  } catch {
    // 忽略存储异常
  }

  if (transparent) {
    return { resolved, transparent: true };
  }

  if (runtime.setNativeTheme) {
    try {
      runtime
        .setNativeTheme(theme === "system" ? null : resolved)
        .then(() => {
          if (theme === "system") applyDomThemeWithRuntime(prefersDark(), runtime);
        })
        .catch(() => {});
    } catch {
      // 非 Tauri 环境忽略
    }
  }

  return { resolved, transparent: false };
}
