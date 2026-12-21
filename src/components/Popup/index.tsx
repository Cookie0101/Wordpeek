import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { LogicalSize, PhysicalPosition } from "@tauri-apps/api/dpi";
import { saveLayoutPrefs } from "../../lib/config";
import {
  DEFAULT_SHOT_WIDTH,
  POPUP_WIDTH_RANGE,
  SHOT_WIDTH_RANGE,
  clampNumber,
} from "../../lib/layout";
import type { Selection, ShotResult, WordInfo } from "../../types";
import SenseList from "../SenseList";
import DictContent from "../DictContent";
import DictPop from "../DictPop";
import GlossaryHits from "../GlossaryHits";
import { useTranslationFeedback, useCopyTranslation } from "../../hooks/useTranslationFeedback";
import LoadingOverlay from "../LoadingOverlay";
import s from "./index.module.css";
import ContentBox from "../ContentBox";
import SourceBox from "../SourceBox";
import TranslateBar from "../TranslateBar";
import PdfCleanupBar from "../PdfCleanupBar";
import Phonetic from "../Phonetic";
import { CheckIcon, CopyIcon, StarIcon } from "../icons";
import {
  buildStudyPayloadFromWordInfo,
  isVocabSaved,
  recordHistory,
  toggleVocab,
} from "../../lib/vocab";
import { useAutoFitWindow } from "../../hooks/useAutoFitWindow";
import { focusCard, useCardDismiss } from "../../hooks/useCardDismiss";
import { isSentenceText } from "../../lib/text";
import {
  applyCleanup,
  createAppliedCleanupState,
  createIdleCleanupState,
  restoreOriginal,
  syncCleanupStateForInput,
  toggleCleanupPreview,
  type PdfCleanupState,
} from "../../lib/pdfText";
import { isDictSource, sourceLabel } from "../../lib/sourceLabels";
import {
  acceptShot,
  startShot,
  beginCycle,
  beginRequest,
  createPopupGuard,
  invalidateAll,
  isCycleCurrent,
  isRequestCurrent,
} from "../../lib/popupLifecycle";

/** 等结果再 show 的最长等待（仅单词）：比它慢就先弹加载态卡片，避免「划了没反应」；
 *  句子翻译慢，不等，立即显示原文 */
const SHOW_WAIT_MS = 150;

