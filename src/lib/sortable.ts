/**
 * 指针拖拽排序的纯几何计算：支持等高和不等高（如展开的手风琴行）列表。
 */

export interface SortItemRect {
  top: number;
  height: number;
}

/** 限制拖拽垂直偏移在可排序组范围内（保留少量弹性余量，避免卡片拖飞出边界） */
export function clampDragDeltaY(
  rects: SortItemRect[],
  fromIndex: number,
  rawDeltaY: number,
  overscroll = 8
): number {
  if (rects.length === 0 || fromIndex < 0 || fromIndex >= rects.length) return 0;
  const first = rects[0];
  const last = rects[rects.length - 1];
  const cur = rects[fromIndex];
  const minDelta = first.top - cur.top - overscroll;
  const maxDelta = last.top + last.height - (cur.top + cur.height) + overscroll;
  return Math.min(maxDelta, Math.max(minDelta, rawDeltaY));
}

/**
 * 计算拖拽项的目标落位索引：
 * 以指针锚点（或拖拽项中心）跨过兄弟行中线为切换阈值，上下方向均严格单调，不会在边界来回抖动。
 */
export function computeOverIndex(
  rects: SortItemRect[],
  fromIndex: number,
  deltaY: number,
  anchorOffsetInItem?: number
): number {
  const n = rects.length;
  if (n <= 1 || fromIndex < 0 || fromIndex >= n) return fromIndex;
  const cur = rects[fromIndex];
  const offset =
    typeof anchorOffsetInItem === "number" && Number.isFinite(anchorOffsetInItem)
      ? Math.min(cur.height, Math.max(0, anchorOffsetInItem))
      : cur.height / 2;
  const probeY = cur.top + offset + deltaY;

  if (deltaY > 0) {
    let over = fromIndex;
    for (let i = fromIndex + 1; i < n; i++) {
      const mid = rects[i].top + rects[i].height / 2;
      if (probeY > mid) over = i;
      else break;
    }
    return over;
  }
  if (deltaY < 0) {
    let over = fromIndex;
    for (let i = fromIndex - 1; i >= 0; i--) {
      const mid = rects[i].top + rects[i].height / 2;
      if (probeY < mid) over = i;
      else break;
    }
    return over;
  }
  return fromIndex;
}

/** 计算被拖行在列表中的实际步距（兼容行间 1px 分隔线或间距） */
export function itemPitch(rects: SortItemRect[], fromIndex: number): number {
  if (fromIndex < 0 || fromIndex >= rects.length) return 0;
  if (fromIndex + 1 < rects.length) {
    const gap = rects[fromIndex + 1].top - rects[fromIndex].top;
    if (gap > 0) return gap;
  }
  if (fromIndex > 0) {
    const gap =
      rects[fromIndex].top + rects[fromIndex].height - (rects[fromIndex - 1].top + rects[fromIndex - 1].height);
    if (gap > 0) return gap;
  }
  return rects[fromIndex].height;
}

/** 计算某兄弟行在 fromIndex → overIndex 时的实时让位位移（px） */
export function computeSiblingShiftY(
  rects: SortItemRect[],
  fromIndex: number,
  overIndex: number,
  index: number
): number {
  if (fromIndex === overIndex || index === fromIndex) return 0;
  const pitch = itemPitch(rects, fromIndex);
  if (fromIndex < overIndex && index > fromIndex && index <= overIndex) {
    return -pitch;
  }
  if (fromIndex > overIndex && index >= overIndex && index < fromIndex) {
    return pitch;
  }
  return 0;
}
