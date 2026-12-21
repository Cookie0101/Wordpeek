import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import s from "./index.module.css";

/**
 * 面板间可拖动垂直分隔条：支持 Pointer Events 实时拖动、双击复位与键盘方向键微调。
 * variant="gutter" 用于设置页侧栏与卡片之间的留白槽；variant="line" 用于输入窗双栏中线。
 */
export default function SplitHandle({
  label,
  valueNow,
  valueMin,
  valueMax,
  variant = "gutter",
  onDragStart,
  onDragDelta,
  onDragEnd,
  onStep,
  onReset,
}: {
  label: string;
  valueNow: number;
  valueMin: number;
  valueMax: number;
  variant?: "gutter" | "line";
  onDragStart?: () => void;
  onDragDelta: (deltaX: number) => void;
  onDragEnd?: () => void;
  onStep: (direction: -1 | 1) => void;
  onReset: () => void;
}) {
  const [dragging, setDragging] = useState(false);
  const startXRef = useRef<number | null>(null);

  const finishDrag = (el: HTMLDivElement, pointerId: number) => {
    if (startXRef.current === null) return;
    startXRef.current = null;
    setDragging(false);
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
    if (el.hasPointerCapture(pointerId)) {
      el.releasePointerCapture(pointerId);
    }
    onDragEnd?.();
  };

  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    startXRef.current = e.clientX;
    setDragging(true);
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    e.currentTarget.setPointerCapture(e.pointerId);
    onDragStart?.();
  };

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (startXRef.current === null) return;
    onDragDelta(e.clientX - startXRef.current);
  };

  const handlePointerUp = (e: PointerEvent<HTMLDivElement>) => {
    finishDrag(e.currentTarget, e.pointerId);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      onStep(-1);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      onStep(1);
    } else if (e.key === "Enter" || e.key === "0") {
      e.preventDefault();
      onReset();
    }
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={Math.round(valueNow)}
      aria-valuemin={Math.round(valueMin)}
      aria-valuemax={Math.round(valueMax)}
      tabIndex={0}
      title={`${label}（拖动调节，双击恢复默认）`}
      className={`${s.handle} ${variant === "line" ? s.line : s.gutter}${dragging ? ` ${s.dragging}` : ""}`}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onDoubleClick={onReset}
      onKeyDown={handleKeyDown}
    >
      <span className={s.bar} aria-hidden="true" />
    </div>
  );
}