/** 划词/截图统一弹窗：同一张卡片，标题行放置来源与固定、复制、收藏等操作 */
export default function Popup() {
  const { source: pendingSource, progress } = useTranslationFeedback();
  const win = getCurrentWindow();
  // chrome=67（padding+border 35 + header 32）：内容高度上报 Rust 让窗口收缩，
  // 防透明区域吞掉下层点击；min 防查词时塌成一条，上限交给 Rust 按屏幕钳制
  const { setBody, refit } = useAutoFitWindow("main", 67, 214);
  const [pinned, setPinned] = useState(false);
  type Visit = { word: string; info: WordInfo | null; pdf: PdfCleanupState };
  const [trail, setTrail] = useState<Visit[]>([]);
  const [ahead, setAhead] = useState<Visit[]>([]);
  const [word, setWord] = useState("");
  // 本次已翻译的原文（与 word 分离，避免用户正在改输入框时高亮条错位）
  const [lookedWord, setLookedWord] = useState("");
  // 最近一次实际查词的词：改词框只在真正变化后才重查，避免回车+失焦查两次
  const lastLooked = useRef("");
  // 统一弹窗生命周期与异步请求守卫：划词、截图、关窗共享同一代次令牌，
  // 杜绝截图 A 晚到译文覆盖截图 B、划词/截图交替错位及关窗后残留任务重新弹出
  const guardRef = useRef(createPopupGuard());
  const inShotModeRef = useRef(false);
  const [info, setInfo] = useState<WordInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const cardRef = useRef<HTMLDivElement | null>(null);
  // 小卡锚定/测量容器：溢出底部时计入 scrollHeight，窗口自适应长高包住小卡
  const cardBodyRef = useRef<HTMLDivElement | null>(null);
  // 须 useCallback 稳定引用：内联 ref 回调每次 render 换新，null/el 来回卸载重挂，
  // setBody 跟着翻转 → 无限重渲染
  const bindBody = useCallback(
    (el: HTMLDivElement | null) => {
      cardBodyRef.current = el;
      setBody(el);
    },
    [setBody]
  );
  // 截图翻译结果（screenshot-result 事件）；非空时卡片切到截图模式
  const [shotResult, setShotResult] = useState<ShotResult | null>(null);
  // 截图原文可编辑副本：修掉 OCR 错误换行后可重新翻译
  const [draft, setDraft] = useState("");
  // 截图重译的目标语言：auto = 交给后端按汉字/英文词加权检测
  const [shotTo, setShotTo] = useState<"auto" | "en" | "zh">("auto");
  // PDF 论文文本整理状态（划词/截图自动整理后的预览与还原，以及手动编辑后的待整理提示）
  const [pdfCleanup, setPdfCleanup] = useState<PdfCleanupState>(createIdleCleanupState);
  // 复制反馈 key：可能是 "text"/"translation" 或某个翻译源名，1.5s 后自动复位
  const [copied, setCopied] = useState("");
  const copiedTimerRef = useRef<number | undefined>(undefined);
  // 当前展示词条是否已收藏到生词本
  const [savedVocab, setSavedVocab] = useState(false);
  const vocabBusyRef = useRef(false);
  const doCopy = (key: string, text: string) => {
    invoke("copy_text", { text })
      .then(() => {
        setCopied(key);
        if (copiedTimerRef.current !== undefined) clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = window.setTimeout(() => setCopied(""), 1500);
      })
      .catch(() => {});
  };

  const inShot = !!shotResult;
  const activeText = (inShot ? draft : word).trim();


  // 用编辑后的截图原文重译，结果回填卡片（不清空 draft）
  const retranslate = (text: string, to: string = shotTo) => {
    if (!text.trim()) return;
    setCopied("");
    setShotResult((r) => (r ? { ...r, info: null, error: null } : r));
    const req = beginRequest(guardRef.current); // 连点方向或新截图到达时，慢的旧请求不能覆盖新结果
    setBusy(true);
    invoke<WordInfo>("translate", { progress: progress(), text, to })
      .then((info) => {
        if (!isRequestCurrent(guardRef.current, req)) return;
        setShotResult((r) => (r ? { ...r, text, info, error: null } : r));
        // 截图重译仅落盘纯文本与译文，绝不携带截图原图
        const payload = buildStudyPayloadFromWordInfo(info, "screenshot", text);
        if (payload) recordHistory(payload).catch(() => {});
      })
      .catch((e) => {
        if (!isRequestCurrent(guardRef.current, req)) return;
        setShotResult((r) => (r ? { ...r, info: null, error: String(e) } : r));
      })
      .finally(() => {
        if (isRequestCurrent(guardRef.current, req)) setBusy(false);
      });
  };

  // 切方向顺手按新方向重译当前原文，省一次点「重新翻译」
  const pickTo = (to: "auto" | "en" | "zh") => {
    if (shotTo === to) return;
    setShotTo(to);
    retranslate(draft, to);
  };

  useEffect(() => {
    let unlistenSelection: (() => void) | undefined;
    let unlistenStart: (() => void) | undefined;
    let unlistenShot: (() => void) | undefined;
    let unlistenResized: (() => void) | undefined;
    let widthTimer: number | undefined;
    // 划词卡与截图卡各自记住用户拖出来的宽度，互不串扰
    let selWidth = 0;
    let shotWidth = DEFAULT_SHOT_WIDTH;

    // 异步订阅竞态防护：StrictMode 会 挂载→清理→再挂载，listen 的 Promise
    // 若在清理后才 resolve，不判 disposed 的话监听器永远退不掉
    let disposed = false;

    const setup = async () => {
      // 优先读后端持久化的 popup_width / shot_width，避免启动竞态下 outerSize 尚未恢复就重置回默认值
      try {
        const cfg = await invoke<{ popup_width?: number; shot_width?: number }>("get_config");
        if (cfg.popup_width && cfg.popup_width >= POPUP_WIDTH_RANGE.min) {
          selWidth = clampNumber(cfg.popup_width, POPUP_WIDTH_RANGE.min, POPUP_WIDTH_RANGE.max, 400);
        }
        if (cfg.shot_width && cfg.shot_width >= SHOT_WIDTH_RANGE.min) {
          shotWidth = clampNumber(
            cfg.shot_width,
            SHOT_WIDTH_RANGE.min,
            SHOT_WIDTH_RANGE.max,
            DEFAULT_SHOT_WIDTH
          );
        }
      } catch {
        // 退回窗口当前逻辑宽
      }
      if (!selWidth) {
        selWidth = (await win.outerSize()).width / (await win.scaleFactor());
      }
      // 只改宽不改高（高度由 refit 按内容决定）；已经是目标宽就不动，避开 resize 事件噪声。
      // 失败（ACL 未授权等）不能阻断后面的 show，否则卡片永远出不来
      const applyWidth = async (logicalW: number, stale: () => boolean) => {
        try {
          const scale = await win.scaleFactor();
          const inner = await win.innerSize();
          if (stale() || Math.abs(inner.width / scale - logicalW) < 0.5) return;
          await win.setSize(new LogicalSize(logicalW, inner.height / scale));
        } catch (err) {
          console.error("设置卡片宽度失败", err);
        }
      };

      // x/y 已在 Rust 端钳制到光标所在屏幕内
      const sel = await listen<Selection>("selection", async (e) => {
        // 统一生命周期代次：新划词、新截图或关窗都会立即让旧的定位/显示任务失效
        const myCycle = beginCycle(guardRef.current);
        const stale = () => disposed || !isCycleCurrent(guardRef.current, myCycle);
        const { text, raw_text, x, y } = e.payload;
        setTrail([]); setAhead([]);
        const trimmed = text.trim();
        setShotResult(null); // 新的划词到达，退出截图模式
        inShotModeRef.current = false;
        setPdfCleanup(
          raw_text
            ? createAppliedCleanupState(raw_text, trimmed)
            : createIdleCleanupState()
        );
        // 翻译请求先发出（不等定位），与下面的 setPosition/DPI 等待并行跑
        const lookupDone = lookup(trimmed, { keepCleanup: true });
        await applyWidth(selWidth, stale);
        if (stale()) return;
        // 跨屏 setPosition 触发 WM_DPICHANGED，tao 异步按「保持逻辑尺寸」重设窗口会覆盖
        // refit 的尺寸；scale 变了就等窗口尺寸稳定再 show+refit
        const sf0 = await win.scaleFactor();
        if (stale()) return;
        await win.setPosition(new PhysicalPosition(x, y));
        if (stale()) return;
        if ((await win.scaleFactor()) !== sf0) {
          let prev = await win.outerSize();
          for (let i = 0; i < 25; i++) {
            await new Promise((r) => setTimeout(r, 20));
            if (stale()) return;
            const cur = await win.outerSize();
            if (cur.width === prev.width && cur.height === prev.height) break;
            prev = cur;
          }
        }
        if (stale()) return;
        // 单词：等结果再显示（结果在 SHOW_WAIT_MS 内回来，卡片带着完整内容 show，零闪烁），
        // 慢了先弹加载态卡片；句子翻译慢，不等待，立即显示原文
        if (!isSentenceText(text.trim())) {
          await Promise.race([lookupDone, new Promise((r) => setTimeout(r, SHOW_WAIT_MS))]);
          if (stale()) return;
        }
        // 隐藏态先把高度量定，show 出来就是最终尺寸
        await refit();
        if (stale()) return;
        markShown(); // 记录 show 时刻 + 启动收起轮询（不依赖 blur 送达）
        await win.show();
        if (stale()) return;
        await win.setFocus();
        // macOS Accessory 应用 makeKey 偶发不生效：焦点没立起来 blur 通道就整个
        // 失灵，卡片失去「点外面收起」的触发器，多试几次把焦点立起来
        if (!stale()) focusCard(stale);
      });
      if (disposed) sel();
      else unlistenSelection = sel;

      const started = await listen<number>("screenshot-start", (e) => {
        if (!disposed) startShot(guardRef.current, e.payload);
      });
      if (disposed) return started();
      unlistenStart = started;

      // 截图结果回来时主窗口多半隐藏着：先定位到鼠标旁再 show+focus；
      // 用真实窗口尺寸（outerSize，物理像素）锚制，避免估算偏差导致漂移
      let shownProgress: number | undefined;
      const shot = await listen<ShotResult>("screenshot-result", async (e) => {
        const { processing, shotId } = e.payload;
        if (processing) {
          await new Promise(resolve => setTimeout(resolve, 200));
          if (disposed || guardRef.current.pendingShot !== shotId) return;
          guardRef.current.request++;
        }
        const myCycle = processing ? guardRef.current.lifecycle : acceptShot(guardRef.current, shotId);
        if (myCycle === undefined) return;
        const stale = () => disposed || !isCycleCurrent(guardRef.current, myCycle);
        setBusy(false);
        setError("");
        setTrail([]); setAhead([]);
        setInfo(null);
        setShotResult(e.payload);
        setDraft(e.payload.text ?? ""); // 新一轮结果重置编辑副本
        setShotTo("auto"); // 新一轮回到自动检测，不沿用上轮手动方向
        setPdfCleanup(
          e.payload.text && e.payload.rawText
            ? createAppliedCleanupState(e.payload.rawText, e.payload.text)
            : e.payload.text
              ? syncCleanupStateForInput(createIdleCleanupState(), e.payload.text)
              : createIdleCleanupState()
        );
        if (e.payload.ok && e.payload.text && !e.payload.info && !e.payload.error) {
          retranslate(e.payload.text, "auto");
        } else if (e.payload.ok && e.payload.info) {
          // 截图自动记历史：仅记录识别文本与译文，绝不保存截图原图
          const payload = buildStudyPayloadFromWordInfo(
            e.payload.info,
            "screenshot",
            e.payload.text ?? undefined
          );
          if (payload) recordHistory(payload).catch(() => {});
        }
        const { virtual, work } = e.payload;
        inShotModeRef.current = true;
        // 居中基准取光标所在屏的工作区（排除任务栏），拿不到则退回虚拟屏
        const bx = work.width > 0 ? work.x : virtual.x;
        const by = work.height > 0 ? work.y : virtual.y;
        const bw = work.width > 0 ? work.width : virtual.width;
        const bh = work.height > 0 ? work.height : virtual.height;
        // 按当前外框尺寸算居中坐标；宽度/高度变化后再调一次就是同屏内的微调
        const centerAt = async () => {
          const size = await win.outerSize();
          if (stale()) return;
          await win.setPosition(
            new PhysicalPosition(
              Math.round(bx + (bw - size.width) / 2),
              Math.round(by + (bh - size.height) / 2)
            )
          );
        };
        try {
          if (!processing && shownProgress === shotId) {
            await refit();
            if (!stale()) await centerAt();
            return;
          }
          // 整个定位过程都在隐藏态完成：任何中间态都不该露脸（mouse 只用于挑屏，落点直接算居中）
          await win.hide();
          if (stale()) return;
          // 先落到截图所在屏（跳屏时 Windows 按该屏缩放重新解释窗口）→ 撑到用户上次截图卡宽 → 隐藏态量定高度
          await centerAt();
          if (stale()) return;
          await applyWidth(shotWidth, stale);
          if (stale()) return;
          await new Promise((r) => setTimeout(r, 0));
          if (stale()) return;
          await refit();
          if (stale()) return;
          // 高度变了，同一屏内再纠一次居中
          await centerAt();
        } catch (err) {
          // 定位失败（权限/取尺寸异常）也要把卡片弹出来，沿用上次位置
          console.error("定位截图卡片失败", err);
        }
        if (stale()) return;
        if (processing) shownProgress = shotId;
        markShown(); // 记录 show 时刻 + 启动收起轮询（不依赖 blur 送达）
        await win.show();
        if (stale()) return;
        await win.setFocus();
        // 和选词路径同样的问题：没 await show 就 setFocus，焦点常立不起来，
        // 只能退化成「先点内部再点外部」才收得掉
        if (!stale()) await focusCard(stale);
      });
      if (disposed) shot();
      else unlistenShot = shot;

      // 用户拖宽弹窗后防抖落盘：划词卡记 popup_width、截图卡记 shot_width；
      // 高度动画引发的等宽 resize 或最大化态被过滤，不频繁写盘
      let savedSelWidth = selWidth;
      let savedShotWidth = shotWidth;
      const resized = await win.onResized(async (e) => {
        const isShot = inShotModeRef.current;
        const cycle = guardRef.current.lifecycle;
        const [s, maximized] = await Promise.all([
          win.scaleFactor(),
          win.isMaximized().catch(() => false),
        ]);
        if (disposed || maximized || inShotModeRef.current !== isShot || !isCycleCurrent(guardRef.current, cycle)) return;
        const rawW = e.payload.width / s;
        if (rawW < 240) return;
        if (isShot) {
          const w = Math.round(clampNumber(rawW, SHOT_WIDTH_RANGE.min, SHOT_WIDTH_RANGE.max, shotWidth));
          shotWidth = w;
          if (Math.abs(w - savedShotWidth) <= 0.5) return;
          if (widthTimer !== undefined) clearTimeout(widthTimer);
          widthTimer = window.setTimeout(() => {
            widthTimer = undefined;
            savedShotWidth = w;
            saveLayoutPrefs({ shot_width: w }).catch(() => {});
          }, 500);
          return;
        }
        const w = Math.round(clampNumber(rawW, POPUP_WIDTH_RANGE.min, POPUP_WIDTH_RANGE.max, selWidth));
        selWidth = w;
        if (Math.abs(w - savedSelWidth) <= 0.5) return;
        if (widthTimer !== undefined) clearTimeout(widthTimer);
        widthTimer = window.setTimeout(() => {
          widthTimer = undefined;
          savedSelWidth = w;
          saveLayoutPrefs({ popup_width: w }).catch(() => {});
        }, 500);
      });
      if (disposed) resized();
      else unlistenResized = resized;
    };

    setup();
    return () => {
      disposed = true;
      unlistenSelection?.();
      unlistenStart?.();
      unlistenShot?.();
      unlistenResized?.();
      if (widthTimer !== undefined) clearTimeout(widthTimer);
    };
  }, []);

  // 收起动作：清空会话状态。收起「判定」已抽进 useCardDismiss（300ms 轮询谓词，
  // 纯函数在 lib/cardDismiss.ts），这里只负责执行
  const hideAndReset = useCallback(() => {
    invalidateAll(guardRef.current);
    setPinned(false);
    setTrail([]); setAhead([]);
    // 保持截图宽度保护直到下一次划词，忽略隐藏后的延迟 resize。
    win.hide();
    lastLooked.current = "";
    setWord("");
    setLookedWord("");
    setInfo(null);
    setBusy(false);
    setError("");
    setShotResult(null);
    setDraft("");
    setShotTo("auto");
    setPdfCleanup(createIdleCleanupState());
    setCopied("");
    setSavedVocab(false);
  }, []);

  // 收起轮询：visible ∧ ¬cursorInCard ∧ (blur 语义 ∨ 全局点击语义)，见 §5.1
  const { markShown } = useCardDismiss({ cardRef, pinned, onDismiss: hideAndReset });

  // 按 Esc 快速收起翻译卡片（输入法组合选词期间不拦截；若 DictPop 小卡开着会先由它消费）
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape") {
        e.preventDefault();
        hideAndReset();
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      if (copiedTimerRef.current !== undefined) clearTimeout(copiedTimerRef.current);
    };
  }, [hideAndReset]);

  // 点击同义词/词形变化：弹窗内继续查词不重新定位；request 代次丢弃慢的旧请求
  const lookup = async (w: string, opts?: { keepCleanup?: boolean; navigating?: boolean }) => {
    if (!opts?.keepCleanup) {
      setPdfCleanup(createIdleCleanupState());
    }
    if (!opts?.navigating) setAhead([]);
    setInfo(null);
    setCopied("");
    setLookedWord("");
    lastLooked.current = w.trim();
    setWord(w);
    setError("");
    const req = beginRequest(guardRef.current);
    setBusy(true);
    try {
      const res = await invoke<WordInfo>("translate", { progress: progress(), text: w });
      if (!isRequestCurrent(guardRef.current, req)) return; // 已有更新的查询，丢弃过期结果
      setInfo(res);
      setLookedWord(w);
      const payload = buildStudyPayloadFromWordInfo(res, "selection", w);
      if (payload) recordHistory(payload).catch(() => {});
    } catch (err) {
      if (!isRequestCurrent(guardRef.current, req)) return;
      setInfo(null); // 失败要清掉旧内容，别让上一词的结果配着报错一起显示
      setLookedWord("");
      setError(String(err));
    } finally {
      if (isRequestCurrent(guardRef.current, req)) setBusy(false);
    }
  };

  const follow = (next: string) => {
    if (info && next !== lookedWord) {
      setTrail(prev => [...prev.slice(-19), { word: lookedWord, info, pdf: pdfCleanup }]);
      void lookup(next);
    }
  };
  const navigate = (forward: boolean) => {
    const stack = forward ? ahead : trail;
    const prev = stack[stack.length - 1];
    if (!prev) return;
    beginRequest(guardRef.current);
    setCopied("");
    setBusy(false);
    setError("");
    (forward ? setAhead : setTrail)(stack.slice(0, -1));
    const currentWord = info ? lookedWord : lastLooked.current;
    if (currentWord) {
      (forward ? setTrail : setAhead)(items => [...items, { word: currentWord, info, pdf: pdfCleanup }]);
    }
    if (!prev.info) {
      // 快速返回时关联词可能尚未查完。只有再次前进时才重新发起该请求。
      setPdfCleanup(prev.pdf);
      void lookup(prev.word, { keepCleanup: true, navigating: true });
      return;
    }
    lastLooked.current = prev.word;
    setWord(prev.word);
    setLookedWord(prev.word);
    setInfo(prev.info);
    setPdfCleanup(prev.pdf);
  };
  const stopPending = () => {
    beginRequest(guardRef.current);
    setCopied("");
    setBusy(false);
    setError("");
  };
  const handleWordChange = (next: string) => {
    stopPending();
    if (busy || error) lastLooked.current = "";
    setWord(next);
    setPdfCleanup((prev) => syncCleanupStateForInput(prev, next));
  };

  const handleDraftChange = (next: string) => {
    stopPending();
    setShotResult(r => r && ({ ...r, error: null }));
    setDraft(next);
    setPdfCleanup((prev) => syncCleanupStateForInput(prev, next));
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
    if (inShot) {
      setDraft(res.text);
      retranslate(res.text);
    } else {
      const trimmed = res.text.trim();
      if (trimmed) lookup(trimmed, { keepCleanup: true });
    }
  };

  const handleRestorePdfOriginal = () => {
    const res = restoreOriginal(pdfCleanup);
    if (!res) return;
    setPdfCleanup(res.state);
    if (inShot) {
      setDraft(res.text);
      retranslate(res.text);
    } else if (res.text.trim()) {
      lookup(res.text, { keepCleanup: true });
    }
  };


  const shotLoading = inShot && busy;
  const edited = !busy && (inShot
    ? !!shotResult?.text && draft.trim() !== shotResult.text.trim()
    : !!info && word.trim() !== lookedWord.trim());
  // 词典类来源（本地 MDX / 有道 / 剑桥 / 欧路）统一走词典卡版式，整句源（DeepL / 必应）走原文框 + 译文框
  const isDict = !!info && isDictSource(info.source);
  const dictLabel = info ? info.source_label || sourceLabel(info.source) : "";

  const displayed = inShot ? shotResult?.info : info;
  useCopyTranslation(displayed && !edited && !busy
    ? () => doCopy("translation", displayed.senses.join("\n")) : null);
  const currentStudyPayload = inShot
    ? shotResult?.info
      ? buildStudyPayloadFromWordInfo(
          shotResult.info,
          "screenshot",
          shotResult.info.word.trim() || shotResult.text || undefined
        )
      : null
    : info
      ? buildStudyPayloadFromWordInfo(
          info,
          "selection",
          info.word.trim() || lastLooked.current || undefined
        )
      : null;
  const currentStudyWord = currentStudyPayload?.word ?? "";

  useEffect(() => {
    if (!currentStudyWord) {
      setSavedVocab(false);
      return;
    }
    let cancelled = false;
    const syncSaved = () => {
      isVocabSaved(currentStudyWord)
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
  }, [currentStudyWord]);

  const handleToggleVocab = () => {
    if (!currentStudyPayload || vocabBusyRef.current) return;
    vocabBusyRef.current = true;
    toggleVocab(currentStudyPayload)
      .then((res) => setSavedVocab(res.saved))
      .catch(() => {})
      .finally(() => {
        vocabBusyRef.current = false;
      });
  };

  const starButton = currentStudyPayload ? (
    <button
      type="button"
      className={`${s.headCopy} icon-btn${savedVocab ? " ok starred" : ""}`}
      title={savedVocab ? "取消收藏生词" : "收藏到生词本"}
      aria-label={savedVocab ? "取消收藏生词" : "收藏到生词本"}
      aria-pressed={savedVocab}
      onClick={handleToggleVocab}
    >
      <StarIcon filled={savedVocab} />
    </button>
  ) : null;

  return (
    <div className={"card " + s.card} ref={cardRef}>
      {/* 顶部 padding 区是隐形拖拽热区：按住可移动窗口；窗口边缘仍可拉伸 */}
      <div className={s.dragStrip} data-tauri-drag-region />
      <div className={s.wordHead}>
        <div className={s.context}>
          {!inShot && (trail.length > 0 || ahead.length > 0) && <>
            {[false, true].map(forward => (
              <button key={String(forward)} className="icon-btn" disabled={!(forward ? ahead : trail).length}
                aria-label={forward ? "前进" : "返回"} title={forward ? "前进" : "返回"}
                onMouseDown={e => e.preventDefault()} onClick={() => navigate(forward)}>
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                  <path d={forward ? "M6 3l5 5-5 5" : "M10 3L5 8l5 5"} />
                </svg>
              </button>
            ))}
          </>}
          <span className={s.sourceBadge}>{inShot ? "截图翻译" : isDict ? dictLabel : "划词翻译"}</span>
        </div>
        <div className={s.headActions} onMouseDown={e => e.preventDefault()}>
          {!inShot && isDict && info && !edited && <>
            {starButton}
            <button
              type="button"
              className={`${s.headCopy} icon-btn${copied === "translation" ? " ok" : ""}`}
              title="复制释义 (Ctrl+Shift+C)"
              aria-label="复制释义"
              onClick={() => doCopy("translation", info.senses.join("\n"))}
            >
              {copied === "translation" ? <CheckIcon /> : <CopyIcon />}
            </button>
          </>}
          <button className={"icon-btn" + (pinned ? " ok" : "")}
            title={pinned ? "取消固定" : "固定弹窗"} aria-label="固定弹窗" aria-pressed={pinned}
            onClick={() => setPinned(!pinned)}>
            <svg width="16" height="16" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" fill={pinned ? "currentColor" : "none"}>
              <path d="M15 3l6 6-3 1-4 4-1 5-8-8 5-1 4-4zM9 15l-6 6" />
            </svg>
          </button>
          <button className="icon-btn" title="关闭 (Esc)" aria-label="关闭" onClick={hideAndReset}>
            <svg width="16" height="16" viewBox="0 0 16 16" stroke="currentColor" strokeWidth="1.5"><path d="M3 3l10 10M13 3L3 13" /></svg>
          </button>
        </div>
      </div>

      <div className="card-body" ref={bindBody}>

      {/* 划词模式：词典源 → 经典排版「单词 + 音标」一行；句子源（整句/中译英）→ 保留原文框 */}
      {!inShot && isDict && info && (
        <div className="word-line">
          <input
            aria-label="查询单词"
            className="word-big"
            value={word}
            spellCheck={false}
            title="点击可修改单词，回车重新查词"
            onChange={(e) => handleWordChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "Enter") (e.target as HTMLInputElement).blur();
            }}
            onBlur={() => {
              const w = word.trim();
              if (w && w !== lastLooked.current) lookup(w, { keepCleanup: true });
            }}
          />
          {!edited && <Phonetic word={info.word} usphone={info.usphone} ukphone={info.ukphone} />}
        </div>
      )}
      {!inShot && !isDict && (
        <SourceBox
          value={word}
          onChange={handleWordChange}
          rows={2}
          onEnter={() => (document.activeElement as HTMLElement | null)?.blur()}
          onBlur={() => {
            const w = word.trim();
            if (w && w !== lastLooked.current) lookup(w, { keepCleanup: true });
          }}
        />
      )}
      {!inShot && error && <div className="error" role="alert">{error} <button
        className="inline-action" disabled={!word.trim()} onClick={() => lookup(word.trim(), { keepCleanup: true })}>重试</button></div>}
      {!inShot && edited && word.trim() && <div className="translation-note">按 Enter 更新释义</div>}
      {!inShot && (info || error) && (
        <PdfCleanupBar
          state={pdfCleanup}
          onTogglePreview={handleTogglePdfPreview}
          onClosePreview={handleClosePdfPreview}
          onApply={handleApplyPdfCleanup}
          onRestore={handleRestorePdfOriginal}
          disabled={busy}
        />
      )}

      {!inShot && !edited && info && info.exam_types.length > 0 && (
        <div className={s.badges}>
          {info.exam_types.map((t) => (
            <span key={t} className={s.badge}>
              {t}
            </span>
          ))}
        </div>
      )}

      {inShot && shotResult && (
        <>
          {shotResult.text && (
            <SourceBox
              value={draft}
              onChange={handleDraftChange}
              label="识别原文"
              action={<div className="source-tools"><button disabled={!draft.trim()} onClick={() => doCopy("text", draft)}>
                {copied === "text" ? "已复制" : "复制原文"}
              </button></div>}
              rows={2}
              onEnter={() => !busy && retranslate(draft)}
            />
          )}
          {shotResult.text && (
            <PdfCleanupBar
              state={pdfCleanup}
              onTogglePreview={handleTogglePdfPreview}
              onClosePreview={handleClosePdfPreview}
              onApply={handleApplyPdfCleanup}
              onRestore={handleRestorePdfOriginal}
              disabled={shotLoading}
            />
          )}
          {shotResult.text && (
            <TranslateBar
              to={shotTo}
              onPick={pickTo}
              onRun={() => retranslate(draft)}
              disabled={!draft.trim()}
              busy={shotLoading}
            />
          )}
          {shotResult.processing && <div className="translation-note" role="status">正在识别选区文字…</div>}
          {shotResult.error && <div className="error" role="alert">{shotResult.error}
            {draft.trim() && <button className="inline-action" onClick={() => retranslate(draft)}>重试</button>}
          </div>}
          {edited && !shotResult.error && draft.trim() && <div className="translation-note">原文已修改，按 Enter 重新翻译</div>}
          {!edited && shotResult.info && (
            <>
              <ContentBox
                label={shotResult.info.source_label || sourceLabel(shotResult.info.source)}
                copied={copied === "translation"}
                onCopy={() => doCopy("translation", shotResult.info!.senses.join("\n"))}
                extraActions={starButton}
              >
                {shotResult.info.html ||
                (shotResult.info.en_defs?.length ?? 0) > 0 ||
                (shotResult.info.examples?.length ?? 0) > 0 ? (
                  <DictContent info={shotResult.info} />
                ) : (
                  <SenseList senses={shotResult.info.senses} className={s.shotSenses} />
                )}
              </ContentBox>
              <GlossaryHits
                sourceText={shotResult.text || draft}
                info={shotResult.info}
                copied={copied === "glossary-raw"}
                onCopy={(txt) => doCopy("glossary-raw", txt)}
              />
            </>
          )}
        </>
      )}

      {/* 划词模式：词典源展示本地 MDX HTML 或双解/例句/释义；句子源套 ContentBox 提供来源标签与一键复制 */}
      {!inShot && !edited && info && (
        <>
          {!isDict ? (
            <ContentBox
              label={dictLabel}
              copied={copied === "translation"}
              onCopy={() => doCopy("translation", info.senses.join("\n"))}
              extraActions={starButton}
            >
              <SenseList senses={info.senses} className={s.shotSenses} />
            </ContentBox>
          ) : (
            <DictContent info={info} onJump={follow} />
          )}

          <GlossaryHits
            sourceText={lookedWord || word}
            info={info}
            copied={copied === "glossary-raw"}
            onCopy={(txt) => doCopy("glossary-raw", txt)}
          />

          {info.word_forms.length > 0 && (
            <details className={s.section} key={lookedWord}>
              <summary>词形变化 · {info.word_forms.length}</summary>
              <div className={s.wordForms}>
                {info.word_forms.map((f, i) => (
                  <span key={i} className={s.wordForm}>
                    {f.name}{" "}
                    <button type="button" className={s.linkBtn} onClick={() => follow(f.value)}>
                      {f.value}
                    </button>
                  </span>
                ))}
              </div>
            </details>
          )}

          {info.synos.length > 0 && <details className={s.section} key={"syn-" + lookedWord}>
          <summary>同义词</summary>
          {info.synos.map((g, i) => (
            <div key={i} className={s.section}>
              <div className={s.sectionTitle}>
                {g.pos && <span className={s.posTag}>{g.pos}</span>} {g.tran}
              </div>
              <div className={s.synos}>
                {g.words.map((w) => (
                  <button
                    key={w}
                    type="button"
                    className={s.syno}
                    onClick={() => follow(w)}
                  >
                    {w}
                  </button>
                ))}
              </div>
            </div>
          ))}
          </details>}
        </>
      )}
      <LoadingOverlay source={pendingSource} show={busy} />

      {/* 划词小释义卡：fixed 定位挂在视口上，不参与窗口自适应的 scrollHeight 测量 */}
      <DictPop
        rootRef={cardRef}
        resetKey={`${word}|${shotResult?.text ?? ""}`}
      />
      </div>
    </div>
  );
}
