import { useEffect, useState } from "react";
import { type ConfigForm } from "../../../../hooks/useConfigForm";
import {
  DICT_MODE_OPTIONS,
  DICT_SOURCE_HINTS,
  SOURCE_LABELS,
} from "../../../../lib/sourceLabels";
import type { DictMode, MdxDictConfig } from "../../../../types";
import s from "../../index.module.css";

function shortFileName(path: string): string {
  const parts = path.split(/[/\\]/);
  return parts[parts.length - 1] || path;
}

function MdxRow({
  dict,
  index,
  total,
  disabled,
  onRename,
  onToggle,
  onMove,
  onRemove,
}: {
  dict: MdxDictConfig;
  index: number;
  total: number;
  disabled: boolean;
  onRename: (id: string, name: string) => void;
  onToggle: (id: string, enabled: boolean) => void;
  onMove: (id: string, dir: -1 | 1) => void;
  onRemove: (id: string) => void;
}) {
  const [draft, setDraft] = useState(dict.name);
  useEffect(() => {
    setDraft(dict.name);
  }, [dict.name]);

  const commit = () => {
    const trimmed = draft.trim();
    if (!trimmed) {
      setDraft(dict.name);
      return;
    }
    if (trimmed !== dict.name) {
      onRename(dict.id, trimmed);
    }
  };

  return (
    <div className={`${s.accItem}${dict.enabled ? "" : ` ${s.off}`}`}>
      <div className={s.dictRow}>
        {total > 1 && (
          <div className={s.orderBtns}>
            <button
              type="button"
              className={s.orderBtn}
              disabled={disabled || index === 0}
              title="上移优先级"
              aria-label="上移优先级"
              onClick={() => onMove(dict.id, -1)}
            >
              ↑
            </button>
            <button
              type="button"
              className={s.orderBtn}
              disabled={disabled || index === total - 1}
              title="下移优先级"
              aria-label="下移优先级"
              onClick={() => onMove(dict.id, 1)}
            >
              ↓
            </button>
          </div>
        )}
        <div className={s.dictInfo}>
          <input
            type="text"
            className={s.mdxNameInput}
            value={draft}
            disabled={disabled}
            spellCheck={false}
            placeholder="输入词典显示名"
            title="点击可自由重命名，回车保存"
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "Enter") {
                (e.target as HTMLInputElement).blur();
              } else if (e.key === "Escape") {
                setDraft(dict.name);
                (e.target as HTMLInputElement).blur();
              }
            }}
          />
          <div className={s.dictSub} title={dict.path}>
            {shortFileName(dict.path)}
          </div>
        </div>
        <label className={s.switch} title={dict.enabled ? "已启用" : "已停用"}>
          <input
            type="checkbox"
            checked={dict.enabled}
            disabled={disabled}
            onChange={(e) => onToggle(dict.id, e.target.checked)}
          />
        </label>
        <button
          type="button"
          className={s.removeBtn}
          disabled={disabled}
          title="从列表移除此词典（不删除原文件）"
          aria-label="移除词典"
          onClick={() => onRemove(dict.id)}
        >
          ×
        </button>
      </div>
    </div>
  );
}

