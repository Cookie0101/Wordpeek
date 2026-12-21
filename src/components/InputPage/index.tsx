import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { WordInfo } from "../../types";
import { useAutoFitWindow } from "../../hooks/useAutoFitWindow";
import SourceCompare from "../SourceCompare";
import type { CompareRow } from "../SourceCompare";
import SourceBox from "../SourceBox";
import { useTranslationFeedback, useCopyTranslation } from "../../hooks/useTranslationFeedback";
import LoadingOverlay from "../LoadingOverlay";
import TranslateBar from "../TranslateBar";
import PdfCleanupBar from "../PdfCleanupBar";
import Phonetic from "../Phonetic";
import DictContent from "../DictContent";
import DictPop from "../DictPop";
import GlossaryHits from "../GlossaryHits";
import { sourceLabel } from "../../lib/sourceLabels";
import {
  applyCleanup,
  createIdleCleanupState,
  restoreOriginal,
  syncCleanupStateForInput,
  toggleCleanupPreview,
  type PdfCleanupState,
} from "../../lib/pdfText";
import { StarIcon } from "../icons";
import {
  buildStudyPayloadFromWordInfo,
  isVocabSaved,
  recordHistory,
  toggleVocab,
} from "../../lib/vocab";
import s from "./index.module.css";

