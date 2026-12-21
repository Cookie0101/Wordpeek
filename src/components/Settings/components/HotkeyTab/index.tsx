import { useCallback, useEffect, useRef, useState } from "react";
import type { ConfigForm, HotkeyField } from "../../../../hooks/useConfigForm";
import { IS_MAC } from "../../../../hooks/useConfigForm";
import { pauseHotkeys, resumeHotkeys } from "../../../../lib/config";
import HotkeyRecorder, { displayHotkey } from "../../../HotkeyRecorder";
import s from "../../index.module.css";

/** 「快捷键」页：分组展示划词触发（含轻提示开关）与更多翻译方式；
 *  点击右侧按键即刻录制（期间暂停全局热键防误触），录完自动检重并即时生效 */
export default function HotkeyTab({ f, jump }: { f: ConfigForm; jump?: { tab: number } }) {
  const [system, setSystem] = useState(false);
  const [activeId, setActiveId] = useState<HotkeyField | null>(null);
  const [recordError, setRecordError] = useState("");
  // 记录后端热键是否已被暂停：保存成功时 save_settings 已重新注册，只需在取消或卸载时恢复
  const pausedRef = useRef(false);

  const startRecord = useCallback((id: HotkeyField) => {
    setRecordError("");
    f.setSaveError("");
    setActiveId(id);
    if (!pausedRef.current) {
      pausedRef.current = true;
      pauseHotkeys().catch(() => {});
    }
  }, [f]);

  const cancelRecord = useCallback(() => {
    setActiveId(null);
    if (pausedRef.current) {
      pausedRef.current = false;
      resumeHotkeys().catch(() => {});
    }
  }, []);

  const commitRecord = useCallback(
    async (id: HotkeyField, nextValue: string) => {
      const err = await f.updateHotkey(id, nextValue);
      if (err) {
        // 冲突时保持录制态或退出并恢复旧热键，让用户一眼看到原因
        setRecordError(err);
        setActiveId(null);
        if (pausedRef.current) {
          pausedRef.current = false;
          resumeHotkeys().catch(() => {});
        }
        return;
      }
      setRecordError("");
      setActiveId(null);
      // save_settings 内部已调用 register_hotkeys，直接清标记即可
      pausedRef.current = false;
    },
    [f]
  );

  // 切走 tab 或关闭设置窗时，若仍在录制态务必恢复全局热键
  useEffect(() => {
    return () => {
      if (pausedRef.current) {
        pausedRef.current = false;
        resumeHotkeys().catch(() => {});
      }
    };
  }, []);

  const isFailed = (hk: string) =>
    f.failedHotkeys.some((x) => x.trim().toLowerCase() === hk.trim().toLowerCase());

  const statusError = recordError || f.saveError;

  useEffect(() => { if (jump) { cancelRecord(); setSystem(jump.tab === 1); } }, [jump]);

  return (
    <>
      {f.failedHotkeys.length > 0 && (
        <div className={s.warnBanner} role="alert">
          快捷键 <strong>{f.failedHotkeys.map(displayHotkey).join("、")}</strong>{" "}
          注册失败（可能被其他程序占用），点击下方对应按钮即可更换。
        </div>
      )}

      <div className={s.tabs} role="group" aria-label="常规设置分类">
        <button aria-pressed={!system} onClick={() => setSystem(false)}>快捷键</button>
        <button aria-pressed={system} onClick={() => { cancelRecord(); setSystem(true); }}>常规</button>
      </div>
      <section hidden={system} className={s.sourcePanel}>
      <div className={s.groupTitle}>划词触发</div>
      <div className={s.accList}>
        <div className={`${s.accItem} ${s.permItem}`}>
          <div className={s.settingRow}>
            <div className={s.settingMeta}>
              <div className={s.settingName}>划词直接翻译</div>
              <div className={s.settingDesc}>选中文字后直接打开翻译卡片</div>
            </div>
            <HotkeyRecorder
              value={f.hotkey}
              recording={activeId === "hotkey"}
              conflict={isFailed(f.hotkey)}
              disabled={f.loadFailed}
              onStart={() => startRecord("hotkey")}
              onCancel={cancelRecord}
              onChange={(v) => commitRecord("hotkey", v)}
              onError={setRecordError}
            />
          </div>
        </div>

        <div className={`${s.accItem} ${s.permItem}`}>
          <div className={s.settingRow}>
            <div className={s.settingMeta}>
              <div className={s.settingName}>开关划词小点</div>
              <div className={s.settingDesc}>无需打开设置即可切换</div>
            </div>
            <HotkeyRecorder
              value={f.iconHotkey}
              recording={activeId === "iconHotkey"}
              conflict={isFailed(f.iconHotkey)}
              disabled={f.loadFailed}
              onStart={() => startRecord("iconHotkey")}
              onCancel={cancelRecord}
              onChange={(v) => commitRecord("iconHotkey", v)}
              onError={setRecordError}
            />
          </div>
        </div>
      </div>

      <div className={s.groupTitle}>更多翻译方式</div>
      <div className={s.accList}>
        <div className={`${s.accItem} ${s.permItem}`}>
          <div className={s.settingRow}>
            <div className={s.settingMeta}>
              <div className={s.settingName}>输入翻译</div>
              <div className={s.settingDesc}>打开输入框，输入或粘贴文本</div>
            </div>
            <HotkeyRecorder
              value={f.inputHotkey}
              recording={activeId === "inputHotkey"}
              conflict={isFailed(f.inputHotkey)}
              disabled={f.loadFailed}
              onStart={() => startRecord("inputHotkey")}
              onCancel={cancelRecord}
              onChange={(v) => commitRecord("inputHotkey", v)}
              onError={setRecordError}
            />
          </div>
        </div>

        <div className={`${s.accItem} ${s.permItem}`}>
          <div className={s.settingRow}>
            <div className={s.settingMeta}>
              <div className={s.settingName}>截图翻译</div>
              <div className={s.settingDesc}>框选屏幕区域，识别文字后自动翻译</div>
            </div>
            <HotkeyRecorder
              value={f.screenshotHotkey}
              recording={activeId === "screenshotHotkey"}
              conflict={isFailed(f.screenshotHotkey)}
              disabled={f.loadFailed}
              onStart={() => startRecord("screenshotHotkey")}
              onCancel={cancelRecord}
              onChange={(v) => commitRecord("screenshotHotkey", v)}
              onError={setRecordError}
            />
          </div>
        </div>
      </div>

      </section>
      <section hidden={!system} className={s.sourcePanel}>
      <div className={s.accList}>
        <div className={`${s.accItem} ${s.permItem}`}>
          <div className={s.settingRow}>
            <div className={s.settingMeta}>
              <div className={s.settingName}>划词轻提示（悬停小点）</div>
              <div className={s.settingDesc}>选中文字松手后在光标旁弹出小点，靠近或点击即译</div>
            </div>
            <label className={s.switch} title={f.selectionDot ? "关闭划词轻提示" : "开启划词轻提示"}>
              <input
                type="checkbox"
                aria-label="划词轻提示"
                checked={f.selectionDot}
                disabled={f.loadFailed}
                onChange={(e) => f.toggleSelectionDot(e.target.checked)}
              />
            </label>
          </div>
        </div>

        <div className={`${s.accItem} ${s.permItem}`}>
          <div className={s.settingRow}>
            <div className={s.settingMeta}>
              <div className={s.settingName}>开机自动启动</div>
              <div className={s.settingDesc}>登录系统时自动在后台静默启动 Wordpeek</div>
            </div>
            <label className={s.switch} title={f.autostart ? "关闭开机自启" : "开启开机自启"}>
              <input
                type="checkbox"
                aria-label="开机自动启动"
                checked={f.autostart}
                disabled={f.loadFailed}
                onChange={(e) => f.toggleAutostart(e.target.checked)}
              />
            </label>
          </div>
        </div>
      </div>

      </section>
      <div className={s.hotkeyFooter}>
        <div className={s.hotkeyStatus}>
          {activeId ? (
            <span className={s.recordingTip}>
              请按下新组合键（需含 {IS_MAC ? "Control / Option / Shift / Cmd" : "Ctrl / Alt / Shift"}），按 Esc 取消
            </span>
          ) : statusError ? (
            <span className={s.saveErrorInline}>{statusError}</span>
          ) : f.saved ? (
            <span className={s.savedTip}>已保存并生效</span>
          ) : (
            <span className={s.guideTip}>
              修改后自动生效 · 托盘左键开设置，右键切轻提示
            </span>
          )}
        </div>
        <button
          type="button"
          className={s.updateBtn}
          hidden={system}
          disabled={f.loadFailed || f.isDefaultHotkeys || activeId !== null}
          onClick={() => {
            setRecordError("");
            f.resetHotkeys();
          }}
        >
          重置快捷键
        </button>
      </div>
    </>
  );
}
