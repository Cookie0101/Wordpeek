import { useEffect, useRef, useState } from "react";
import s from "./index.module.css";

const IS_MAC = navigator.userAgent.includes("Macintosh");

/** 存的是跨平台的 Ctrl/Alt/Shift/Super，展示时按平台换成用户键盘上的字（mac 上 Alt 是 Option、Super 是 Cmd） */
const MAC_MOD_LABEL: Record<string, string> = { Alt: "⌥ Option", Super: "⌘ Cmd" };
export const displayHotkey = (v: string) =>
  IS_MAC ? v.split("+").map((p) => MAC_MOD_LABEL[p] ?? p).join(" + ") : v.split("+").join(" + ");

function formatMods(e: KeyboardEvent): string[] {
  const parts: string[] = [];
  if (e.ctrlKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  if (e.metaKey) parts.push("Super");
  return parts;
}

export interface HotkeyRecorderProps {
  value: string;
  recording: boolean;
  conflict?: boolean;
  disabled?: boolean;
  onStart: () => void;
  onCancel: () => void;
  onChange: (next: string) => void;
  onError?: (msg: string) => void;
}

/** 受控快捷键录制按钮：全局同一时刻只允许一个录制框生效，点击外部或 Esc 自动退出；
 *  按住修饰键时实时预览（如 Ctrl + ...），用 e.code 避免中文输入法吞键 */
export default function HotkeyRecorder({
  value,
  recording,
  conflict = false,
  disabled = false,
  onStart,
  onCancel,
  onChange,
  onError,
}: HotkeyRecorderProps) {
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const [heldMods, setHeldMods] = useState<string[]>([]);

  useEffect(() => {
    if (!recording) {
      setHeldMods([]);
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.code === "Escape") {
        onError?.("");
        onCancel();
        return;
      }
      const parts = formatMods(e);
      // 修饰键单独按下时实时预览已按下的修饰键，等待主键
      if (/^(Control|Alt|Shift|Meta)(Left|Right)?$/.test(e.code)) {
        setHeldMods(parts);
        onError?.("");
        return;
      }

      let keyName: string | null = null;
      if (/^Key[A-Z]$/.test(e.code)) keyName = e.code.slice(3);
      else if (/^Digit[0-9]$/.test(e.code)) keyName = e.code.slice(5);
      else if (/^F([1-9]|1[0-2])$/.test(e.code)) keyName = e.code;

      if (!keyName) {
        onError?.("不支持该按键，请使用字母、数字或 F1–F12");
        return;
      }
      if (parts.length === 0) {
        onError?.(
          IS_MAC
            ? "需包含修饰键（Control / ⌥ Option / Shift / ⌘ Cmd）"
            : "需包含修饰键（Ctrl / Alt / Shift）"
        );
        return;
      }
      onError?.("");
      onChange([...parts, keyName].join("+"));
    };

    const onKeyUp = (e: KeyboardEvent) => {
      setHeldMods(formatMods(e));
    };

    // 点到当前录制按钮之外的任何地方 = 取消录制（修复原实现点击另一输入框不退出的 Bug）
    const onMouseDown = (e: MouseEvent) => {
      if (!btnRef.current?.contains(e.target as Node)) {
        onError?.("");
        onCancel();
      }
    };

    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("keyup", onKeyUp, true);
    document.addEventListener("mousedown", onMouseDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("keyup", onKeyUp, true);
      document.removeEventListener("mousedown", onMouseDown, true);
    };
  }, [recording, onCancel, onChange, onError]);

  const cls = [
    s.btn,
    recording ? s.recording : "",
    !recording && conflict ? s.conflict : "",
  ]
    .filter(Boolean)
    .join(" ");

  const label = recording
    ? heldMods.length > 0
      ? `${displayHotkey(heldMods.join("+"))} + …`
      : "请按组合键…"
    : displayHotkey(value);

  return (
    <button
      ref={btnRef}
      type="button"
      className={cls}
      disabled={disabled}
      title={recording ? "按下新组合键，按 Esc 取消" : "点击修改快捷键"}
      onClick={() => {
        if (recording) {
          onError?.("");
          onCancel();
        } else {
          onStart();
        }
      }}
    >
      {label}
    </button>
  );
}
