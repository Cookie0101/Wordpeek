import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  clampDragDeltaY,
  computeOverIndex,
  computeSiblingShiftY,
  type SortItemRect,
} from "../lib/sortable";

export interface ActiveDragState {
  listId: string;
  fromIndex: number;
  overIndex: number;
  rects: SortItemRect[];
}

interface PendingSession {
  listId: string;
  listEl: HTMLElement;
  itemEl: HTMLElement;
  fromIndex: number;
  pointerId: number;
  startY: number;
  threshold: number;
  anchorOffsetInItem: number;
  rects: SortItemRect[];
  move: (index: number, delta: number) => void;
  active: boolean;
  overIndex: number;
  deltaY: number;
}

const INTERACTIVE_SELECTOR = "input, select, textarea, label, a, [data-no-drag]";

/**
 * 基于 Pointer Events 的现代列表拖拽排序：
 * - 被拖行跟手悬浮（直接写 transform，零帧延迟），不出现 HTML5 拖拽残影；
 * - 经过兄弟行时实时丝滑让位（CSS transform 过渡）；
 * - 超过微距阈值才进入拖拽，不干扰点击展开、开关、下拉和输入框；
 * - 支持 Esc 取消，并保留聚焦手柄后的上下方向键排序。
 */
export function usePointerSort() {
  const [active, setActive] = useState<ActiveDragState | null>(null);
  const sessionRef = useRef<PendingSession | null>(null);

  useEffect(() => {
    const cleanup = (commit: boolean) => {
      const sess = sessionRef.current;
      if (!sess) return;
      sessionRef.current = null;

      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", onUp, true);
      window.removeEventListener("pointercancel", onCancel, true);
      window.removeEventListener("keydown", onKeyDown, true);

      if (!sess.active) return;

      sess.itemEl.style.transform = "";
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      setActive(null);

      // 吞掉拖拽松手紧随其后的 click，避免误触发整行按钮展开/收起
      const swallowClick = (ev: MouseEvent) => {
        ev.preventDefault();
        ev.stopPropagation();
      };
      window.addEventListener("click", swallowClick, true);
      window.setTimeout(() => window.removeEventListener("click", swallowClick, true), 0);

      if (commit && sess.overIndex !== sess.fromIndex) {
        sess.move(sess.fromIndex, sess.overIndex - sess.fromIndex);
      }
    };

    const onMove = (e: PointerEvent) => {
      const sess = sessionRef.current;
      if (!sess || e.pointerId !== sess.pointerId) return;
      const rawDy = e.clientY - sess.startY;
      if (!sess.active) {
        if (Math.abs(rawDy) < sess.threshold) return;
        sess.active = true;
        document.body.style.cursor = "grabbing";
        document.body.style.userSelect = "none";
        setActive({
          listId: sess.listId,
          fromIndex: sess.fromIndex,
          overIndex: sess.fromIndex,
          rects: sess.rects,
        });
      }

      e.preventDefault();
      const clampedDy = clampDragDeltaY(sess.rects, sess.fromIndex, rawDy);
      sess.deltaY = clampedDy;
      const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      sess.itemEl.style.transform = reducedMotion
        ? `translate3d(0, ${clampedDy}px, 0)`
        : `translate3d(0, ${clampedDy}px, 0) scale(1.012)`;

      const nextOver = computeOverIndex(
        sess.rects,
        sess.fromIndex,
        clampedDy,
        sess.anchorOffsetInItem
      );
      if (nextOver !== sess.overIndex) {
        sess.overIndex = nextOver;
        setActive((prev) =>
          prev && prev.listId === sess.listId ? { ...prev, overIndex: nextOver } : prev
        );
      }
    };

    const onUp = (e: PointerEvent) => {
      const sess = sessionRef.current;
      if (!sess || e.pointerId !== sess.pointerId) return;
      cleanup(true);
    };

    const onCancel = (e: PointerEvent) => {
      const sess = sessionRef.current;
      if (!sess || e.pointerId !== sess.pointerId) return;
      cleanup(false);
    };

    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape" && sessionRef.current?.active) {
        e.preventDefault();
        cleanup(false);
      }
    };

    // 通过 ref 暴露给 pointerdown 绑定器
    handlersRef.current = { onMove, onUp, onCancel, onKeyDown };

    return () => {
      cleanup(false);
    };
  }, []);

  const handlersRef = useRef<{
    onMove: (e: PointerEvent) => void;
    onUp: (e: PointerEvent) => void;
    onCancel: (e: PointerEvent) => void;
    onKeyDown: (e: globalThis.KeyboardEvent) => void;
  } | null>(null);

  const bindList = (
    listId: string,
    sortableCount: number,
    disabled: boolean,
    move: (index: number, delta: number) => void
  ) => ({
    onPointerDown(e: ReactPointerEvent<HTMLElement>) {
      if (disabled || sortableCount <= 1 || e.button !== 0 || sessionRef.current) return;
      const target = e.target as HTMLElement | null;
      if (!target) return;

      const onGrip = Boolean(target.closest("[data-sort-grip]"));
      // 展开面板正文或交互控件（输入框、开关、下拉、删除/清空按钮）上绝不起拖
      if (!onGrip) {
        if (target.closest(INTERACTIVE_SELECTOR)) return;
        const rowHead = target.closest("[data-sort-handle-area]");
        if (!rowHead) return;
      }

      const listEl = e.currentTarget;
      const children = Array.from(listEl.children).slice(0, sortableCount) as HTMLElement[];
      const itemEl = children.find((child) => child.contains(target));
      if (!itemEl) return;

      const fromIndex = children.indexOf(itemEl);
      if (fromIndex < 0 || fromIndex >= sortableCount) return;

      const rects: SortItemRect[] = children.map((el) => {
        const r = el.getBoundingClientRect();
        return { top: r.top, height: r.height };
      });
      const itemRect = rects[fromIndex];
      const handlers = handlersRef.current;
      if (!handlers) return;

      if (onGrip) {
        // 阻止点击手柄时选中相邻文字
        e.preventDefault();
      }

      sessionRef.current = {
        listId,
        listEl,
        itemEl,
        fromIndex,
        pointerId: e.pointerId,
        startY: e.clientY,
        threshold: onGrip ? 3 : 6,
        anchorOffsetInItem: e.clientY - itemRect.top,
        rects,
        move,
        active: false,
        overIndex: fromIndex,
        deltaY: 0,
      };

      window.addEventListener("pointermove", handlers.onMove, true);
      window.addEventListener("pointerup", handlers.onUp, true);
      window.addEventListener("pointercancel", handlers.onCancel, true);
      window.addEventListener("keydown", handlers.onKeyDown, true);
    },

    onKeyDown(e: KeyboardEvent<HTMLElement>) {
      if (disabled || sortableCount <= 1) return;
      const target = e.target as HTMLElement | null;
      if (!target || !target.hasAttribute("data-sort-grip")) return;
      if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
      const listEl = e.currentTarget;
      const children = Array.from(listEl.children).slice(0, sortableCount) as HTMLElement[];
      const itemEl = children.find((child) => child.contains(target));
      if (!itemEl) return;
      const index = children.indexOf(itemEl);
      const delta = e.key === "ArrowUp" ? -1 : 1;
      const nextIndex = index + delta;
      if (nextIndex < 0 || nextIndex >= sortableCount) return;
      e.preventDefault();
      move(index, delta);
      requestAnimationFrame(() => {
        const nextRow = listEl.children[nextIndex] as HTMLElement | undefined;
        nextRow?.querySelector<HTMLElement>("[data-sort-grip]")?.focus();
      });
    },
  });

  const isListDragging = (listId: string) => active?.listId === listId;

  const getItemProps = (listId: string, index: number): {
    dragging: boolean;
    sorting: boolean;
    style: CSSProperties | undefined;
  } => {
    if (!active || active.listId !== listId) {
      return { dragging: false, sorting: false, style: undefined };
    }
    if (index === active.fromIndex) {
      return { dragging: true, sorting: true, style: undefined };
    }
    const shiftY = computeSiblingShiftY(active.rects, active.fromIndex, active.overIndex, index);
    return {
      dragging: false,
      sorting: true,
      style: {
        transform: shiftY ? `translate3d(0, ${shiftY}px, 0)` : "translate3d(0, 0, 0)",
      },
    };
  };

  return { bindList, isListDragging, getItemProps };
}
