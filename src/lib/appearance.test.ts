import { capturePreset } from "./appearancePresets.ts";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  APPEARANCE_CACHE_KEY,
  APPEARANCE_CSS_VARS,
  APPEARANCE_VARS_CACHE_KEY,
  BASE_INK_TOKENS,
  BG_STYLES,
  DEFAULT_APPEARANCE,
  DEFAULT_BG_OPACITY,
  MAX_BG_OPACITY,
  MIN_BG_OPACITY,
  PALETTE_PRESETS,
  TRANSPARENT_OVERLAY_PAGES,
  applyAppearanceToElement,
  applyThemeWithRuntime,
  clampBgOpacity,
  contrastRatio,
  isDefaultAppearance,
  isSafeBgImageUrl,
  isTransparentOverlayPage,
  isValidHexColor,
  normalizeAppearance,
  normalizeHexColor,
  resolveAppearanceTokens,
  syncCaptionColorWithRuntime,
  type RootElementLike,
  type StorageLike,
} from "./appearance.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");

function createMockRoot(initialDataset: Record<string, string | undefined> = {}): {
  root: RootElementLike;
  props: Map<string, string>;
} {
  const props = new Map<string, string>();
  const root: RootElementLike = {
    dataset: { ...initialDataset },
    style: {
      setProperty(name: string, value: string) {
        props.set(name, value);
      },
      removeProperty(name: string) {
        const old = props.get(name) ?? "";
        props.delete(name);
        return old;
      },
      getPropertyValue(name: string) {
        return props.get(name) ?? "";
      },
    },
  };
  return { root, props };
}

function createMockStorage(): { storage: StorageLike; map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    storage: {
      getItem: (k) => map.get(k) ?? null,
      setItem: (k, v) => {
        map.set(k, v);
      },
      removeItem: (k) => {
        map.delete(k);
      },
    },
  };
}

const SAMPLE_PNG_DATA_URL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

test("所有 6 套预设 × 5 种背景风格在浅/深模式下文字与强调色对比度均 ≥ 4.5:1", () => {
  for (const preset of PALETTE_PRESETS) {
    for (const bg of BG_STYLES) {
      for (const mode of ["light", "dark"] as const) {
        const tokens = resolveAppearanceTokens(
          {
            palette: preset.id,
            custom_accent: null,
            bg_style: bg.id,
            bg_image: bg.id === "image" ? SAMPLE_PNG_DATA_URL : null,
            bg_opacity: 0.24,
          },
          mode
        );
        const inks = BASE_INK_TOKENS[mode];
        const ctx = `${preset.id}/${bg.id}/${mode}`;

        // 强调文字在所有表面和强调浅底上 ≥ 4.5:1
        assert.ok(contrastRatio(tokens.accent, tokens.paper) >= 4.5, `${ctx} accent/paper`);
        assert.ok(contrastRatio(tokens.accent, tokens.paperRaised) >= 4.5, `${ctx} accent/paperRaised`);
        assert.ok(contrastRatio(tokens.accent, tokens.wash) >= 4.5, `${ctx} accent/wash`);
        assert.ok(contrastRatio(tokens.accent, tokens.accentWash) >= 4.5, `${ctx} accent/accentWash`);

        // 实心主按钮文字对比度 ≥ 4.5:1
        assert.ok(contrastRatio(tokens.onAccent, tokens.accentSolid) >= 4.5, `${ctx} onAccent/accentSolid`);

        // 正文与次级文字在所有自定义表面上 ≥ 4.5:1
        for (const [inkName, inkHex] of Object.entries(inks)) {
          assert.ok(contrastRatio(inkHex, tokens.paper) >= 4.5, `${ctx} ${inkName}/paper`);
          assert.ok(contrastRatio(inkHex, tokens.paperRaised) >= 4.5, `${ctx} ${inkName}/paperRaised`);
          assert.ok(contrastRatio(inkHex, tokens.wash) >= 4.5, `${ctx} ${inkName}/wash`);
        }

        if (bg.id === "image") {
          assert.equal(tokens.bgLayer, `url("${SAMPLE_PNG_DATA_URL}")`);
          assert.equal(tokens.bgOpacity, "0.24");
        } else if (bg.id === "solid") {
          assert.equal(tokens.bgLayer, "none");
          assert.equal(tokens.bgOpacity, "0");
        }
      }
    }
  }
});

