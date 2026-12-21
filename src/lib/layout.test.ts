import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_INPUT_SPLIT_RATIO,
  DEFAULT_INPUT_WINDOW,
  DEFAULT_SETTINGS_NAV_WIDTH,
  DEFAULT_SETTINGS_WINDOW,
  INPUT_WINDOW_BOUNDS,
  SETTINGS_WINDOW_BOUNDS,
  clampNavWidth,
  clampSplitRatio,
  nextWindowLayoutAfterResize,
  normalizeWindowLayout,
  ratioFromSplitDrag,
  sameWindowLayout,
} from "./layout.ts";

test("normalizeWindowLayout 对缺失、非法和越界值安全回落", () => {
  assert.deepEqual(
    normalizeWindowLayout(undefined, DEFAULT_SETTINGS_WINDOW, SETTINGS_WINDOW_BOUNDS),
    DEFAULT_SETTINGS_WINDOW
  );
  assert.deepEqual(
    normalizeWindowLayout(
      { width: Number.NaN, height: 99999, maximized: true },
      DEFAULT_INPUT_WINDOW,
      INPUT_WINDOW_BOUNDS
    ),
    { width: DEFAULT_INPUT_WINDOW.width, height: INPUT_WINDOW_BOUNDS.maxH, maximized: true }
  );
  assert.deepEqual(
    normalizeWindowLayout(
      { width: 120, height: 80, maximized: false },
      DEFAULT_SETTINGS_WINDOW,
      SETTINGS_WINDOW_BOUNDS
    ),
    { width: SETTINGS_WINDOW_BOUNDS.minW, height: SETTINGS_WINDOW_BOUNDS.minH, maximized: false }
  );
});

test("nextWindowLayoutAfterResize 在最大化时保留非最大化宽高，且忽略最小化瞬态", () => {
  const normal = { width: 760, height: 540, maximized: false };
  // 最大化后屏幕报 1920x1040：必须保留 760x540，只更新 maximized=true
  const maxState = nextWindowLayoutAfterResize(
    normal,
    { width: 1920, height: 1040, maximized: true },
    INPUT_WINDOW_BOUNDS
  );
  assert.deepEqual(maxState, { width: 760, height: 540, maximized: true });

  // 最小化时 Windows 可能报 160x28：必须忽略，保留原记录
  const minimized = nextWindowLayoutAfterResize(
    maxState,
    { width: 160, height: 28, maximized: false },
    INPUT_WINDOW_BOUNDS
  );
  assert.deepEqual(minimized, maxState);

  // 取消最大化并拉宽后记录新尺寸
  const restored = nextWindowLayoutAfterResize(
    maxState,
    { width: 920.4, height: 610.6, maximized: false },
    INPUT_WINDOW_BOUNDS
  );
  assert.deepEqual(restored, { width: 920, height: 611, maximized: false });
  assert.equal(sameWindowLayout(restored, { width: 920, height: 611, maximized: false }), true);
  assert.equal(sameWindowLayout(restored, maxState), false);
});

test("clampNavWidth 与 clampSplitRatio / ratioFromSplitDrag 边界约束正确", () => {
  assert.equal(clampNavWidth(undefined), DEFAULT_SETTINGS_NAV_WIDTH);
  assert.equal(clampNavWidth(60), 108);
  assert.equal(clampNavWidth(400), 260);
  // 窄窗口 520px 时至少给内容区留 360px → 导航上限 160px
  assert.equal(clampNavWidth(240, 520), 160);

  assert.equal(clampSplitRatio(Number.NaN), DEFAULT_INPUT_SPLIT_RATIO);
  assert.equal(clampSplitRatio(0.1), 0.28);
  assert.equal(clampSplitRatio(0.95), 0.72);
  assert.equal(ratioFromSplitDrag(0.5, 100, 1000), 0.6);
  assert.equal(ratioFromSplitDrag(0.5, -400, 1000), 0.28);
  assert.equal(ratioFromSplitDrag(0.5, 100, 0), 0.5);
});
