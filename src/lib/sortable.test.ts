import test from "node:test";
import assert from "node:assert/strict";
import {
  clampDragDeltaY,
  computeOverIndex,
  computeSiblingShiftY,
  type SortItemRect,
} from "./sortable.ts";

const UNIFORM_RECTS: SortItemRect[] = [
  { top: 0, height: 50 },
  { top: 50, height: 50 },
  { top: 100, height: 50 },
  { top: 150, height: 50 },
];

test("computeOverIndex 与 computeSiblingShiftY 在等高列表上下拖动时平滑让位", () => {
  // 从第 0 行向下拖过第 1 行中线（75），未过第 2 行中线（125）
  assert.equal(computeOverIndex(UNIFORM_RECTS, 0, 52), 1);
  assert.equal(computeSiblingShiftY(UNIFORM_RECTS, 0, 1, 1), -50);
  assert.equal(computeSiblingShiftY(UNIFORM_RECTS, 0, 1, 2), 0);

  // 继续向下拖过第 2、3 行中线
  assert.equal(computeOverIndex(UNIFORM_RECTS, 0, 160), 3);
  assert.equal(computeSiblingShiftY(UNIFORM_RECTS, 0, 3, 1), -50);
  assert.equal(computeSiblingShiftY(UNIFORM_RECTS, 0, 3, 2), -50);
  assert.equal(computeSiblingShiftY(UNIFORM_RECTS, 0, 3, 3), -50);

  // 从第 3 行向上拖过第 1 行中线（75），未过第 0 行中线（25）
  assert.equal(computeOverIndex(UNIFORM_RECTS, 3, -110), 1);
  assert.equal(computeSiblingShiftY(UNIFORM_RECTS, 3, 1, 0), 0);
  assert.equal(computeSiblingShiftY(UNIFORM_RECTS, 3, 1, 1), 50);
  assert.equal(computeSiblingShiftY(UNIFORM_RECTS, 3, 1, 2), 50);
});

test("computeOverIndex 与 clampDragDeltaY 正确处理展开后的不等高行", () => {
  // 第 0 行展开高 200，第 1、2 行高 50
  const rects: SortItemRect[] = [
    { top: 100, height: 200 },
    { top: 300, height: 50 },
    { top: 350, height: 50 },
  ];
  // 按住第 0 行标题区（距顶 24px）向下拖到第 1 行中线（325）下方
  assert.equal(computeOverIndex(rects, 0, 210, 24), 1);
  assert.equal(computeSiblingShiftY(rects, 0, 1, 1), -200);

  // 向下拖拽偏移被限制在列表底部 + 8px 弹性余量内
  assert.equal(clampDragDeltaY(rects, 0, 500, 8), 108);
  assert.equal(clampDragDeltaY(rects, 0, -200, 8), -8);
});