test("任意极端自定义强调色（黑/白/纯黄/青/洋红/灰）在浅/深模式下均派生 ≥ 4.5:1 高对比 token", () => {
  const extremes = ["#000000", "#FFFFFF", "#FFFF00", "#00FFFF", "#FF00FF", "#808080", "#10B981", "#FF6B00"];
  for (const hex of extremes) {
    for (const bgStyle of ["solid", "paper", "tint"] as const) {
      for (const mode of ["light", "dark"] as const) {
        const tokens = resolveAppearanceTokens(
          {
            palette: "custom",
            custom_accent: hex,
            bg_style: bgStyle,
            bg_image: null,
            bg_opacity: DEFAULT_BG_OPACITY,
          },
          mode
        );
        const ctx = `custom(${hex})/${bgStyle}/${mode}`;
        assert.ok(contrastRatio(tokens.accent, tokens.paper) >= 4.5, `${ctx} accent/paper`);
        assert.ok(contrastRatio(tokens.accent, tokens.paperRaised) >= 4.5, `${ctx} accent/paperRaised`);
        assert.ok(contrastRatio(tokens.accent, tokens.wash) >= 4.5, `${ctx} accent/wash`);
        assert.ok(contrastRatio(tokens.accent, tokens.accentWash) >= 4.5, `${ctx} accent/accentWash`);
        assert.ok(contrastRatio(tokens.onAccent, tokens.accentSolid) >= 4.5, `${ctx} onAccent/accentSolid`);

        const inks = BASE_INK_TOKENS[mode];
        assert.ok(contrastRatio(inks.ink3, tokens.paper) >= 4.5, `${ctx} ink3/paper`);
        assert.ok(contrastRatio(inks.ink3, tokens.wash) >= 4.5, `${ctx} ink3/wash`);
        assert.ok(contrastRatio(inks.ink3, tokens.paperRaised) >= 4.5, `${ctx} ink3/paperRaised`);
      }
    }
  }
});

test("Hex 校验、CSS 注入拦截、不透明度钳位与默认态判定", () => {
  assert.equal(isValidHexColor("#2b5cff"), true);
  assert.equal(normalizeHexColor(" #2b5cff "), "#2B5CFF");
  assert.equal(isValidHexColor("#fff"), false);
  assert.equal(isValidHexColor("2b5cff"), false);
  assert.equal(isValidHexColor("#GGGGGG"), false);

  assert.equal(isSafeBgImageUrl(SAMPLE_PNG_DATA_URL), true);
  assert.equal(isSafeBgImageUrl("data:image/jpeg;base64,/9j/4AAQ"), true);
  assert.equal(isSafeBgImageUrl("data:image/webp;base64,UklGRg=="), true);
  for (const unsafe of [
    `${SAMPLE_PNG_DATA_URL});background:red`,
    `${SAMPLE_PNG_DATA_URL}"`,
    `${SAMPLE_PNG_DATA_URL}'`,
    `${SAMPLE_PNG_DATA_URL}\\29`,
    `${SAMPLE_PNG_DATA_URL}\nbody{}`,
    "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
    "https://evil.example/bg.png",
    "",
  ]) {
    assert.equal(isSafeBgImageUrl(unsafe), false, `应拦截非法背景图: ${unsafe}`);
  }

  assert.equal(clampBgOpacity(-1), MIN_BG_OPACITY);
  assert.equal(clampBgOpacity(0.99), MAX_BG_OPACITY);
  assert.equal(clampBgOpacity(Number.NaN), DEFAULT_BG_OPACITY);
  assert.equal(clampBgOpacity(0.2), 0.2);

  const sanitized = normalizeAppearance({
    palette: "custom",
    custom_accent: "invalid",
    bg_style: "image",
    bg_image: `${SAMPLE_PNG_DATA_URL});evil`,
    bg_opacity: 0.9,
  });
  assert.equal(sanitized.palette, "default");
  assert.equal(sanitized.custom_accent, null);
  assert.equal(sanitized.bg_image, null);
  assert.equal(sanitized.bg_opacity, MAX_BG_OPACITY);
  assert.equal(isDefaultAppearance(DEFAULT_APPEARANCE), true);
});

