import { useEffect, useRef, useState, type DragEvent } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { type ConfigForm } from "../../../../hooks/useConfigForm";
import { testCustomDeepl, testNiutrans } from "../../../../lib/config";
import {
  DICT_MODE_OPTIONS,
  DICT_SOURCE_HINTS,
  SOURCE_LABELS,
} from "../../../../lib/sourceLabels";
import type {
  CustomDeeplConfig,
  DictMode,
  MdxDictConfig,
  NiutransConfig,
} from "../../../../types";
import s from "../../index.module.css";

function shortFileName(path: string): string {
  const parts = path.split(/[/\\]/);
  return parts[parts.length - 1] || path;
}

function shortHost(endpoint: string): string {
  const trimmed = endpoint.trim();
  if (!trimmed) return "";
  try {
    const u = new URL(trimmed);
    return u.host + (u.pathname && u.pathname !== "/" ? u.pathname : "");
  } catch {
    return trimmed;
  }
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
            <span draggable className={s.grip} title="拖动排序，也可使用上下箭头" aria-hidden />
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

function NiutransRow({
  config,
  index,
  total,
  open,
  disabled,
  onToggleOpen,
  onMove,
  onSave,
}: {
  config: NiutransConfig;
  index: number;
  total: number;
  open: boolean;
  disabled: boolean;
  onToggleOpen: () => void;
  onMove: (dir: -1 | 1) => void;
  onSave: (next: NiutransConfig, notice?: string) => Promise<boolean>;
}) {
  const [apiKey, setApiKey] = useState(config.api_key);
  const [showKey, setShowKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testMsg, setTestMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    setApiKey(config.api_key);
  }, [config.api_key]);

  const hasKey = Boolean(config.api_key.trim());
  const isActive = config.enabled && hasKey;

  const handleToggle = (checked: boolean) => {
    if (checked) {
      const draftKey = apiKey.trim();
      if (!draftKey) {
        if (!open) onToggleOpen();
        setTestMsg({ ok: false, text: "请先填写 API Key 后保存启用" });
        return;
      }
      void onSave({ api_key: draftKey, enabled: true }, draftKey !== config.api_key ? "小牛翻译配置已保存并启用" : undefined);
      setTestMsg(null);
      return;
    }
    void onSave({ ...config, enabled: false });
  };

  const handleSave = async () => {
    const trimmed = apiKey.trim();
    if (!trimmed) {
      setTestMsg({ ok: false, text: "请填写小牛翻译 API Key" });
      return;
    }
    const ok = await onSave({ api_key: trimmed, enabled: true }, "小牛翻译配置已保存并启用");
    if (ok) {
      setTestMsg(null);
      if (open) onToggleOpen();
    }
  };

  const handleTest = async () => {
    const trimmed = apiKey.trim();
    if (!trimmed) {
      setTestMsg({ ok: false, text: "请先输入 API Key" });
      return;
    }
    setTesting(true);
    setTestMsg(null);
    try {
      const started = performance.now();
      const msg = await testNiutrans(trimmed);
      setTestMsg({ ok: true, text: msg + " · " + Math.round(performance.now() - started) + " ms" });
    } catch (err) {
      setTestMsg({ ok: false, text: String(err) });
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className={`${s.accItem}${isActive ? "" : ` ${s.off}`}`}>
      <div className={s.dictRow}>
        <div className={s.orderBtns}>
            <span draggable className={s.grip} title="拖动排序，也可使用上下箭头" aria-hidden />
          <button
            type="button"
            className={s.orderBtn}
            disabled={disabled || index === 0}
            title="上移优先级"
            aria-label="上移优先级"
            onClick={() => onMove(-1)}
          >
            ↑
          </button>
          <button
            type="button"
            className={s.orderBtn}
            disabled={disabled || index === total - 1}
            title="下移优先级"
            aria-label="下移优先级"
            onClick={() => onMove(1)}
          >
            ↓
          </button>
        </div>
        <button type="button" className={s.sentenceHeadBtn} onClick={onToggleOpen}>
          <div className={s.dictName}>
            {SOURCE_LABELS.niutrans}
            <span className={s.configTag}>{open ? "收起" : "配置"}</span>
          </div>
          <div className={s.dictSub}>
            {hasKey ? "已填写 Key · 适合整句、长文与中译英" : "需填写 API Key · 点击展开配置"}
          </div>
        </button>
        <label className={s.switch} title={isActive ? "已启用" : "未启用"}>
          <input
            type="checkbox"
            checked={isActive}
            disabled={disabled}
            onChange={(e) => handleToggle(e.target.checked)}
          />
        </label>
      </div>

      {open && (
        <div className={s.accBody}>
          <div className={s.configForm}>
            <label className={s.configLabel}>
              <span>API Key</span>
              <div className={s.secretWrap}>
                <input
                  type={showKey ? "text" : "password"}
                  className={s.configInput}
                  value={apiKey}
                  disabled={disabled}
                  spellCheck={false}
                  placeholder="粘贴小牛翻译开放平台 API Key"
                  onChange={(e) => setApiKey(e.target.value)}
                />
                <button
                  type="button"
                  className={s.secretToggle}
                  onClick={() => setShowKey((v) => !v)}
                >
                  {showKey ? "隐藏" : "显示"}
                </button>
              </div>
            </label>
            <div className={s.configHint}>
              可在{" "}
              <button
                type="button"
                className={s.inlineLink}
                onClick={() => openUrl("https://niutrans.com/").catch(() => {})}
              >
                小牛翻译开放平台
              </button>{" "}
              免费申请 Key（每日赠送免费字符额度）。
            </div>
            <div className={s.configActions}>
              <button
                type="button"
                className={s.updateBtn}
                disabled={disabled || testing}
                onClick={handleTest}
              >
                {testing ? "测试中…" : "测试连接"}
              </button>
              <button
                type="button"
                className={s.saveBtn}
                disabled={disabled || testing}
                onClick={handleSave}
              >
                保存并启用
              </button>
            </div>
            {testMsg && (
              <div className={testMsg.ok ? s.testOk : s.testErr}>{testMsg.text}</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function CustomDeeplRow({
  item,
  index,
  total,
  open,
  disabled,
  onToggleOpen,
  onMove,
  onSave,
  onRemove,
}: {
  item: CustomDeeplConfig;
  index: number;
  total: number;
  open: boolean;
  disabled: boolean;
  onToggleOpen: () => void;
  onMove: (dir: -1 | 1) => void;
  onSave: (next: CustomDeeplConfig, notice?: string) => Promise<boolean>;
  onRemove: () => void;
}) {
  const [name, setName] = useState(item.name);
  const [endpoint, setEndpoint] = useState(item.endpoint);
  const [token, setToken] = useState(item.token);
  const [showToken, setShowToken] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testMsg, setTestMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    setName(item.name);
    setEndpoint(item.endpoint);
    setToken(item.token);
  }, [item.name, item.endpoint, item.token]);

  const hasEndpoint = Boolean(item.endpoint.trim());
  const isActive = item.enabled && hasEndpoint;

  const handleToggle = (checked: boolean) => {
    if (checked) {
      const ep = endpoint.trim();
      if (!ep) {
        if (!open) onToggleOpen();
        setTestMsg({ ok: false, text: "请先填写接口地址后保存启用" });
        return;
      }
      if (!/^https?:\/\//i.test(ep)) {
        if (!open) onToggleOpen();
        setTestMsg({ ok: false, text: "接口地址需以 http:// 或 https:// 开头" });
        return;
      }
      const cleanName = name.trim() || item.name || "自建 DeepL";
      void onSave(
        {
          ...item,
          name: cleanName,
          endpoint: ep,
          token: token.trim(),
          enabled: true,
        },
        ep !== item.endpoint || token.trim() !== item.token || cleanName !== item.name
          ? `「${cleanName}」已保存并启用`
          : undefined
      );
      setTestMsg(null);
      return;
    }
    void onSave({ ...item, enabled: false });
  };

  const handleSave = async () => {
    const ep = endpoint.trim();
    if (!ep) {
      setTestMsg({ ok: false, text: "请填写自建 DeepL / DeepLX 接口地址" });
      return;
    }
    if (!/^https?:\/\//i.test(ep)) {
      setTestMsg({ ok: false, text: "接口地址需以 http:// 或 https:// 开头" });
      return;
    }
    const cleanName = name.trim() || "自建 DeepL";
    const ok = await onSave(
      {
        ...item,
        name: cleanName,
        endpoint: ep,
        token: token.trim(),
        enabled: true,
      },
      `「${cleanName}」已保存并启用`
    );
    if (ok) {
      setTestMsg(null);
      if (open) onToggleOpen();
    }
  };

  const handleTest = async () => {
    const ep = endpoint.trim();
    if (!ep) {
      setTestMsg({ ok: false, text: "请先填写接口地址" });
      return;
    }
    setTesting(true);
    setTestMsg(null);
    try {
      const started = performance.now();
      const msg = await testCustomDeepl(ep, token.trim());
      setTestMsg({ ok: true, text: msg + " · " + Math.round(performance.now() - started) + " ms" });
    } catch (err) {
      setTestMsg({ ok: false, text: String(err) });
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className={`${s.accItem}${isActive ? "" : ` ${s.off}`}`}>
      <div className={s.dictRow}>
        <div className={s.orderBtns}>
            <span draggable className={s.grip} title="拖动排序，也可使用上下箭头" aria-hidden />
          <button
            type="button"
            className={s.orderBtn}
            disabled={disabled || index === 0}
            title="上移优先级"
            aria-label="上移优先级"
            onClick={() => onMove(-1)}
          >
            ↑
          </button>
          <button
            type="button"
            className={s.orderBtn}
            disabled={disabled || index === total - 1}
            title="下移优先级"
            aria-label="下移优先级"
            onClick={() => onMove(1)}
          >
            ↓
          </button>
        </div>
        <button type="button" className={s.sentenceHeadBtn} onClick={onToggleOpen}>
          <div className={s.dictName}>
            {item.name}
            <span className={s.configTag}>{open ? "收起" : "配置"}</span>
          </div>
          <div className={s.dictSub} title={item.endpoint || undefined}>
            {hasEndpoint ? shortHost(item.endpoint) : "未填写接口地址 · 点击展开配置"}
          </div>
        </button>
        <label className={s.switch} title={isActive ? "已启用" : "未启用"}>
          <input
            type="checkbox"
            checked={isActive}
            disabled={disabled}
            onChange={(e) => handleToggle(e.target.checked)}
          />
        </label>
        <button
          type="button"
          className={s.removeBtn}
          disabled={disabled}
          title="删除此自定义渠道"
          aria-label="删除此自定义渠道"
          onClick={onRemove}
        >
          ×
        </button>
      </div>

      {open && (
        <div className={s.accBody}>
          <div className={s.configForm}>
            <label className={s.configLabel}>
              <span>渠道名称</span>
              <input
                type="text"
                className={s.configInput}
                value={name}
                disabled={disabled}
                spellCheck={false}
                placeholder="例如：自建 DeepLX / 朋友的 DeepL"
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label className={s.configLabel}>
              <span>接口地址（Endpoint URL）</span>
              <input
                type="text"
                className={s.configInput}
                value={endpoint}
                disabled={disabled}
                spellCheck={false}
                placeholder="https://example.com/translate 或 .../v2/translate"
                onChange={(e) => setEndpoint(e.target.value)}
              />
            </label>
            <label className={s.configLabel}>
              <span>访问 Token（选填）</span>
              <div className={s.secretWrap}>
                <input
                  type={showToken ? "text" : "password"}
                  className={s.configInput}
                  value={token}
                  disabled={disabled}
                  spellCheck={false}
                  placeholder="无鉴权可留空"
                  onChange={(e) => setToken(e.target.value)}
                />
                <button
                  type="button"
                  className={s.secretToggle}
                  onClick={() => setShowToken((v) => !v)}
                >
                  {showToken ? "隐藏" : "显示"}
                </button>
              </div>
            </label>
            <div className={s.configHint}>
              兼容 DeepLX（<code>/translate</code>，默认 Bearer）与官方 / 兼容{" "}
              <code>/v2/translate</code>（默认 DeepL-Auth-Key）；本机与局域网地址自动直连不走代理。
            </div>
            <div className={s.configActions}>
              <button
                type="button"
                className={s.updateBtn}
                disabled={disabled || testing}
                onClick={handleTest}
              >
                {testing ? "测试中…" : "测试连接"}
              </button>
              <button
                type="button"
                className={s.saveBtn}
                disabled={disabled || testing}
                onClick={handleSave}
              >
                保存并启用
              </button>
            </div>
            {testMsg && (
              <div className={testMsg.ok ? s.testOk : s.testErr}>{testMsg.text}</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** 「翻译源」页：本地离线 MDX 词典 + 内置单词词典（在线/离线缓存双模式）+ 句子与长文翻译（支持小牛与自建 DeepL/DeepLX） */
export default function TranslateTab({ f, jump }: { f: ConfigForm; jump?: { tab: number } }) {
  useEffect(() => { if (jump) setTab(jump.tab); }, [jump]);
  const drag = useRef<{ list: HTMLElement; index: number; target?: HTMLElement } | null>(null);
  const stopDrag = () => {
    drag.current?.target?.classList.remove(s.dropTarget);
    drag.current = null;
  };
  // 拖动手柄与上下箭头使用同一条持久化路径。固定兜底源没有手柄。
  const sortable = (move: (index: number, delta: number) => void) => {
    const row = (e: DragEvent<HTMLElement>) => {
      const item = (e.target as HTMLElement).closest<HTMLElement>("." + s.accItem);
      return item?.parentElement === e.currentTarget && item.querySelector("." + s.orderBtns) ? item : null;
    };
    return {
      onDragStart(e: DragEvent<HTMLElement>) {
        const item = row(e);
        if (!item || f.loadFailed || !(e.target as HTMLElement).closest("." + s.grip)) return;
        const index = Array.from(e.currentTarget.children).indexOf(item);
        drag.current = { list: e.currentTarget, index };
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", String(index));
      },
      onDragOver(e: DragEvent<HTMLElement>) {
        const from = drag.current;
        if (!from || from.list !== e.currentTarget) return;
        const item = row(e);
        from.target?.classList.remove(s.dropTarget);
        if (!item) return;
        e.preventDefault();
        from.target = item;
        item.classList.add(s.dropTarget);
      },
      onDrop(e: DragEvent<HTMLElement>) {
        const from = drag.current;
        const item = row(e);
        stopDrag();
        if (!item || !from || from.list !== e.currentTarget) return;
        e.preventDefault();
        const delta = Array.from(e.currentTarget.children).indexOf(item) - from.index;
        if (delta) move(from.index, delta);
      },
      onDragEnd: stopDrag,
    };
  };
  const [tab, setTab] = useState(0);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);

  const toggleExpand = (key: string) => {
    setExpandedKey((cur) => (cur === key ? null : key));
  };

  const handleAddCustomDeepl = () => {
    const newId = f.addCustomDeepl();
    if (newId) setExpandedKey(`custom:${newId}`);
  };

  return (
    <>
      <div className={s.tabs} role="group" aria-label="翻译源分类">
        {["单词词典", "句子翻译", "本地词典"].map((label, i) =>
          <button key={label} aria-pressed={tab === i} onClick={() => setTab(i)}>{label}</button>
        )}
      </div>

      {/* 保持已展开渠道挂载，切换分类不会丢失尚未保存的密钥和地址。 */}
      <section className={s.sourcePanel} hidden={tab !== 2}>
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
      <div className={s.accList} {...sortable((i, delta) => f.moveMdx(f.mdxDicts[i].id, delta))}>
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

      </section>
      <section className={s.sourcePanel} hidden={tab !== 0}>
      <p className={s.sectionHint}>先查本地词典，再按以下顺序查词。未命中时转为句子翻译。</p>
      <div className={s.accList} {...sortable((i, delta) => f.moveDictSource(f.dictSources[i].id, delta))}>
        {f.dictSources.map((ds, idx) => {
          const count = f.cacheStats[ds.id] ?? 0;
          const isOff = ds.mode === "off";
          return (
            <div key={ds.id} className={`${s.accItem}${isOff ? ` ${s.off}` : ""}`}>
              <div className={s.dictRow}>
                <div className={s.orderBtns}>
            <span draggable className={s.grip} title="拖动排序，也可使用上下箭头" aria-hidden />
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
        “仅离线”只限制当前词典。其他词典或句子翻译仍可能联网。
      </div>

      </section>
      <section className={s.sourcePanel} hidden={tab !== 1}>
      <div className={s.groupHeader}>
        <span className={s.groupTitle}>从上到下依次尝试</span>
        <button
          type="button"
          className={s.saveBtn}
          disabled={f.loadFailed}
          onClick={handleAddCustomDeepl}
        >
          + 添加自建 DeepL
        </button>
      </div>
      <div className={s.accList} {...sortable((i, delta) => f.moveSentenceSource(f.sentenceOrder[i], delta))}>
        {f.sentenceOrder.map((key, idx) => {
          if (key === "niutrans") {
            return (
              <NiutransRow
                key="niutrans"
                config={f.niutrans}
                index={idx}
                total={f.sentenceOrder.length}
                open={expandedKey === "niutrans"}
                disabled={f.loadFailed}
                onToggleOpen={() => toggleExpand("niutrans")}
                onMove={(dir) => f.moveSentenceSource("niutrans", dir)}
                onSave={f.updateNiutrans}
              />
            );
          }

          if (key.startsWith("custom:")) {
            const cid = key.slice("custom:".length);
            const item = f.customDeepls.find((c) => c.id === cid);
            if (!item) return null;
            return (
              <CustomDeeplRow
                key={key}
                item={item}
                index={idx}
                total={f.sentenceOrder.length}
                open={expandedKey === key}
                disabled={f.loadFailed}
                onToggleOpen={() => toggleExpand(key)}
                onMove={(dir) => f.moveSentenceSource(key, dir)}
                onSave={f.updateCustomDeepl}
                onRemove={() => {
                  if (expandedKey === key) setExpandedKey(null);
                  f.removeCustomDeepl(cid);
                }}
              />
            );
          }

          if (key === "deepl") {
            const on = f.sources.includes("deepl");
            return (
              <div key="deepl" className={`${s.accItem}${on ? "" : ` ${s.off}`}`}>
                <div className={s.dictRow}>
                  <div className={s.orderBtns}>
            <span draggable className={s.grip} title="拖动排序，也可使用上下箭头" aria-hidden />
                    <button
                      type="button"
                      className={s.orderBtn}
                      disabled={f.loadFailed || idx === 0}
                      title="上移优先级"
                      aria-label="上移优先级"
                      onClick={() => f.moveSentenceSource("deepl", -1)}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      className={s.orderBtn}
                      disabled={f.loadFailed || idx === f.sentenceOrder.length - 1}
                      title="下移优先级"
                      aria-label="下移优先级"
                      onClick={() => f.moveSentenceSource("deepl", 1)}
                    >
                      ↓
                    </button>
                  </div>
                  <div className={s.dictInfo}>
                    <div className={s.dictName}>{SOURCE_LABELS.deepl}</div>
                    <div className={s.dictSub}>官方免费 · 免 Key（有 IP 频控）</div>
                  </div>
                  <label className={s.switch} title={on ? "已启用" : "已停用"}>
                    <input
                      type="checkbox"
                      checked={on}
                      disabled={f.loadFailed}
                      onChange={(e) => f.toggleDeepl(e.target.checked)}
                    />
                  </label>
                </div>
              </div>
            );
          }

          return null;
        })}

        {/* 必应：默认句子源，同时永远是整条链的兜底，不可关 */}
        <div className={`${s.accItem} ${s.permItem}`}>
          <div className={s.dictRow}>
            <div className={s.bingPin} title="固定在链尾兜底">
              兜底
            </div>
            <div className={s.dictInfo}>
              <div className={s.dictName}>{SOURCE_LABELS.bing}</div>
              <div className={s.dictSub}>免 Key · 上方渠道均未启用或失败时自动接管</div>
            </div>
          </div>
        </div>
      </div>

      </section>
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


