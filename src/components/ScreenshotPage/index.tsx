import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import s from "./index.module.css";

/** 全屏遮罩框选页：触发瞬间把快照铺成背景，框选对着定格画面（选区外变暗）；
 *  松手后后端按同一份快照裁剪，所见即所得 */
export default function ScreenshotPage() {
  // 选区：起点 + 当前点（CSS 像素，窗口内坐标）
  const [sel, setSel] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  // 定格背景：触发瞬间的快照（data URL）；空 = 后端编码失败，退回透明遮罩对实时桌面
  const [frozen, setFrozen] = useState("");
  const dragging = useRef(false);
  // 松手已交给 finish（后端会隐藏本窗口，隐藏引发的 blur 不是用户取消），此时 blur 不再 cancel
  const finished = useRef(false);
  // 会话序号：快速按 Alt+S 后立刻按 Esc 取消时，拦截晚到的 img.decode() 不把旧图写回 state
  const sessionSeq = useRef(0);
  // 快照真实物理像素宽高（用于混合 DPI 多屏下按视口比例精确换算裁剪坐标）
  const snapSize = useRef<{ w: number; h: number } | null>(null);

  // screenshot-meta / screenshot-start：记录快照物理尺寸并把定格画面换上。
  // 不碰 sel/dragging：用户可能已经开始拖框了，重置会把选区打断
  useEffect(() => {
    let disposed = false;
    let unlistenMeta: (() => void) | undefined;
    let unlistenStart: (() => void) | undefined;

    listen<{ width?: number; height?: number }>("screenshot-meta", (e) => {
      const { width, height } = e.payload;
      if (width && height && width > 0 && height > 0) {
        snapSize.current = { w: width, h: height };
      }
    }).then((fn) => {
      if (disposed) fn();
      else unlistenMeta = fn;
    });

    listen<{ image?: string; width?: number; height?: number }>("screenshot-start", async (e) => {
      const { image = "", width, height } = e.payload;
      if (width && height && width > 0 && height > 0) {
        snapSize.current = { w: width, h: height };
      }
      if (!image) return;
      const mySeq = sessionSeq.current;
      try {
        const img = new Image();
        img.src = image;
        await img.decode(); // 先解码再换上，替换时不会闪出一帧空白
      } catch {
        // 解码失败就直接换：背景铺不上也只是保持暗罩，不会亮闪
      }
      // 解码期间若会话已取消或结束，绝不把过期的旧图写回 state（防止下次截图闪旧图）
      if (disposed || sessionSeq.current !== mySeq) return;
      flushSync(() => setFrozen(image));
    }).then((fn) => {
      if (disposed) fn(); // 晚到的订阅：立刻退订，不留泄漏
      else unlistenStart = fn;
    });

    return () => {
      disposed = true;
      unlistenMeta?.();
      unlistenStart?.();
    };
  }, []);

  // ESC / 窗口失焦 → 取消本次截图会话（窗口隐藏后事件不会再触发）
  useEffect(() => {
    // 会话结束即递增序号并清掉上一轮画面，拦截在途解码、避免下次闪旧图
    const reset = () => {
      sessionSeq.current++;
      dragging.current = false;
      setSel(null);
      setFrozen("");
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        reset();
        invoke("screenshot_cancel");
      }
    };
    const onBlur = () => {
      reset();
      if (finished.current) {
        finished.current = false; // 下一轮截图会话重新计
        return;
      }
      invoke("screenshot_cancel");
    };
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", onBlur);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", onBlur);
    };
  }, []);

  const onMouseDown = (e: React.MouseEvent) => {
    dragging.current = true;
    setSel({ x0: e.clientX, y0: e.clientY, x1: e.clientX, y1: e.clientY });
  };
  const onMouseMove = (e: React.MouseEvent) => {
    if (!dragging.current) return;
    setSel((s) => (s ? { ...s, x1: e.clientX, y1: e.clientY } : s));
  };
  // 按「快照物理尺寸 / 视口 CSS 尺寸」换算物理像素：遮罩背景铺满 100%×100%，
  // 混合 DPI 多屏（如主屏 150% + 副屏 100%）下比单一 devicePixelRatio 准确得多
  const dpr = window.devicePixelRatio || 1;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const sx = snapSize.current && vw > 0 ? snapSize.current.w / vw : dpr;
  const sy = snapSize.current && vh > 0 ? snapSize.current.h / vh : dpr;
  const onMouseUp = (e: React.MouseEvent) => {
    if (!dragging.current || !sel) return;
    dragging.current = false;
    const s = { ...sel, x1: e.clientX, y1: e.clientY };
    sessionSeq.current++;
    setSel(null);
    setFrozen(""); // 会话结束，别把这一帧留到下一轮
    const x = Math.round(Math.min(s.x0, s.x1) * sx);
    const y = Math.round(Math.min(s.y0, s.y1) * sy);
    const w = Math.round(Math.abs(s.x1 - s.x0) * sx);
    const h = Math.round(Math.abs(s.y1 - s.y0) * sy);
    // 太小的选区视为误触，直接取消；否则交给后端裁剪（后端会隐藏本窗口）
    if (w < 8 || h < 8) {
      invoke("screenshot_cancel");
      return;
    }
    finished.current = true;
    invoke("screenshot_finish", { x, y, w, h });
  };

  return (
    <div
      className={s.mask}
      style={frozen ? { backgroundImage: `url(${frozen})`, backgroundSize: "100% 100%" } : undefined}
      onMouseDown={onMouseDown}
      onMouseMove={onMouseMove}
      onMouseUp={onMouseUp}
    >
      {sel && <div className={s.size} style={{
        left: Math.max(6, Math.min(sel.x0, sel.x1, vw - 180)),
        top: Math.max(4, Math.min(sel.y0, sel.y1) - 32),
      }}>
        {Math.round(Math.abs(sel.x1 - sel.x0) * sx)} × {Math.round(Math.abs(sel.y1 - sel.y0) * sy)}　Esc 取消
      </div>}
      {sel ? (
        <div
          className={s.selection}
          style={{
            left: Math.min(sel.x0, sel.x1),
            top: Math.min(sel.y0, sel.y1),
            width: Math.abs(sel.x1 - sel.x0),
            height: Math.abs(sel.y1 - sel.y0),
          }}
        />
      ) : (
        // 未开始拖拽时整屏变暗，提示已进入截图模式（选区内亮、外暗由 box-shadow 实现）
        <div className={s.selection + " " + s.idle} />
      )}
    </div>
  );
}
