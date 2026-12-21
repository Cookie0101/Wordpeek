import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { ConfigForm } from "../../../../hooks/useConfigForm";
import type { HistoryEntry, StudyEntryInput, StudyOrigin, VocabEntry } from "../../../../types";
import { sourceLabel } from "../../../../lib/sourceLabels";
import {
  buildVocabTsv,
  exportVocabTsvFile,
  filterStudyEntries,
  formatPhonetic,
  listHistory,
  listVocab,
  normalizeWordKey,
  parseTagsInput,
  toggleVocab,
  updateVocabNote,
} from "../../../../lib/vocab";
import {
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  EditIcon,
  SearchIcon,
  StarIcon,
  TrashIcon,
} from "../../../icons";
import s from "../../index.module.css";
import vs from "./index.module.css";

type SubTab = "history" | "vocab";

function originLabel(origin: string): string {
  switch (origin) {
    case "selection":
      return "划词";
    case "screenshot":
      return "截图";
    case "input":
      return "输入";
    default:
      return "手动";
  }
}

function normalizeOrigin(origin: string): StudyOrigin {
  if (origin === "selection" || origin === "screenshot" || origin === "input") {
    return origin;
  }
  return "manual";
}

function formatTime(ms: number): string {
  if (!ms) return "";
  const d = new Date(ms);
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  ) {
    return `今天 ${hm}`;
  }
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (
    d.getFullYear() === y.getFullYear() &&
    d.getMonth() === y.getMonth() &&
    d.getDate() === y.getDate()
  ) {
    return `昨天 ${hm}`;
  }
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`;
}

function shortPath(path: string): string {
  const parts = path.split(/[/\\]/);
  return parts[parts.length - 1] || path;
}

/** 设置页「历史与生词」面板：独立管理查词历史与生词本，支持搜索、备注/标签编辑及 Anki UTF-8 TSV 导出 */
export default function VocabTab({ f, jump }: { f: ConfigForm; jump?: { tab: number } }) {
  const [subTab, setSubTab] = useState<SubTab>("history");
  const [query, setQuery] = useState("");
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [vocab, setVocab] = useState<VocabEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [confirmClear, setConfirmClear] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState("");
  const [tagsDraft, setTagsDraft] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);
  const [exporting, setExporting] = useState(false);

  const [copiedId, setCopiedId] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const noticeTimerRef = useRef<number | undefined>(undefined);
  const copiedTimerRef = useRef<number | undefined>(undefined);

  const flashNotice = useCallback((msg: string) => {
    setError("");
    setNotice(msg);
    if (noticeTimerRef.current !== undefined) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => setNotice(""), 3200);
  }, []);

  const reload = useCallback(async () => {
    try {
      const [h, v] = await Promise.all([listHistory(), listVocab()]);
      setHistory(h);
      setVocab(v);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let disposed = false;
    reload();
    let unlisten: (() => void) | undefined;
    listen("study-store-changed", () => {
      if (!disposed) void reload();
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    const onFocus = () => {
      if (!disposed) void reload();
    };
    window.addEventListener("focus", onFocus);
    return () => {
      disposed = true;
      unlisten?.();
      window.removeEventListener("focus", onFocus);
      if (noticeTimerRef.current !== undefined) clearTimeout(noticeTimerRef.current);
      if (copiedTimerRef.current !== undefined) clearTimeout(copiedTimerRef.current);
    };
  }, [reload]);

  const savedWordKeys = useMemo(
    () => new Set(vocab.map((item) => normalizeWordKey(item.word))),
    [vocab]
  );

  const filteredHistory = useMemo(
    () => filterStudyEntries(history, query),
    [history, query]
  );
  const filteredVocab = useMemo(
    () => filterStudyEntries(vocab, query),
    [vocab, query]
  );

  const handleCopyEntry = (id: string, word: string, translation: string) => {
    const text = translation ? `${word}\n${translation}` : word;
    invoke("copy_text", { text })
      .then(() => {
        setCopiedId(id);
        if (copiedTimerRef.current !== undefined) clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = window.setTimeout(() => setCopiedId(""), 1400);
      })
      .catch((e) => setError(String(e)));
  };

  const handleStarHistory = async (item: HistoryEntry) => {
    setError("");
    const saved = vocab.find(entry => normalizeWordKey(entry.word) === normalizeWordKey(item.word));
    if (saved) return changeEntries([saved.id], "vocab");
    const payload: StudyEntryInput = {
      word: item.word,
      translation: item.translation,
      senses: item.senses,
      usphone: item.usphone,
      ukphone: item.ukphone,
      source: item.source,
      source_label: item.source_label,
      origin: normalizeOrigin(item.origin),
    };
    try {
      const res = await toggleVocab(payload);
      await reload();
      flashNotice(
        res.saved ? `已收藏「${item.word}」到生词本` : `已从生词本移除「${item.word}」`
      );
    } catch (e) {
      setError(String(e));
    }
  };

  const [managing, setManaging] = useState(false);
  const [checked, setChecked] = useState<string[]>([]);
  const [undo, setUndo] = useState("");
  const [deleting, setDeleting] = useState(false);
  const visible = subTab === "history" ? filteredHistory : filteredVocab;
  const selected = useMemo(() => {
    const ids = new Set(checked);
    return visible.filter(item => ids.has(item.id)).map(item => item.id);
  }, [checked, visible]);

  useEffect(() => {
    setChecked([]);
    setConfirmClear(false);
  }, [subTab, query, managing]);
  useEffect(() => {
    if (!undo) return;
    const timer = setTimeout(() => setUndo(""), 29000);
    return () => clearTimeout(timer);
  }, [undo]);

  const changeEntries = async (ids?: string[], kind = subTab) => {
    if (deleting) return;
    setDeleting(true);
    setError("");
    try {
      if (ids) {
        setUndo(await invoke<string>("delete_study_entries", { kind, ids }));
        if (editingId && ids.includes(editingId)) setEditingId(null);
      } else {
        await invoke("undo_study_delete", { token: undo });
        setUndo("");
        flashNotice("已撤销删除，保留了期间新增的记录");
      }
      setChecked([]);
      setConfirmClear(false);
      await reload();
    } catch (e) {
      setError(String(e));
    } finally {
      setDeleting(false);
    }
  };

  const checkbox = (item: HistoryEntry | VocabEntry) => managing && (
    <input type="checkbox" checked={checked.includes(item.id)} aria-label={"选择 " + item.word}
      disabled={deleting || confirmClear}
      onChange={e => setChecked(e.target.checked ? [...checked, item.id] : checked.filter(id => id !== item.id))} />
  );

  const startEdit = (item: VocabEntry) => {
    setEditingId(item.id);
    setNoteDraft(item.note);
    setTagsDraft(item.tags.join(" "));
    setError("");
  };

  const cancelEdit = () => {
    setEditingId(null);
    setNoteDraft("");
    setTagsDraft("");
  };

  const handleSaveEdit = async (id: string) => {
    if (savingEdit) return;
    setSavingEdit(true);
    setError("");
    try {
      const tags = parseTagsInput(tagsDraft);
      const updated = await updateVocabNote(id, noteDraft, tags);
      setVocab((prev) => prev.map((it) => (it.id === id ? updated : it)));
      setEditingId(null);
      flashNotice("已更新备注与标签");
    } catch (e) {
      setError(String(e));
    } finally {
      setSavingEdit(false);
    }
  };

  const exportIds = managing ? selected : query.trim() ? filteredVocab.map(v => v.id) : undefined;
  const exportCount = exportIds?.length ?? filteredVocab.length;

  const handleCopyTsv = async () => {
    if (exportCount === 0 || exporting) return;
    setExporting(true);
    setError("");
    try {
      const tsv = await buildVocabTsv(exportIds);
      await invoke("copy_text", { text: tsv });
      flashNotice(`已复制 ${exportCount} 条生词 TSV 到剪贴板（可直接导入 Anki）`);
    } catch (e) {
      setError(String(e));
    } finally {
      setExporting(false);
    }
  };

  const handleExportTsvFile = async () => {
    if (exportCount === 0 || exporting) return;
    setExporting(true);
    setError("");
    try {
      const savedPath = await exportVocabTsvFile(exportIds);
      if (savedPath) {
        flashNotice(`已导出 ${exportCount} 条生词到 ${shortPath(savedPath)}`);
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setExporting(false);
    }
  };

  useEffect(() => { if (jump) { setSubTab(jump.tab === 1 ? "vocab" : "history"); setConfirmClear(false); } }, [jump]);

  return (
    <div className={vs.wrap}>
      <div className={vs.toolbar}>
        <div className={vs.searchRow}>
        <div className={vs.searchWrap}>
          <span className={vs.searchIcon} aria-hidden="true">
            <SearchIcon />
          </span>
          <input
            type="text"
            className={vs.searchInput}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索词条、译文、备注或标签"
            title="用空格分隔多个关键词"
            aria-label="搜索历史与生词"
            spellCheck={false}
          />
          {query && (
            <button
              type="button"
              className={vs.searchClear}
              title="清空搜索"
              aria-label="清空搜索"
              onClick={() => setQuery("")}
            >
              ×
            </button>
          )}
        </div>

        <button type="button" className={vs.actionBtn} onClick={() => setManaging(!managing)}>
          {managing ? "完成" : "管理"}
        </button>
        {subTab === "history" && <div className={vs.historyToggle} title="仅记录原文与译文，不保存截图原图">
          记录历史
            <label
              className={s.switch}
              title={f.historyEnabled ? "关闭查词历史记录" : "开启查词历史记录"}
            >
              <input
                type="checkbox"
                aria-label="记录查词历史"
                checked={f.historyEnabled}
                disabled={f.loadFailed}
                onChange={(e) => f.toggleHistoryEnabled(e.target.checked)}
              />
            </label>
        </div>}
        </div>
        <div className={vs.barRow}>
          <div className={vs.segment} role="tablist" aria-label="历史与生词切换">
            <button
              type="button"
              role="tab"
              aria-selected={subTab === "history"}
              className={`${vs.segBtn}${subTab === "history" ? ` ${vs.segBtnActive}` : ""}`}
              onClick={() => {
                setSubTab("history");
                setConfirmClear(false);
              }}
            >
              查词历史{history.length > 0 ? ` (${history.length})` : ""}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={subTab === "vocab"}
              className={`${vs.segBtn}${subTab === "vocab" ? ` ${vs.segBtnActive}` : ""}`}
              onClick={() => {
                setSubTab("vocab");
                setConfirmClear(false);
              }}
            >
              生词本 ({vocab.length})
            </button>
          </div>

          <div className={vs.actions}>
            {subTab === "history" ? (
              <button
                type="button"
                className={`${vs.actionBtn} ${vs.actionBtnDanger}`}
                disabled={managing || history.length === 0}
                onClick={() => setConfirmClear(true)}
              >
                <TrashIcon /> 清空历史
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className={vs.actionBtn}
                  disabled={exportCount === 0 || exporting}
                  title="复制 UTF-8 Anki TSV 到剪贴板"
                  onClick={handleCopyTsv}
                >
                  <CopyIcon /> 复制 TSV
                </button>
                <button
                  type="button"
                  className={`${vs.actionBtn} ${vs.actionBtnPrimary}`}
                  disabled={exportCount === 0 || exporting}
                  title="导出 UTF-8 TSV 文件，可直接导入 Anki"
                  onClick={handleExportTsvFile}
                >
                  <DownloadIcon /> 导出 Anki
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      {managing && !confirmClear && (
        <div className={vs.manageBar}>
          <button className={vs.actionBtn} disabled={!visible.length}
            onClick={() => setChecked(selected.length === visible.length ? [] : visible.map(item => item.id))}>
            {visible.length && selected.length === visible.length ? "取消全选" : "全选当前结果"}
          </button>
          <button className={vs.actionBtn + " " + vs.actionBtnDanger} disabled={deleting || !selected.length}
            onClick={() => setConfirmClear(true)}>删除所选 ({selected.length})</button>
        </div>
      )}
      {undo && <div className={vs.noticeBar} role="status">已删除记录　
        <button className={vs.actionBtn} disabled={deleting} onClick={() => changeEntries()}>撤销删除</button>
      </div>}
      {confirmClear && (
        <div className={vs.confirmBar} role="alert">
          <span className={vs.confirmText}>
            {managing ? "确定删除所选 " + selected.length + " 条记录？" : "确定清空全部 " + history.length + " 条查词历史？生词本不受影响。"}
          </span>
          <div className={vs.confirmBtns}>
            <button
              type="button"
              className={vs.actionBtn}
              onClick={() => setConfirmClear(false)}
            >
              取消
            </button>
            <button
              type="button"
              className={vs.dangerSolidBtn}
              disabled={deleting || (managing && !selected.length)}
              onClick={() => changeEntries(managing ? selected : history.map(item => item.id))}
            >
              {managing ? "确认删除" : "确认清空"}
            </button>
          </div>
        </div>
      )}

      {(error || f.saveError) && <div className={vs.errorBar}>{error || f.saveError}</div>}
      {notice && !error && <div className={vs.noticeBar}>{notice}</div>}

      {subTab === "history" ? (
        <div className={vs.list}>
          {loading ? (
            <div className={vs.empty}>正在加载查词历史…</div>
          ) : filteredHistory.length === 0 ? (
            <div className={vs.empty}>
              {query.trim()
                ? "未找到匹配的查词历史"
                : !f.historyEnabled
                  ? "查词历史记录已关闭；开启上方开关后会保存新记录，生词本不受影响。"
                  : "查词后，原文与译文会显示在这里。"}
            </div>
          ) : (
            filteredHistory.map((item) => {
              const saved = savedWordKeys.has(normalizeWordKey(item.word));
              const phone = formatPhonetic(item.usphone, item.ukphone);
              const src = item.source_label || (item.source ? sourceLabel(item.source) : "");
              return (
                <div className={vs.item} key={item.id}>
                  <div className={vs.itemHead}>
                    {checkbox(item)}
                    <div className={vs.wordBlock}>
                      <div className={vs.wordRow}>
                        <span className={vs.word}>{item.word}</span>
                        {phone && <span className={vs.phone}>{phone}</span>}
                      </div>
                    </div>
                    <div className={vs.rowActions}>
                      <button
                        type="button"
                        className={"icon-btn" + (saved ? " ok starred" : "")}
                        title={saved ? "取消收藏生词" : "收藏到生词本"}
                        aria-label={saved ? "取消收藏生词" : "收藏到生词本"}
                        aria-pressed={saved}
                        onClick={() => handleStarHistory(item)}
                      >
                        <StarIcon filled={saved} />
                      </button>
                      <button
                        type="button"
                        className={"icon-btn" + (copiedId === item.id ? " ok" : "")}
                        title="复制词条与译文"
                        aria-label="复制词条与译文"
                        onClick={() => handleCopyEntry(item.id, item.word, item.translation)}
                      >
                        {copiedId === item.id ? <CheckIcon /> : <CopyIcon />}
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        title="删除该条历史"
                        aria-label="删除该条历史"
                        onClick={() => changeEntries([item.id])}
                      >
                        <TrashIcon />
                      </button>
                    </div>
                  </div>
                  {item.translation && <div className={vs.translation}>{item.translation}</div>}
                  <div className={vs.metaRow}>
                    <span className={vs.pill}>{originLabel(item.origin)}</span>
                    {src && <span className={vs.pill}>{src}</span>}
                    {item.lookup_count > 1 && (
                      <span className={vs.countPill}>查词 {item.lookup_count} 次</span>
                    )}
                    <span className={vs.time}>{formatTime(item.updated_at)}</span>
                  </div>
                </div>
              );
            })
          )}
        </div>
      ) : (
        <div className={vs.list}>
          {loading ? (
            <div className={vs.empty}>正在加载生词本…</div>
          ) : filteredVocab.length === 0 ? (
            <div className={vs.empty}>
              {query.trim()
                ? "未找到匹配的生词"
                : "点击译文旁的星标，即可收藏到生词本。"}
            </div>
          ) : (
            filteredVocab.map((item) => {
              const phone = formatPhonetic(item.usphone, item.ukphone);
              const src = item.source_label || (item.source ? sourceLabel(item.source) : "");
              const isEditing = editingId === item.id;
              return (
                <div className={vs.item} key={item.id}>
                  <div className={vs.itemHead}>
                    {checkbox(item)}
                    <div className={vs.wordBlock}>
                      <div className={vs.wordRow}>
                        <span className={vs.word}>{item.word}</span>
                        {phone && <span className={vs.phone}>{phone}</span>}
                      </div>
                    </div>
                    <div className={vs.rowActions}>
                      <button
                        type="button"
                        className={"icon-btn" + (isEditing ? " ok" : "")}
                        title="编辑备注与标签"
                        aria-label="编辑备注与标签"
                        onClick={() => (isEditing ? cancelEdit() : startEdit(item))}
                      >
                        <EditIcon />
                      </button>
                      <button
                        type="button"
                        className={"icon-btn" + (copiedId === item.id ? " ok" : "")}
                        title="复制词条与译文"
                        aria-label="复制词条与译文"
                        onClick={() => handleCopyEntry(item.id, item.word, item.translation)}
                      >
                        {copiedId === item.id ? <CheckIcon /> : <CopyIcon />}
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        title="从生词本移除"
                        aria-label="从生词本移除"
                        onClick={() => changeEntries([item.id])}
                      >
                        <TrashIcon />
                      </button>
                    </div>
                  </div>
                  {item.translation && <div className={vs.translation}>{item.translation}</div>}
                  {!isEditing && item.note && <div className={vs.noteBox}>{item.note}</div>}
                  {!isEditing && item.tags.length > 0 && (
                    <div className={vs.tagsRow}>
                      {item.tags.map((tag) => (
                        <span key={tag} className={vs.tagPill}>
                          #{tag}
                        </span>
                      ))}
                    </div>
                  )}
                  <div className={vs.metaRow}>
                    <span className={vs.pill}>{originLabel(item.origin)}</span>
                    {src && <span className={vs.pill}>{src}</span>}
                    <span className={vs.time}>{formatTime(item.updated_at)}</span>
                  </div>

                  {isEditing && (
                    <div className={vs.editor}>
                      <label className={vs.editorLabel}>
                        备注（支持多行，导出 Anki 时自动转为单行）
                        <textarea
                          className={vs.editorTextarea}
                          value={noteDraft}
                          onChange={(e) => setNoteDraft(e.target.value)}
                          placeholder="写下例句、助记或语境说明…"
                        />
                      </label>
                      <label className={vs.editorLabel}>
                        标签（空格或逗号分隔，自动作为 Anki 第 5 列标签）
                        <input
                          type="text"
                          className={vs.editorInput}
                          value={tagsDraft}
                          onChange={(e) => setTagsDraft(e.target.value)}
                          placeholder="例如：论文 NLP CET6"
                          onKeyDown={(e) => {
                            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                            if (e.key === "Enter") {
                              e.preventDefault();
                              void handleSaveEdit(item.id);
                            } else if (e.key === "Escape") {
                              cancelEdit();
                            }
                          }}
                        />
                      </label>
                      <div className={vs.editorActions}>
                        <button
                          type="button"
                          className={vs.actionBtn}
                          disabled={savingEdit}
                          onClick={cancelEdit}
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          className={`${vs.actionBtn} ${vs.actionBtnPrimary}`}
                          disabled={savingEdit}
                          onClick={() => handleSaveEdit(item.id)}
                        >
                          {savingEdit ? "保存中…" : "保存"}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
