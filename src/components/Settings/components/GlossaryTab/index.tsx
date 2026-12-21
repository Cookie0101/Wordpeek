import { useEffect, useMemo, useRef, useState } from "react";
import type { GlossaryProject, GlossaryStore, GlossaryTerm } from "../../../../types";
import {
  createGlossaryProject,
  deleteGlossaryProject,
  deleteGlossaryTerm,
  getGlossaryStore,
  importGlossaryTerms,
  parseBulkGlossaryText,
  setActiveGlossaryProject,
  updateGlossaryProject,
  upsertGlossaryTerm,
} from "../../../../lib/glossary";
import s from "../../index.module.css";
import g from "./index.module.css";

const EMPTY_STORE: GlossaryStore = { active_project_id: null, projects: [] };

interface TermDraft {
  id: string;
  source: string;
  target: string;
  note: string;
  case_sensitive: boolean;
  enabled: boolean;
}

const BLANK_TERM: TermDraft = {
  id: "",
  source: "",
  target: "",
  note: "",
  case_sensitive: false,
  enabled: true,
};

/** 「术语表」设置页：按项目维护专业术语，支持切换启用项目、增删改查与批量导入 */
export default function GlossaryTab() {
  const [store, setStore] = useState<GlossaryStore>(EMPTY_STORE);
  const [selectedId, setSelectedId] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const noticeTimerRef = useRef<number | undefined>(undefined);

  // 新建项目表单
  const [creatingProject, setCreatingProject] = useState(false);
  const [newProjName, setNewProjName] = useState("");
  const [newProjDesc, setNewProjDesc] = useState("");

  // 编辑当前项目表单
  const [editingProject, setEditingProject] = useState(false);
  const [editProjName, setEditProjName] = useState("");
  const [editProjDesc, setEditProjDesc] = useState("");
  const [confirmDeleteProj, setConfirmDeleteProj] = useState(false);

  // 术语搜索 / 新增编辑 / 批量导入
  const [query, setQuery] = useState("");
  const [showTermForm, setShowTermForm] = useState(false);
  const [termDraft, setTermDraft] = useState<TermDraft>(BLANK_TERM);
  const [showBulk, setShowBulk] = useState(false);
  const [bulkText, setBulkText] = useState("");

  const flashNotice = (msg: string) => {
    setNotice(msg);
    if (noticeTimerRef.current !== undefined) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => setNotice(""), 2800);
  };

  const syncSelected = (next: GlossaryStore, preferred?: string) => {
    setStore(next);
    setSelectedId((cur) => {
      const candidate = preferred ?? cur;
      if (candidate && next.projects.some((p) => p.id === candidate)) return candidate;
      if (next.active_project_id && next.projects.some((p) => p.id === next.active_project_id)) {
        return next.active_project_id;
      }
      return next.projects[0]?.id ?? "";
    });
  };

  useEffect(() => {
    let cancelled = false;
    const refresh = () => {
      getGlossaryStore()
        .then((next) => {
          if (cancelled) return;
          syncSelected(next);
          setLoading(false);
        })
        .catch((err) => {
          if (cancelled) return;
          setError(String(err));
          setLoading(false);
        });
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", refresh);
      if (noticeTimerRef.current !== undefined) clearTimeout(noticeTimerRef.current);
    };
  }, []);

  const selectedProject: GlossaryProject | null = useMemo(
    () => store.projects.find((p) => p.id === selectedId) ?? null,
    [store.projects, selectedId]
  );

  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const find = (e: KeyboardEvent) => {
      if (!e.isComposing && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f" && searchRef.current) {
        e.preventDefault();
        searchRef.current.focus();
        searchRef.current.select();
      }
    };
    window.addEventListener("keydown", find);
    return () => window.removeEventListener("keydown", find);
  }, []);

  const filteredTerms = useMemo(() => {
    if (!selectedProject) return [];
    if (!query.trim()) return selectedProject.terms;
    const keywords = query.trim().toLowerCase().split(/\s+/);
    return selectedProject.terms.filter(term => {
      const text = [term.source, term.target, term.note].join(" ").toLowerCase();
      return keywords.every(keyword => text.includes(keyword));
    });
  }, [selectedProject, query]);

  const bulkPreview = useMemo(() => parseBulkGlossaryText(bulkText), [bulkText]);

  const runAction = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleActiveChange = (nextId: string) => {
    const id = nextId || null;
    void runAction(async () => {
      const next = await setActiveGlossaryProject(id);
      syncSelected(next, id ?? undefined);
      const active = next.projects.find((p) => p.id === next.active_project_id);
      flashNotice(active ? `当前已启用「${active.name}」` : "已关闭专业术语表");
    });
  };

  const handleCreateProject = () => {
    const name = newProjName.trim();
    if (!name) {
      setError("项目名称不能为空");
      return;
    }
    void runAction(async () => {
      const prevIds = new Set(store.projects.map((p) => p.id));
      const next = await createGlossaryProject(name, newProjDesc.trim());
      const created = next.projects.find((p) => !prevIds.has(p.id));
      syncSelected(next, created?.id);
      setCreatingProject(false);
      setNewProjName("");
      setNewProjDesc("");
      setEditingProject(false);
      setConfirmDeleteProj(false);
      flashNotice(`已创建项目「${name}」`);
    });
  };

  const startEditProject = () => {
    if (!selectedProject) return;
    setEditProjName(selectedProject.name);
    setEditProjDesc(selectedProject.description);
    setEditingProject(true);
    setConfirmDeleteProj(false);
  };

  const handleUpdateProject = () => {
    if (!selectedProject) return;
    const name = editProjName.trim();
    if (!name) {
      setError("项目名称不能为空");
      return;
    }
    void runAction(async () => {
      const next = await updateGlossaryProject(selectedProject.id, name, editProjDesc.trim());
      syncSelected(next, selectedProject.id);
      setEditingProject(false);
      flashNotice(`已更新项目「${name}」`);
    });
  };

  const handleDeleteProject = () => {
    if (!selectedProject) return;
    const removedName = selectedProject.name;
    void runAction(async () => {
      const next = await deleteGlossaryProject(selectedProject.id);
      syncSelected(next, "");
      setConfirmDeleteProj(false);
      setEditingProject(false);
      setShowTermForm(false);
      setShowBulk(false);
      flashNotice(`已删除项目「${removedName}」`);
    });
  };

  const openNewTerm = () => {
    setTermDraft(BLANK_TERM);
    setShowTermForm(true);
    setShowBulk(false);
    setError("");
  };

  const openEditTerm = (term: GlossaryTerm) => {
    setTermDraft({
      id: term.id,
      source: term.source,
      target: term.target,
      note: term.note ?? "",
      case_sensitive: term.case_sensitive,
      enabled: term.enabled,
    });
    setShowTermForm(true);
    setShowBulk(false);
    setError("");
  };

  const handleSaveTerm = () => {
    if (!selectedProject) return;
    const source = termDraft.source.trim();
    const target = termDraft.target.trim();
    if (!source || !target) {
      setError("术语原文和译文都不能为空");
      return;
    }
    const payload: GlossaryTerm = {
      id: termDraft.id,
      source,
      target,
      note: termDraft.note.trim() || null,
      case_sensitive: termDraft.case_sensitive,
      enabled: termDraft.enabled,
    };
    const isEdit = Boolean(termDraft.id);
    void runAction(async () => {
      const next = await upsertGlossaryTerm(selectedProject.id, payload);
      syncSelected(next, selectedProject.id);
      setShowTermForm(false);
      setTermDraft(BLANK_TERM);
      flashNotice(isEdit ? `已更新术语「${source}」` : `已添加术语「${source}」`);
    });
  };

  const handleQuickUpdateTerm = (term: GlossaryTerm, patch: Partial<GlossaryTerm>) => {
    if (!selectedProject) return;
    void runAction(async () => {
      const next = await upsertGlossaryTerm(selectedProject.id, { ...term, ...patch });
      syncSelected(next, selectedProject.id);
    });
  };

  const handleDeleteTerm = (term: GlossaryTerm) => {
    if (!selectedProject) return;
    void runAction(async () => {
      const next = await deleteGlossaryTerm(selectedProject.id, term.id);
      syncSelected(next, selectedProject.id);
      if (termDraft.id === term.id) {
        setShowTermForm(false);
        setTermDraft(BLANK_TERM);
      }
      flashNotice(`已删除术语「${term.source}」`);
    });
  };

  const handleImportBulk = () => {
    if (!selectedProject) return;
    if (bulkPreview.items.length === 0) {
      setError("未解析到有效术语，请按「原文<Tab>译文」或「原文=译文」每行一条输入");
      return;
    }
    void runAction(async () => {
      const res = await importGlossaryTerms(selectedProject.id, bulkText);
      syncSelected(res.store, selectedProject.id);
      setBulkText("");
      setShowBulk(false);
      flashNotice(
        `批量导入完成：新增 ${res.added} 条，更新 ${res.updated} 条，跳过 ${res.skipped} 条`
      );
    });
  };

  return (
    <>

      <div className={s.accList}>
        <div className={g.activeRow}>
          <div className={s.settingMeta}>
            <div className={s.settingName}>翻译时启用术语表</div>
            <div className={s.settingDesc}>
              切换后对下次翻译生效
            </div>
          </div>
          <select
            className={g.activeSelect}
            value={store.active_project_id ?? ""}
            disabled={loading || busy}
            aria-label="当前启用的术语表项目"
            onChange={(e) => handleActiveChange(e.target.value)}
          >
            <option value="">关闭术语表</option>
            {store.projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}（{p.terms.length} 条）
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className={s.groupHeader} style={{ marginTop: 14 }}>
        <span className={s.groupTitle}>术语表项目</span>
        <button
          type="button"
          className={s.saveBtn}
          disabled={loading || busy}
          onClick={() => {
            setCreatingProject((v) => !v);
            setError("");
          }}
        >
          {creatingProject ? "收起" : "+ 新建项目"}
        </button>
      </div>

      {creatingProject && (
        <div className={g.formCard}>
          <div className={g.formGrid}>
            <label className={g.formField}>
              <span>项目名称 *</span>
              <input
                type="text"
                className={g.textInput}
                value={newProjName}
                placeholder="例如：NLP 论文 / 医学影像"
                onChange={(e) => setNewProjName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") handleCreateProject();
                }}
              />
            </label>
            <label className={g.formField}>
              <span>项目备注（选填）</span>
              <input
                type="text"
                className={g.textInput}
                value={newProjDesc}
                placeholder="如：Transformer 与大语言模型术语"
                onChange={(e) => setNewProjDesc(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") handleCreateProject();
                }}
              />
            </label>
          </div>
          <div className={g.formFooter}>
            <span className={g.bulkPreview}>创建首个项目时将自动设为当前启用</span>
            <div className={g.projectActions}>
              <button
                type="button"
                className={g.ghostBtn}
                disabled={busy}
                onClick={() => setCreatingProject(false)}
              >
                取消
              </button>
              <button
                type="button"
                className={s.saveBtn}
                disabled={busy}
                onClick={handleCreateProject}
              >
                创建项目
              </button>
            </div>
          </div>
        </div>
      )}

      {store.projects.length === 0 ? (
        <div className={s.accList}>
          <div className={s.emptyMdx}>
            为论文或阅读项目新建术语表。可逐条添加，也可以按行批量导入。
          </div>
        </div>
      ) : (
        <>
          <div className={g.projectStrip} role="tablist" aria-label="术语表项目列表">
            {store.projects.map((p) => {
              const isSelected = p.id === selectedProject?.id;
              const isActive = p.id === store.active_project_id;
              return (
                <button
                  key={p.id}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  className={`${g.projectPill}${isSelected ? ` ${g.projectPillSelected}` : ""}`}
                  onClick={() => {
                    setSelectedId(p.id);
                    setEditingProject(false);
                    setConfirmDeleteProj(false);
                    setShowTermForm(false);
                    setShowBulk(false);
                    setQuery("");
                    setError("");
                  }}
                >
                  {isActive && <span className={g.activeDot} title="当前已启用" />}
                  <span>{p.name}</span>
                  <span className={g.pillCount}>{p.terms.length}</span>
                </button>
              );
            })}
          </div>

          {selectedProject && (
            <>
              <div className={g.projectCard}>
                {editingProject ? (
                  <>
                    <div className={g.formGrid}>
                      <label className={g.formField}>
                        <span>项目名称 *</span>
                        <input
                          type="text"
                          className={g.textInput}
                          value={editProjName}
                          onChange={(e) => setEditProjName(e.target.value)}
                        />
                      </label>
                      <label className={g.formField}>
                        <span>项目备注</span>
                        <input
                          type="text"
                          className={g.textInput}
                          value={editProjDesc}
                          onChange={(e) => setEditProjDesc(e.target.value)}
                        />
                      </label>
                    </div>
                    <div className={g.formFooter}>
                      <span />
                      <div className={g.projectActions}>
                        <button
                          type="button"
                          className={g.ghostBtn}
                          disabled={busy}
                          onClick={() => setEditingProject(false)}
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          className={s.saveBtn}
                          disabled={busy}
                          onClick={handleUpdateProject}
                        >
                          保存项目
                        </button>
                      </div>
                    </div>
                  </>
                ) : (
                  <div className={g.projectHead}>
                    <div className={g.projectMeta}>
                      <div className={g.projectTitleRow}>
                        <span className={g.projectTitle}>{selectedProject.name}</span>
                        {store.active_project_id === selectedProject.id && (
                          <span className={g.activeBadge}>当前启用</span>
                        )}
                      </div>
                      <div className={g.projectDesc}>
                        {selectedProject.description || "无项目备注 · 共 " + selectedProject.terms.length + " 条术语"}
                      </div>
                    </div>
                    <div className={g.projectActions}>
                      {store.active_project_id !== selectedProject.id ? (
                        <button
                          type="button"
                          className={g.ghostBtn}
                          disabled={busy}
                          onClick={() => handleActiveChange(selectedProject.id)}
                        >
                          设为启用
                        </button>
                      ) : (
                        <button
                          type="button"
                          className={g.ghostBtn}
                          disabled={busy}
                          onClick={() => handleActiveChange("")}
                        >
                          停用
                        </button>
                      )}
                      <button
                        type="button"
                        className={g.ghostBtn}
                        disabled={busy}
                        onClick={startEditProject}
                      >
                        重命名
                      </button>
                      {confirmDeleteProj ? (
                        <>
                          <button
                            type="button"
                            className={g.dangerBtn}
                            disabled={busy}
                            onClick={handleDeleteProject}
                          >
                            确认删除
                          </button>
                          <button
                            type="button"
                            className={g.ghostBtn}
                            disabled={busy}
                            onClick={() => setConfirmDeleteProj(false)}
                          >
                            取消
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className={g.dangerBtn}
                          disabled={busy}
                          onClick={() => setConfirmDeleteProj(true)}
                        >
                          删除
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>

              <div className={g.toolbar}>
                <input
                  ref={searchRef}
                  aria-label="搜索术语"
                  title="Ctrl+F 搜索，空格分隔多个关键词"
                  type="search"
                  className={g.searchInput}
                  value={query}
                  placeholder={`在「${selectedProject.name}」中搜索原文、译文或备注…`}
                  onChange={(e) => setQuery(e.target.value)}
                />
                {query && <small role="status">{filteredTerms.length}/{selectedProject.terms.length}</small>}
                <button
                  type="button"
                  className={g.ghostBtn}
                  disabled={busy}
                  onClick={() => {
                    setShowBulk((v) => !v);
                    setShowTermForm(false);
                    setError("");
                  }}
                >
                  {showBulk ? "收起导入" : "批量导入"}
                </button>
                <button
                  type="button"
                  className={s.saveBtn}
                  disabled={busy}
                  onClick={openNewTerm}
                >
                  + 新增术语
                </button>
              </div>

              {showTermForm && (
                <div className={g.formCard} onKeyDown={e => {
                  if (busy || e.nativeEvent.isComposing) return;
                  if (e.key === "Escape") {
                    e.stopPropagation();
                    setShowTermForm(false);
                    setTermDraft(BLANK_TERM);
                  } else if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                    e.preventDefault();
                    handleSaveTerm();
                  }
                }}>
                  <div className={g.formGrid}>
                    <label className={g.formField}>
                      <span>原文术语 *</span>
                      <input
                        type="text"
                        className={g.textInput}
                        autoFocus
                        value={termDraft.source}
                        spellCheck={false}
                        placeholder="如：multi-head attention"
                        onChange={(e) => setTermDraft((d) => ({ ...d, source: e.target.value }))}
                      />
                    </label>
                    <label className={g.formField}>
                      <span>专业译文 *</span>
                      <input
                        type="text"
                        className={g.textInput}
                        value={termDraft.target}
                        placeholder="如：多头注意力"
                        onChange={(e) => setTermDraft((d) => ({ ...d, target: e.target.value }))}
                      />
                    </label>
                  </div>
                  <label className={g.formField}>
                    <span>备注（选填）</span>
                    <input
                      type="text"
                      className={g.textInput}
                      value={termDraft.note}
                      placeholder="补充用法说明或语境提示"
                      onChange={(e) => setTermDraft((d) => ({ ...d, note: e.target.value }))}
                    />
                  </label>
                  <div className={g.formFooter}>
                    <div className={g.checkGroup}>
                      <label className={g.checkLabel}>
                        <input
                          type="checkbox"
                          checked={termDraft.case_sensitive}
                          onChange={(e) =>
                            setTermDraft((d) => ({ ...d, case_sensitive: e.target.checked }))
                          }
                        />
                        <span>区分大小写</span>
                      </label>
                      <label className={g.checkLabel}>
                        <input
                          type="checkbox"
                          checked={termDraft.enabled}
                          onChange={(e) =>
                            setTermDraft((d) => ({ ...d, enabled: e.target.checked }))
                          }
                        />
                        <span>启用</span>
                      </label>
                    </div>
                    <div className={g.projectActions}>
                      <button
                        type="button"
                        className={g.ghostBtn}
                        disabled={busy}
                        onClick={() => {
                          setShowTermForm(false);
                          setTermDraft(BLANK_TERM);
                        }}
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        className={s.saveBtn}
                        disabled={busy}
                        title="Ctrl+Enter 保存，Esc 取消"
                        onClick={handleSaveTerm}
                      >
                        {termDraft.id ? "保存修改" : "添加术语"}
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {showBulk && (
                <div className={g.formCard}>
                  <label className={g.formField}>
                    <span>批量导入术语（每行一条，支持 Tab 分隔或等号格式）</span>
                    <textarea
                      className={g.bulkArea}
                      value={bulkText}
                      spellCheck={false}
                      placeholder={
                        "multi-head attention\t多头注意力\tTransformer 核心模块\nself-attention=自注意力\n# 井号开头为注释，空行自动忽略"
                      }
                      onChange={(e) => setBulkText(e.target.value)}
                    />
                  </label>
                  <div className={g.formFooter}>
                    <span className={g.bulkPreview}>
                      已解析 {bulkPreview.items.length} 条
                      {bulkPreview.skipped > 0 ? `，将忽略 ${bulkPreview.skipped} 行无效格式` : ""}
                    </span>
                    <div className={g.projectActions}>
                      <button
                        type="button"
                        className={g.ghostBtn}
                        disabled={busy}
                        onClick={() => setShowBulk(false)}
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        className={s.saveBtn}
                        disabled={busy || bulkPreview.items.length === 0}
                        onClick={handleImportBulk}
                      >
                        一键导入
                      </button>
                    </div>
                  </div>
                </div>
              )}

              <div className={s.accList}>
                {filteredTerms.length === 0 ? (
                  <div className={s.emptyMdx}>
                    {selectedProject.terms.length === 0
                      ? "当前项目暂无术语。点击「+ 新增术语」或「批量导入」开始维护。"
                      : `没有匹配「${query.trim()}」的术语。`}
                  </div>
                ) : (
                  filteredTerms.map((term) => (
                    <div
                      key={term.id}
                      className={`${s.accItem}${term.enabled ? "" : ` ${s.off}`}`}
                    >
                      <div className={g.termRow}>
                        <div className={g.termInfo}>
                          <div className={g.termPair}>
                            <span className={g.termSource}>{term.source}</span>
                            <span className={g.termArrow} aria-hidden="true">
                              →
                            </span>
                            <span className={g.termTarget}>{term.target}</span>
                          </div>
                          {term.note && <div className={g.termNote}>{term.note}</div>}
                        </div>
                        <div className={g.termActions}>
                          <button
                            type="button"
                            className={`${g.caseBtn}${term.case_sensitive ? ` ${g.caseBtnOn}` : ""}`}
                            disabled={busy}
                            title={term.case_sensitive ? "当前区分大小写（点击切换）" : "当前不区分大小写（点击切换）"}
                            aria-pressed={term.case_sensitive}
                            onClick={() =>
                              handleQuickUpdateTerm(term, {
                                case_sensitive: !term.case_sensitive,
                              })
                            }
                          >
                            Aa
                          </button>
                          <label
                            className={s.switch}
                            title={term.enabled ? "已启用此术语" : "已停用此术语"}
                          >
                            <input
                              type="checkbox"
                              checked={term.enabled}
                              disabled={busy}
                              onChange={(e) =>
                                handleQuickUpdateTerm(term, { enabled: e.target.checked })
                              }
                            />
                          </label>
                          <button
                            type="button"
                            className={g.ghostBtn}
                            disabled={busy}
                            onClick={() => openEditTerm(term)}
                          >
                            编辑
                          </button>
                          <button
                            type="button"
                            className={s.removeBtn}
                            disabled={busy}
                            title="删除此术语"
                            aria-label={`删除术语 ${term.source}`}
                            onClick={() => handleDeleteTerm(term)}
                          >
                            ×
                          </button>
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </>
          )}
        </>
      )}

      {notice && <div className={g.noticeBar}>{notice}</div>}
      {error && (
        <div className={g.errorBar} role="alert">
          {error}
        </div>
      )}
    </>
  );
}
