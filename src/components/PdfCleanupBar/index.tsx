import type { MouseEvent } from "react";
import {
  formatCleanupSummary,
  type PdfCleanupState,
} from "../../lib/pdfText";
import s from "./index.module.css";

interface Props {
  state: PdfCleanupState;
  onTogglePreview: () => void;
  onClosePreview: () => void;
  onApply: () => void;
  onRestore: () => void;
  /** 翻译请求进行中时禁用应用/还原，避免重复提交；预览对比仍随时可用 */
  disabled?: boolean;
}

/**
 * PDF 论文文本整理条（待整理态 / 已整理态 / 已还原态 + 可展开整理前后对比预览）。
 * Popup（划词/截图）与 InputPage 共用，完全基于全局设计 token，不硬编码颜色。
 */
export default function PdfCleanupBar({
  state,
  onTogglePreview,
  onClosePreview,
  onApply,
  onRestore,
  disabled = false,
}: Props) {
  if (state.mode === "idle") return null;

  const summary = formatCleanupSummary(state.stats, state.mode);
  const badgeText =
    state.mode === "available"
      ? "PDF 整理"
      : state.mode === "applied"
        ? "已整理"
        : "原文";
  const previewLabel = state.previewOpen
    ? "收起预览"
    : state.mode === "available"
      ? "预览整理"
      : "预览对比";

  // 阻止鼠标按下时提前抢走 SourceBox 焦点触发 onBlur 重译，键盘 Tab+Enter 仍完全可用
  const keepInputFocus = (e: MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
  };

  return (
    <div className={s.wrap} role="region" aria-label="PDF 文本整理">
      <div className={s.row}>
        <div className={s.info}>
          <span
            className={`${s.badge} ${state.mode === "available" ? s.badgeAccent : ""}`}
          >
            {badgeText}
          </span>
          <span className={s.summary} title={summary}>
            {summary}
          </span>
        </div>

        <div className={s.actions}>
          <button
            type="button"
            className={s.btn}
            aria-expanded={state.previewOpen}
            onMouseDown={keepInputFocus}
            onClick={onTogglePreview}
          >
            {previewLabel}
          </button>

          {state.mode === "applied" ? (
            <button
              type="button"
              className={s.btn}
              disabled={disabled}
              onMouseDown={keepInputFocus}
              onClick={onRestore}
            >
              还原原文
            </button>
          ) : (
            <button
              type="button"
              className={`${s.btn} ${s.btnAccent}`}
              disabled={disabled}
              onMouseDown={keepInputFocus}
              onClick={onApply}
            >
              应用整理
            </button>
          )}
        </div>
      </div>

      {state.previewOpen && (
        <div className={s.preview}>
          <div className={s.previewBlock}>
            <div className={s.previewLabel}>整理前原文</div>
            <pre className={s.previewText}>{state.rawText}</pre>
          </div>
          <div className={s.previewBlock}>
            <div className={s.previewLabel}>整理后预览</div>
            <pre className={`${s.previewText} ${s.previewCleaned}`}>
              {state.cleanedText}
            </pre>
          </div>
          <div className={s.previewFooter}>
            {state.mode === "applied" ? (
              <>
                <button
                  type="button"
                  className={s.btn}
                  onMouseDown={keepInputFocus}
                  onClick={onClosePreview}
                >
                  收起
                </button>
                <button
                  type="button"
                  className={s.btn}
                  disabled={disabled}
                  onMouseDown={keepInputFocus}
                  onClick={onRestore}
                >
                  还原原文
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className={s.btn}
                  onMouseDown={keepInputFocus}
                  onClick={onClosePreview}
                >
                  取消
                </button>
                <button
                  type="button"
                  className={`${s.btn} ${s.btnAccent}`}
                  disabled={disabled}
                  onMouseDown={keepInputFocus}
                  onClick={onApply}
                >
                  应用整理
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