test("恢复默认会清除所有自定义 CSS 变量与轻量缓存，且缓存绝不存大体积背景图", () => {
  const { root, props } = createMockRoot({ theme: "light" });
  const { storage, map } = createMockStorage();
  let captionSyncs = 0;

  // 应用带自定义图片的非默认配置
  const applied = applyAppearanceToElement(
    {
      palette: "emerald",
      custom_accent: null,
      bg_style: "image",
      bg_image: SAMPLE_PNG_DATA_URL,
      bg_opacity: 0.3,
    },
    "light",
    { root, page: "settings", storage, onSyncCaption: () => captionSyncs++ }
  );
  assert.equal(applied, true);
  assert.equal(captionSyncs, 1);
  assert.equal(root.dataset.palette, "emerald");
  assert.equal(root.dataset.bgStyle, "image");
  for (const cssVar of APPEARANCE_CSS_VARS) {
    assert.ok(props.has(cssVar), `应写入 ${cssVar}`);
  }
  // 轻量缓存不得包含 base64 图片本体
  const cachedJson = map.get(APPEARANCE_CACHE_KEY) ?? "";
  assert.ok(cachedJson.length > 0);
  assert.ok(!cachedJson.includes("data:image/png;base64,"));
  assert.ok((map.get(APPEARANCE_VARS_CACHE_KEY) ?? "").length > 0);

  // 恢复默认：所有外观变量、属性与缓存全部清空
  applyAppearanceToElement(DEFAULT_APPEARANCE, "light", {
    root,
    page: "settings",
    storage,
    onSyncCaption: () => captionSyncs++,
  });
  assert.equal(captionSyncs, 2);
  for (const cssVar of APPEARANCE_CSS_VARS) {
    assert.equal(props.has(cssVar), false, `恢复默认后必须清除 ${cssVar}`);
  }
  assert.equal(root.dataset.palette, undefined);
  assert.equal(root.dataset.bgStyle, undefined);
  assert.equal(map.has(APPEARANCE_CACHE_KEY), false);
  assert.equal(map.has(APPEARANCE_VARS_CACHE_KEY), false);
});

test("透明浮层回归守卫：icon / screenshot / hud 施加暗色主题 + 自定义配色 + 背景图时绝不写背景、color-scheme: dark、setTheme 或 set_caption_color", () => {
  for (const overlayPage of TRANSPARENT_OVERLAY_PAGES) {
    assert.equal(isTransparentOverlayPage(overlayPage), true);

    const { root, props } = createMockRoot();
    const { storage, map } = createMockStorage();
    // 故意预污染 DOM，验证透明浮层守卫能主动清理残留变量
    props.set("--paper", "#1C1D21");
    props.set("--app-bg-layer", `url("${SAMPLE_PNG_DATA_URL}")`);
    props.set("--app-bg-opacity", "0.45");
    props.set("color-scheme", "dark");

    let nativeThemeCalls = 0;
    let captionCalls = 0;

    const appearanceApplied = applyAppearanceToElement(
      {
        palette: "custom",
        custom_accent: "#FF3366",
        bg_style: "image",
        bg_image: SAMPLE_PNG_DATA_URL,
        bg_opacity: 0.45,
      },
      "dark",
      {
        root,
        page: overlayPage,
        storage,
        onSyncCaption: () => {
          captionCalls++;
        },
      }
    );
    assert.equal(appearanceApplied, false, `${overlayPage} 必须跳过自定义外观`);

    const themeResult = applyThemeWithRuntime("dark", {
      root,
      search: `?page=${overlayPage}`,
      prefersDark: () => true,
      storage,
      setNativeTheme: async () => {
        nativeThemeCalls++;
      },
      setCaptionColor: async () => {
        captionCalls++;
      },
      readComputedVar: (k) => (k === "--wash" ? "#141519" : "#E7E8EC"),
    });
    assert.equal(themeResult.transparent, true);

    const captionSent = syncCaptionColorWithRuntime({
      root,
      search: `?page=${overlayPage}`,
      setCaptionColor: async () => {
        captionCalls++;
      },
      readComputedVar: () => "#141519",
    });
    assert.equal(captionSent, false, `${overlayPage} 绝不能调用 set_caption_color`);

    assert.equal(root.dataset.transparent, "true");
    assert.equal(nativeThemeCalls, 0, `${overlayPage} 绝不能调用原生 setTheme`);
    assert.equal(captionCalls, 0, `${overlayPage} 绝不能调用 set_caption_color`);
    assert.notEqual(props.get("color-scheme"), "dark", `${overlayPage} 绝不能写入 color-scheme: dark`);
    for (const cssVar of APPEARANCE_CSS_VARS) {
      assert.equal(props.has(cssVar), false, `${overlayPage} 不应存在外观变量 ${cssVar}`);
    }
    assert.equal(map.has(APPEARANCE_CACHE_KEY), false);
  }

  // 对照：常规窗口正常触发 setTheme 与 set_caption_color
  for (const regularPage of ["", "settings", "input"]) {
    assert.equal(isTransparentOverlayPage(regularPage || null), false);
    const { root } = createMockRoot();
    const { storage } = createMockStorage();
    let nativeThemeCalls = 0;
    let captionCalls = 0;

    const res = applyThemeWithRuntime("dark", {
      root,
      search: regularPage ? `?page=${regularPage}` : "",
      prefersDark: () => true,
      storage,
      setNativeTheme: async () => {
        nativeThemeCalls++;
      },
      setCaptionColor: async () => {
        captionCalls++;
      },
      readComputedVar: (k) => (k === "--wash" ? "#141519" : "#E7E8EC"),
    });
    assert.equal(res.transparent, false);
    assert.equal(nativeThemeCalls, 1);
    assert.equal(captionCalls, 1);
  }
});