/** 输入翻译窗口（?page=input）：打字/粘贴 → 默认翻译；切换目标语言即时重译，Esc 快速关闭 */
export default function InputPage() {
  const { source: pendingSource, progress } = useTranslationFeedback();
  const [text, setText] = useState("");
  const [autoRun, setAutoRun] = useState(false);
  const [composing, setComposing] = useState(false);
  const [cleared, setCleared] = useState("");
  const [mode, setMode] = useState<"auto" | "en" | "zh">("auto");
  // 默认源（有道/必应）的结果，单独一行排在最前
  const [defaultInfo, setDefaultInfo] = useState<WordInfo | null>(null);
  // 与当前 defaultInfo 对应的查询原文，供收藏状态同步与术语命中高亮准确对齐
  const [lookedText, setLookedText] = useState("");
  const [savedVocab, setSavedVocab] = useState(false);
  const vocabBusyRef = useRef(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [pdfCleanup, setPdfCleanup] = useState<PdfCleanupState>(createIdleCleanupState);
  const [copiedKey, setCopiedKey] = useState("");
  const copiedTimerRef = useRef<number | undefined>(undefined);
  // chrome=33（.input-layout 上下 padding 16×2 + 1px 余量，与 .card 的 16/18 一致）；
  // min 只防塌，空态窗口贴着内容走；macOS 比 Windows 多一条 28px 自绘头部（Overlay 标题栏）
  const headHeight = document.documentElement.dataset.os === "mac" ? 28 : 0;
  const { setBody, refit } = useAutoFitWindow("input", 33 + headHeight, 180);
  const layoutRef = useRef<HTMLDivElement | null>(null);
  const taRef = useRef<HTMLTextAreaElement | null>(null);
  // 请求序号：慢的旧结果返回时丢弃，避免覆盖新查询（同 Popup.tsx 的 seqRef）
  const seqRef = useRef(0);

  useEffect(() => {
    // 窗口由 Rust 按需创建为隐藏态，内容挂好了再自己显示，避免先白屏一下
    const win = getCurrentWindow();
    win.show().catch(() => {});
    win.setFocus().catch(() => {});
    refit(); // 首次按当前内容纠正窗口高度
  }, [refit]);

  useEffect(() => {
    // 窗口每次被唤到前台都聚焦输入框，省一次点击
    const focus = () => taRef.current?.focus();
    focus();
    window.addEventListener("focus", focus);
    return () => window.removeEventListener("focus", focus);
  }, []);

  // 按 Esc 快速关闭输入翻译窗口（输入法组合选词期间不拦截）
  useEffect(() => {
    const win = getCurrentWindow();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape") {
        e.preventDefault();
        win.close().catch(() => {});
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      if (copiedTimerRef.current !== undefined) clearTimeout(copiedTimerRef.current);
    };
  }, []);

  const runWith = useCallback(async (raw: string, targetTo: "auto" | "en" | "zh") => {
    const q = raw.trim();
    if (!q) return;
    const seq = ++seqRef.current;
    setLoading(true);
    setDefaultInfo(null);
    setCopiedKey("");
    setLookedText(q);
    setError("");
    try {
      // 翻译请求由 Rust 端发出（避免 CORS，API 密钥不进前端）；有道/必应不作为独立行出现
      const info = await invoke<WordInfo>("translate", { progress: progress(), text: q, to: targetTo });
      if (seqRef.current !== seq) return;
      setDefaultInfo(info);
      setLookedText(q);
      const payload = buildStudyPayloadFromWordInfo(info, "input", q);
      if (payload) recordHistory(payload).catch(() => {});
    } catch (err) {
      if (seqRef.current !== seq) return;
      // 失败清掉旧内容，别让上一段文本的译文配着报错一起显示
      setDefaultInfo(null);
      setLookedText("");
      setError(String(err));
    } finally {
      if (seqRef.current === seq) setLoading(false);
    }
  }, []);

  const run = () => { if (!loading) void runWith(text, mode); };

  // 只在用户主动开启的本次窗口内自动翻译，不发送输入法尚未确认的候选词。
  useEffect(() => {
    if (!autoRun || composing || loading || error || !text.trim() || (defaultInfo && lookedText === text.trim())) return;
    const seq = seqRef.current;
    const timer = window.setTimeout(() => {
      if (seqRef.current === seq) void runWith(text, mode);
    }, 500);
    return () => clearTimeout(timer);
  }, [autoRun, composing, loading, error, text, mode, defaultInfo, lookedText, runWith]);

  // 清空输入框时同步清掉旧译文和报错，不再残留上一轮内容
  const handleTextChange = (next: string) => {
    // 编辑立即废弃旧请求，即使原文没有被清空。
    seqRef.current++;
    setLoading(false);
    setCopiedKey("");
    setError("");
    setCleared("");
    setText(next);
    setPdfCleanup((prev) => syncCleanupStateForInput(prev, next));
    if (!next.trim()) {

      setDefaultInfo(null);
      setLookedText("");
      setSavedVocab(false);
      setError("");
    }
  };

  const handleTogglePdfPreview = () => {
    setPdfCleanup((prev) => toggleCleanupPreview(prev));
  };

  const handleClosePdfPreview = () => {
    setPdfCleanup((prev) => toggleCleanupPreview(prev, false));
  };

  const handleApplyPdfCleanup = () => {
    const res = applyCleanup(pdfCleanup);
    if (!res) return;
    setPdfCleanup(res.state);
    setText(res.text);
    if (defaultInfo) {
      runWith(res.text, mode);
    }
  };

  const handleRestorePdfOriginal = () => {
    const res = restoreOriginal(pdfCleanup);
    if (!res) return;
    setPdfCleanup(res.state);
    setText(res.text);
    if (defaultInfo) {
      runWith(res.text, mode);
    }
  };

  // 切换目标语言立即按新方向重译当前文本（与截图模式交互一致）
  const pickMode = (next: "auto" | "en" | "zh") => {
    if (next === mode) return;
    setMode(next);
    if (text.trim()) {
      runWith(text, next);
    }
  };

  const copyRow = (source: string, value: string) => {
    invoke("copy_text", { text: value })
      .then(() => {
        setCopiedKey(source);
        if (copiedTimerRef.current !== undefined) clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = window.setTimeout(() => setCopiedKey(""), 1500);
      })
      .catch((e) => setError(String(e)));
  };

  const stale = !!lookedText && text.trim() !== lookedText;
  useCopyTranslation(defaultInfo && !stale && !loading
    ? () => copyRow(defaultInfo.source, defaultInfo.senses.join("\n")) : null);
  const studyPayload = defaultInfo && !stale
    ? buildStudyPayloadFromWordInfo(defaultInfo, "input", lookedText || defaultInfo.word)
    : null;
  const studyWord = studyPayload?.word ?? "";

  useEffect(() => {
    if (!studyWord) {
      setSavedVocab(false);
      return;
    }
    let cancelled = false;
    const syncSaved = () => {
      isVocabSaved(studyWord)
        .then((saved) => {
          if (!cancelled) setSavedVocab(saved);
        })
        .catch(() => {});
    };
    syncSaved();
    let unlisten: (() => void) | undefined;
    listen("study-store-changed", () => {
      if (!cancelled) syncSaved();
    }).then((fn) => {
      if (cancelled) fn();
      else unlisten = fn;
    });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [studyWord]);

  const handleToggleVocab = () => {
    if (!studyPayload || vocabBusyRef.current) return;
    vocabBusyRef.current = true;
    toggleVocab(studyPayload)
      .then((res) => setSavedVocab(res.saved))
      .catch(() => {})
      .finally(() => {
        vocabBusyRef.current = false;
      });
  };

  const starButton = studyPayload ? (
    <button
      type="button"
      className={"icon-btn" + (savedVocab ? " ok starred" : "")}
      title={savedVocab ? "取消收藏生词" : "收藏到生词本"}
      aria-label={savedVocab ? "取消收藏生词" : "收藏到生词本"}
      aria-pressed={savedVocab}
      onClick={handleToggleVocab}
    >
      <StarIcon filled={savedVocab} />
    </button>
  ) : null;

  return (
    <div className={s.layout} ref={layoutRef}>
      {/* macOS 把页面画到标题栏下面了，这条是自绘的头部（拖拽 + 底色），Windows 下隐藏 */}
      <div className="win-head" data-tauri-drag-region />
      <div className={"card-body " + s.workspace} ref={setBody}>
        <div className={s.editor}>
        <SourceBox
          value={text}
          onChange={handleTextChange}
          label="原文"
          onComposing={setComposing}
          action={<div className="source-tools">
            <span>{text ? text.length + " 字符" : "Enter 翻译 · Shift + Enter 换行"}</span>
            {text && <button onClick={() => {
              handleTextChange("");
              setCleared(text);
              taRef.current?.focus();
            }}>清空</button>}
            {cleared && <button onClick={() => {
              handleTextChange(cleared);
              taRef.current?.focus();
            }}>撤销清空</button>}
          </div>}
          rows={2}
          textareaRef={taRef}
          onEnter={run}
          placeholder="输入或粘贴要翻译的内容"
        />
        <PdfCleanupBar
          state={pdfCleanup}
          onTogglePreview={handleTogglePdfPreview}
          onClosePreview={handleClosePdfPreview}
          onApply={handleApplyPdfCleanup}
          onRestore={handleRestorePdfOriginal}
          disabled={loading}
        />
        <TranslateBar
          to={mode}
          onPick={pickMode}
          onRun={run}
          busy={loading}
          extra={<label className={s.autoRun} title="本窗口停止输入 0.5 秒后自动提交给已配置的翻译源">
            <input type="checkbox" checked={autoRun} onChange={e => setAutoRun(e.target.checked)} />
            自动翻译
          </label>}
          disabled={!text.trim()}
        />
        </div>
        <div className={s.result}>
        {!defaultInfo && !loading && !error && !stale && <div className={s.empty}>译文将在这里显示</div>}
        {error && <div className="error" role="alert">{error} <button className="inline-action" onClick={run}>重试</button></div>}
        {stale && !autoRun && <div className="translation-note" role="status">原文已修改，按 Enter 重新翻译</div>}
        {(() => {
          // 默认翻译一行（单词带音标行，句子灰框）：沿用 SourceCompare 行样式
          const hasRichDict =
            !!defaultInfo &&
            (Boolean(defaultInfo.html) ||
              (defaultInfo.en_defs?.length ?? 0) > 0 ||
              (defaultInfo.examples?.length ?? 0) > 0);
          const rows: CompareRow[] = [
            ...(defaultInfo
              ? [{
                  source: defaultInfo.source,
                  label: defaultInfo.source_label || sourceLabel(defaultInfo.source, "默认翻译"),
                  ok: true,
                  senses: defaultInfo.senses,
                  error: null,
                  extraActions: starButton,
                  // 查到音标＝单词条目：在默认翻译行内补上与划词同款的「单词 + 音标」行，句子无音标不显示
                  wordLine:
                    defaultInfo.usphone || defaultInfo.ukphone ? (
                      <div className="word-line">
                        <span className="word-big">{defaultInfo.word}</span>
                        <Phonetic
                          word={defaultInfo.word}
                          usphone={defaultInfo.usphone}
                          ukphone={defaultInfo.ukphone}
                        />
                      </div>
                    ) : undefined,
                  customBody: hasRichDict ? (
                    <DictContent
                      info={defaultInfo}
                      onJump={(w) => {
                        setText(w);
                        setPdfCleanup(createIdleCleanupState());
                        runWith(w, mode);
                      }}
                    />
                  ) : undefined,
                }]
              : []),
          ];
          if (stale || rows.length === 0) return null;
          return <SourceCompare rows={rows} copied={copiedKey} onCopy={copyRow} />;
        })()}
        {defaultInfo && !stale && (
          <GlossaryHits
            sourceText={lookedText || text}
            info={defaultInfo}
            copied={copiedKey === "glossary-raw"}
            onCopy={(val) => copyRow("glossary-raw", val)}
          />
        )}

        <LoadingOverlay source={pendingSource} show={loading} />
        </div>
        {/* 划词迷你词典卡：在输入窗内划选单个英文词也可就地查音标与释义 */}
        <DictPop rootRef={layoutRef} resetKey={`${text}|${defaultInfo?.word ?? ""}`} />
      </div>
    </div>
  );
}