/** 「翻译源」页：本地离线 MDX 词典 + 内置单词词典（在线/离线缓存双模式）+ 句子翻译 */
export default function TranslateTab({ f }: { f: ConfigForm }) {
  return (
    <>
      <p className={s.sectionHint}>
        查单词按顺序优先走本地离线词典（&lt;1ms），未命中再查内置词典；整句与长文走底部句子源。
      </p>

      <div className={s.groupHeader}>
        <span className={s.groupTitle}>本地离线词典（MDX）</span>
        <button
          type="button"
          className={s.saveBtn}
          disabled={f.loadFailed || f.importingMdx}
          onClick={f.importMdx}
        >
          {f.importingMdx ? "读取中…" : "+ 导入 .mdx"}
        </button>
      </div>
      <div className={s.accList}>
        {f.mdxDicts.length === 0 ? (
          <div className={s.emptyMdx}>
            尚未导入本地词典。支持导入牛津、剑桥、朗文等 MDict (<code>.mdx</code>) 词典文件，完全离线秒查，支持自由重命名与排序。
          </div>
        ) : (
          f.mdxDicts.map((dict, idx) => (
            <MdxRow
              key={dict.id}
              dict={dict}
              index={idx}
              total={f.mdxDicts.length}
              disabled={f.loadFailed}
              onRename={f.renameMdx}
              onToggle={f.toggleMdx}
              onMove={f.moveMdx}
              onRemove={f.removeMdx}
            />
          ))
        )}
      </div>

      <div className={s.groupTitle} style={{ marginTop: 14 }}>
        单词词典（在线 / 离线缓存）
      </div>
      <div className={s.accList}>
        {f.dictSources.map((ds, idx) => {
          const count = f.cacheStats[ds.id] ?? 0;
          const isOff = ds.mode === "off";
          return (
            <div key={ds.id} className={`${s.accItem}${isOff ? ` ${s.off}` : ""}`}>
              <div className={s.dictRow}>
                <div className={s.orderBtns}>
                  <button
                    type="button"
                    className={s.orderBtn}
                    disabled={f.loadFailed || idx === 0}
                    title="上移优先级"
                    aria-label="上移优先级"
                    onClick={() => f.moveDictSource(ds.id, -1)}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    className={s.orderBtn}
                    disabled={f.loadFailed || idx === f.dictSources.length - 1}
                    title="下移优先级"
                    aria-label="下移优先级"
                    onClick={() => f.moveDictSource(ds.id, 1)}
                  >
                    ↓
                  </button>
                </div>
                <div className={s.dictInfo}>
                  <div className={s.dictName}>{SOURCE_LABELS[ds.id] ?? ds.id}</div>
                  <div className={s.dictSub}>
                    <span>{DICT_SOURCE_HINTS[ds.id] ?? "免 Key"}</span>
                    <span className={s.dotSep}>·</span>
                    <span>已缓存 {count} 词</span>
                    {count > 0 && (
                      <button
                        type="button"
                        className={s.clearCacheBtn}
                        disabled={f.loadFailed}
                        title="清空该词典的本地离线缓存"
                        onClick={() => f.clearCache(ds.id)}
                      >
                        清空
                      </button>
                    )}
                  </div>
                </div>
                <select
                  className={s.modeSelect}
                  value={ds.mode}
                  disabled={f.loadFailed}
                  aria-label={`${SOURCE_LABELS[ds.id] ?? ds.id}工作模式`}
                  onChange={(e) => f.setDictMode(ds.id, e.target.value as DictMode)}
                >
                  {DICT_MODE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          );
        })}
      </div>
      <div className={s.dictLegend}>
        离线优先：先查本地缓存（&lt;0.1ms），未命中再联网并自动缓存；仅离线：完全不联网。
      </div>

      <div className={s.groupTitle} style={{ marginTop: 14 }}>
        句子翻译
      </div>
      <div className={s.accList}>
        <div className={s.accItem}>
          <div className={s.accHead}>
            <span className={s.accTitle + " " + s.accStatic}>
              {SOURCE_LABELS.deepl}
              <span className={s.permHint}>优先使用 · 免 Key（有 IP 频控）</span>
            </span>
            <label className={s.switch}>
              {/* 勾选 = 句子优先走 DeepL（必应仍在链尾兜底）；不勾 = 只走必应 */}
              <input
                type="checkbox"
                checked={f.sources.includes("deepl")}
                disabled={f.loadFailed}
                onChange={(e) => f.toggleDeepl(e.target.checked)}
              />
            </label>
            <span className={s.accChevronEmpty} />
          </div>
        </div>
        {/* 必应：默认句子源，同时是整条链的兜底，不可关 */}
        <div className={`${s.accItem} ${s.permItem}`}>
          <div className={s.accHead}>
            <span className={s.accTitle + " " + s.accStatic}>
              {SOURCE_LABELS.bing}
              <span className={s.permHint}>默认 · 自动兜底</span>
            </span>
            <span className={s.accChevronEmpty} />
          </div>
        </div>
      </div>

      {(f.saveError || f.dictNotice || f.saved) && (
        <div className={s.translateStatus}>
          {f.saveError ? (
            <span className={s.saveErrorInline}>{f.saveError}</span>
          ) : f.dictNotice ? (
            <span className={s.savedTip}>{f.dictNotice}</span>
          ) : (
            <span className={s.savedTip}>已自动保存</span>
          )}
        </div>
      )}
    </>
  );
}

