/**
 * 窗口尺寸、最大化状态与分栏宽度的纯函数约束与状态计算。
 * 与 Rust 后端 AppConfig 中的布局字段保持同一套默认值与上下限。
 */

export interface WindowLayout {
  width: number;
  height: number;
  maximized: boolean;
}

export interface WindowBounds {
  minW: number;
  maxW: number;
  minH: number;
  maxH: number;
}

export const DEFAULT_POPUP_WIDTH = 400;
export const DEFAULT_SHOT_WIDTH = 560;
export const POPUP_WIDTH_RANGE = { min: 280, max: 960 } as const;
export const SHOT_WIDTH_RANGE = { min: 340, max: 1400 } as const;

export const SETTINGS_WINDOW_BOUNDS: WindowBounds = {
  minW: 560,
  maxW: 2400,
  minH: 420,
  maxH: 1800,
};
export const DEFAULT_SETTINGS_WINDOW: WindowLayout = {
  width: 680,
  height: 500,
  maximized: false,
};

export const INPUT_WINDOW_BOUNDS: WindowBounds = {
  minW: 460,
  maxW: 2400,
  minH: 320,
  maxH: 1800,
};
export const DEFAULT_INPUT_WINDOW: WindowLayout = {
  width: 640,
  height: 440,
  maximized: false,
};

export const DEFAULT_SETTINGS_NAV_WIDTH = 136;
export const SETTINGS_NAV_RANGE = { min: 108, max: 260, minContent: 360 } as const;

export const DEFAULT_INPUT_SPLIT_RATIO = 0.5;
export const INPUT_SPLIT_RANGE = { min: 0.28, max: 0.72 } as const;
export const INPUT_WIDE_BREAKPOINT = 780;

export function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

export function normalizeWindowLayout(
  raw: Partial<WindowLayout> | undefined | null,
  defaults: WindowLayout,
  bounds: WindowBounds
): WindowLayout {
  return {
    width: Math.round(clampNumber(raw?.width, bounds.minW, bounds.maxW, defaults.width)),
    height: Math.round(clampNumber(raw?.height, bounds.minH, bounds.maxH, defaults.height)),
    maximized: Boolean(raw?.maximized ?? defaults.maximized),
  };
}

/**
 * 窗口 resize / 最大化事件后的持久化状态推导：
 * - 最大化时保留上一次正常态的 width/height，避免取消最大化后还原成整屏尺寸；
 * - 最小化瞬态（尺寸异常偏小）直接忽略；
 * - 正常缩放时记录钳位后的逻辑宽高并清掉 maximized。
 */
export function nextWindowLayoutAfterResize(
  prev: WindowLayout,
  measured: { width: number; height: number; maximized: boolean },
  bounds: WindowBounds
): WindowLayout {
  if (measured.maximized) {
    return {
      width: prev.width,
      height: prev.height,
      maximized: true,
    };
  }
  if (
    !Number.isFinite(measured.width) ||
    !Number.isFinite(measured.height) ||
    measured.width < bounds.minW * 0.5 ||
    measured.height < bounds.minH * 0.5
  ) {
    return prev;
  }
  return {
    width: Math.round(clampNumber(measured.width, bounds.minW, bounds.maxW, prev.width)),
    height: Math.round(clampNumber(measured.height, bounds.minH, bounds.maxH, prev.height)),
    maximized: false,
  };
}

export function sameWindowLayout(a: WindowLayout, b: WindowLayout): boolean {
  return (
    a.maximized === b.maximized &&
    Math.abs(a.width - b.width) <= 0.5 &&
    Math.abs(a.height - b.height) <= 0.5
  );
}

/** 设置页左侧导航宽度钳位：既不小于 108px，也不挤压右侧内容区（至少留 360px） */
export function clampNavWidth(width: unknown, containerWidth?: number): number {
  const maxByContainer =
    typeof containerWidth === "number" && Number.isFinite(containerWidth) && containerWidth > 0
      ? Math.max(SETTINGS_NAV_RANGE.min, containerWidth - SETTINGS_NAV_RANGE.minContent)
      : SETTINGS_NAV_RANGE.max;
  const max = Math.min(SETTINGS_NAV_RANGE.max, maxByContainer);
  return Math.round(clampNumber(width, SETTINGS_NAV_RANGE.min, max, DEFAULT_SETTINGS_NAV_WIDTH));
}

/** 输入翻译窗宽屏双栏比例钳位（原文占比 28% ~ 72%） */
export function clampSplitRatio(ratio: unknown): number {
  const v = clampNumber(
    ratio,
    INPUT_SPLIT_RANGE.min,
    INPUT_SPLIT_RANGE.max,
    DEFAULT_INPUT_SPLIT_RATIO
  );
  return Math.round(v * 1000) / 1000;
}

/** 按水平拖动位移计算新的双栏比例 */
export function ratioFromSplitDrag(
  startRatio: number,
  deltaX: number,
  containerWidth: number
): number {
  if (!Number.isFinite(containerWidth) || containerWidth <= 0) {
    return clampSplitRatio(startRatio);
  }
  return clampSplitRatio(startRatio + deltaX / containerWidth);
}
