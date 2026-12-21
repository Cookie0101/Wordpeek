import type { ReactNode } from "react";
import s from "./index.module.css";
import { CheckIcon, CopyIcon } from "../icons";

/**
 * 通用内容框：浅灰圆角框 + 框内右上角复制按钮（对齐多源对比行的样式）。
 * Popup 译文/截图原文与译文、输入翻译原文共用，复制体验全应用一致
 */
export default function ContentBox({
  label,
  copied = false,
  onCopy,
  extraActions,
  className = "",
  children,
}: {
  /** 框头标签（如「原文」「译文」），不传则只显示按钮 */
  label?: string;
  copied?: boolean;
  onCopy?: () => void;
  /** 框头右侧额外操作按钮（如生词本星标收藏） */
  extraActions?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={s.box + " " + className}>
      {(label || onCopy || extraActions) && (
        <div className={s.head}>
          {label && <span className={s.label}>{label}</span>}
          <span className={s.actions}>
            {extraActions}
            {onCopy && (
              <button
                type="button"
                className={"icon-btn" + (copied ? " ok" : "")}
                aria-label="复制译文" title="复制译文 (Ctrl+Shift+C)"
                onClick={onCopy}
              >
                {copied ? <CheckIcon /> : <CopyIcon />}
              </button>
            )}
          </span>
        </div>
      )}
      {children}
    </div>
  );
}