test("静态回归守卫：index.html 与 CSS 完整保留透明浮层防黑框规则", () => {
  const indexHtml = fs.readFileSync(path.join(repoRoot, "index.html"), "utf8");
  const idxTransparentCheck = indexHtml.indexOf('dataset.transparent = "true"');
  const idxThemeAssign = indexHtml.indexOf("dataset.theme =");
  assert.ok(idxTransparentCheck > 0, "index.html 首屏脚本必须设置 dataset.transparent = \"true\"");
  assert.ok(idxThemeAssign > 0, "index.html 首屏脚本必须设置 dataset.theme");
  assert.ok(
    idxTransparentCheck < idxThemeAssign,
    "index.html 必须在设置 data-theme 之前先判定透明浮层并设置 data-transparent=\"true\""
  );
  assert.ok(indexHtml.includes('"icon"') && indexHtml.includes('"screenshot"') && indexHtml.includes('"hud"'));
  assert.ok(indexHtml.includes("if (!isTransparent)"), "index.html 必须阻止对透明窗应用外观缓存");

  const globalCss = fs.readFileSync(path.join(repoRoot, "src/styles/global.css"), "utf8");
  assert.ok(globalCss.includes(':root[data-transparent="true"]'));
  assert.ok(globalCss.includes(':root[data-transparent="true"] body'));
  assert.ok(globalCss.includes(':root[data-transparent="true"] #root'));
  assert.ok(globalCss.includes("color-scheme: normal !important;"));
  assert.ok(globalCss.includes("background: transparent !important;"));
  assert.ok(globalCss.includes("background-image: none !important;"));
  assert.ok(
    globalCss.includes(':root[data-theme="dark"]:not([data-transparent="true"])'),
    "global.css 中 color-scheme: dark 必须显式排除透明浮层"
  );
  assert.ok(
    globalCss.includes(':root:not([data-transparent="true"]) .card::before'),
    "global.css 自定义背景层选择器必须显式限定 :root:not([data-transparent=\"true\"])"
  );

  const inputCss = fs.readFileSync(
    path.join(repoRoot, "src/components/InputPage/index.module.css"),
    "utf8"
  );
  assert.ok(
    inputCss.includes(':root:not([data-transparent="true"])'),
    "InputPage 自定义背景层必须限定 :root:not([data-transparent=\"true\"])"
  );

  const settingsCss = fs.readFileSync(
    path.join(repoRoot, "src/components/Settings/index.module.css"),
    "utf8"
  );
  assert.ok(
    settingsCss.includes(':root:not([data-transparent="true"])'),
    "Settings 自定义背景层必须限定 :root:not([data-transparent=\"true\"])"
  );
});

test("预设保留主题、色值和图片透明度，不受后续修改影响", () => {
  const cfg = normalizeAppearance({
    palette: "custom", custom_accent: "#13895F",
    bg_style: "image", bg_image: "data:image/png;base64,AA==", bg_opacity: 0.34,
  });
  const preset = capturePreset("  夜读  ", "dark", cfg);
  assert.equal(preset.name, "夜读");
  assert.equal(preset.theme, "dark");
  assert.deepEqual(preset.appearance, cfg);
  cfg.bg_opacity = 0.12;
  assert.equal(preset.appearance.bg_opacity, 0.34);
});

test("非图片预设不保存隐藏的旧背景图，也不修改原配置", () => {
  const cfg = { ...DEFAULT_APPEARANCE, bg_image: "data:image/png;base64,AA==" };
  assert.equal(capturePreset("纯色", "system", cfg).appearance.bg_image, null);
  assert.ok(cfg.bg_image);
});
