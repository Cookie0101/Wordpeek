import { useEffect, useRef, useState } from "react";
import type { ConfigForm } from "../../../../hooks/useConfigForm";
import {
  BASE_INK_TOKENS, BG_STYLES, MAX_BG_OPACITY, MIN_BG_OPACITY,
  PALETTE_PRESETS, normalizeHexColor, resolveAppearanceTokens,
  type AppearanceConfig, type ResolvedTheme, type ThemeMode,
} from "../../../../lib/appearance";
import { capturePreset, deletePreset, listPresets, savePreset, type AppearancePreset } from "../../../../lib/appearancePresets";
import a from "./index.module.css";
import shared from "../../index.module.css";

const themes = { system: "跟随系统", light: "浅色", dark: "深色" };
const panels = ["主题与配色", "窗口背景", "我的预设"] as const;
function Preview({ cfg, mode }: { cfg: AppearanceConfig; mode: ResolvedTheme }) {
  const t = resolveAppearanceTokens(cfg, mode);
  const ink = BASE_INK_TOKENS[mode];
  return (
    <div className={a.preview} style={{ backgroundColor: t.paper, color: ink.ink }}>
      <div className={a.layer} style={{ backgroundImage: t.bgLayer, opacity: Number(t.bgOpacity) || 0 }} />
      <div className={a.line}>
        <span className={a.mode} style={{ color: ink.ink2 }}>
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden>
            {mode === "light" ? <><circle cx="8" cy="8" r="3"/><path d="M8 1v1M8 14v1M1 8h1M14 8h1M3 3l1 1m8 8 1 1M3 13l1-1m8-8 1-1"/></>
              : <path d="M14 10A6.2 6.2 0 0 1 6 2a6.3 6.3 0 1 0 8 8Z"/>}
          </svg>
          {themes[mode]}预览
        </span>
        <span className={a.tag} style={{ color: t.accent, background: t.accentWash }}>有道词典</span>
      </div>
      <strong>serendipity</strong>
      <span className={a.phonetic} style={{ color: ink.ink2 }}>/ˌserənˈdɪpəti/</span>
      <div className={a.sense}><i style={{ color: t.accent }}>n.</i> 意外发现美好事物的运气</div>
    </div>
  );
}

export default function AppearanceTab({ f, jump }: { f: ConfigForm; jump?: { tab: number } }) {
  const { appearance: cfg, updateAppearance: update } = f;
  const [panel, setPanel] = useState<number>(0);
  const [custom, setCustom] = useState(cfg.palette === "custom");
  const [hex, setHex] = useState(cfg.custom_accent ?? "#2B5CFF");
  const [hexError, setHexError] = useState(false);
  const [hover, setHover] = useState<AppearanceConfig["palette"] | null>(null);
  const [presets, setPresets] = useState<AppearancePreset[]>([]);
  const [name, setName] = useState("");
  const [confirm, setConfirm] = useState<{ action: "delete" | "replace"; name: string } | null>(null);
  const [notice, setNotice] = useState("");
  const [failure, setFailure] = useState("");
  const [working, setWorking] = useState(false);
  const [ready, setReady] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const preview = hover ? { ...cfg, palette: hover } : cfg;
  const busy = f.loadFailed || f.pickingBgImage;
  const swatch = (c: AppearanceConfig) => PALETTE_PRESETS.find(p => p.id === c.palette)?.swatch ?? c.custom_accent ?? "#2B5CFF";

  useEffect(() => {
    let live = true;
    listPresets().then(rows => {
      if (live) { setPresets(rows); setReady(true); }
    }).catch(() => { if (live) setFailure("无法读取本机预设，请检查存储权限。"); });
    return () => { live = false; };
  }, []);

  useEffect(() => {
    setHex(cfg.custom_accent ?? "#2B5CFF");
    setHexError(false);
  }, [cfg.custom_accent, cfg.palette]);

  const switchPanel = (index: number) => {
    setPanel(index);
    setConfirm(null);
    setHover(null);
    setNotice("");
    setCustom(cfg.palette === "custom");
  };

  const store = async (action: "add" | "replace" | "delete", key: string) => {
    if (!key || working || !ready) return;
    if (action === "add" && presets.some(p => p.name === key)) {
      setConfirm({ action: "replace", name: key });
      return;
    }
    setWorking(true);
    setFailure("");
    setNotice("");
    try {
      if (action === "delete") await deletePreset(key);
      else await savePreset(capturePreset(key, f.theme, cfg), action === "replace");
      setPresets(await listPresets());
      setNotice(action === "delete" ? "预设已删除" : "预设已保存");
      setConfirm(null);
      setName("");
    } catch {
      setFailure("预设操作失败，请检查本机可用空间后重试。");
    } finally {
      setWorking(false);
    }
  };

  const applyHex = () => {
    const raw = hex.trim();
    const next = normalizeHexColor(raw.startsWith("#") ? raw : "#" + raw);
    setHexError(!next);
    if (next) {
      setHex(next);
      void update({ palette: "custom", custom_accent: next });
    }
  };

  useEffect(() => { if (jump) { switchPanel(jump.tab); } }, [jump]);

  return (
    <section className={a.page} aria-label="外观">
      <header className={a.line}>
        <h2>外观</h2>
        <span className={a.status} role="status">{f.savingAppearance ? "正在保存…" : f.saved && !f.saveError ? "已自动保存" : ""}</span>
        <button className={a.plain} disabled={busy || f.isDefaultAppearance} onClick={() => {
          setCustom(false); setHexError(false); setNotice(""); void f.resetAppearanceConfig();
        }}>恢复默认</button>
        <button className={a.primary} disabled={busy || working} onClick={() => {
          switchPanel(2);
          requestAnimationFrame(() => { nameRef.current?.focus(); nameRef.current?.select(); });
        }}>＋ 保存预设</button>
      </header>
      <div className={a.previews} aria-label="实时预览">
        <Preview cfg={preview} mode="light" />
        <Preview cfg={preview} mode="dark" />
      </div>
      <div className={shared.tabs} role="group" aria-label="外观选项">
        {panels.map((label, i) => <button key={label} aria-label={label} aria-pressed={panel === i} onClick={() => switchPanel(i)}>
          {label}{i === 2 && !!presets.length && <small>{presets.length}</small>}
        </button>)}
      </div>
      {f.saveError && <div role="alert" className={a.error}>{f.saveError}</div>}
      <div className={a.scroll} key={panel}>
        {panel === 0 && <>
          <div className={a.row}>
            <b>主题模式</b>
            <div className={a.segment} role="group" aria-label="主题模式">
              {(Object.keys(themes) as ThemeMode[]).map(id =>
                <button key={id} disabled={busy} aria-pressed={f.theme === id} onClick={() => f.changeTheme(id)}>{themes[id]}</button>)}
            </div>
          </div>
          <div className={a.row}>
            <b>强调色</b>
            <div className={a.colors} onMouseLeave={() => setHover(null)}>
              {PALETTE_PRESETS.map(p => <button key={p.id} title={p.name + " · " + p.hint} aria-label={p.name}
                aria-pressed={cfg.palette === p.id} disabled={busy} style={{ backgroundColor: p.swatch }}
                onMouseEnter={() => setHover(p.id)} onClick={() => {
                  setCustom(false); setHover(null); setHexError(false); void update({ palette: p.id });
                }}>{cfg.palette === p.id && "✓"}</button>)}
              <button className={a.plus} aria-label="自定义强调色" title="自定义强调色" aria-expanded={custom}
                aria-pressed={cfg.palette === "custom"} disabled={busy} onMouseEnter={() => setHover(null)}
                style={cfg.palette === "custom" ? { backgroundColor: swatch(cfg), color: "white" } : undefined}
                onClick={() => setCustom(!custom)}>＋</button>
            </div>
          </div>
          {!custom && <div className={a.summary}>
            {PALETTE_PRESETS.find(p => p.id === preview.palette)?.name ?? "自定义"} · {swatch(preview)}
            <span>悬停预览，点击应用</span>
          </div>}
          {custom && <div className={a.row}>
            <b>自定义</b>
            <input className={a.picker} type="color" value={cfg.custom_accent ?? "#2B5CFF"} aria-label="选择颜色"
              disabled={busy} onChange={e => { setHexError(false); void update({ palette: "custom", custom_accent: e.target.value }); }} />
            <input className={a.hex} aria-label="十六进制色值" spellCheck={false} maxLength={7} value={hex}
              onChange={e => { setHex(e.target.value); setHexError(false); }}
              onKeyDown={e => { if (e.key === "Enter" && !e.nativeEvent.isComposing) applyHex(); }} />
            <button className={a.secondary} disabled={busy} onClick={applyHex}>应用</button>
          </div>}
          {custom && hexError && <div className={a.error} role="alert">请输入六位色值，如 #2B5CFF</div>}
        </>}
        {panel === 1 && <>
          <div className={a.backgrounds}>
            {BG_STYLES.map(bg => {
              const t = resolveAppearanceTokens({ ...cfg, bg_style: bg.id }, "light");
              return <button key={bg.id} aria-label={bg.name} title={bg.desc} aria-pressed={cfg.bg_style === bg.id} disabled={busy}
                onClick={() => void update({ bg_style: bg.id })}>
                <span style={{ backgroundColor: t.paper, backgroundImage: t.bgLayer }}>
                  {bg.id === "image" && !cfg.bg_image ? "＋" : ""}
                </span>{bg.name}
              </button>;
            })}
          </div>
          {cfg.bg_style === "image" && <>
            <div className={a.line}>
              <button className={a.secondary} disabled={busy} onClick={() => void f.pickBgImage()}>
                {f.pickingBgImage ? "处理中…" : cfg.bg_image ? "更换图片" : "选择图片"}
              </button>
              {cfg.bg_image && <button className={a.plain} disabled={busy} onClick={() => void f.clearBgImage()}>移除图片</button>}
              <span className={a.hint}>PNG、JPG、WebP · 仅保存在本机</span>
            </div>
            {cfg.bg_image && <label className={a.row}>不透明度
              <input type="range" min={MIN_BG_OPACITY * 100} max={MAX_BG_OPACITY * 100} step={1}
                value={Math.round(cfg.bg_opacity * 100)} disabled={busy}
                onChange={e => void update({ bg_opacity: Number(e.target.value) / 100 })} />
              <output>{Math.round(cfg.bg_opacity * 100)}%</output>
            </label>}
          </>}
        </>}
        {panel === 2 && <>
          <form className={a.line} onSubmit={e => { e.preventDefault(); void store("add", name.trim()); }}>
            <input ref={nameRef} aria-label="预设名称" placeholder="为当前外观命名" maxLength={32} value={name}
              onChange={e => { setName(e.target.value); setConfirm(null); setNotice(""); }} />
            <button className={a.primary} disabled={!ready || busy || working || !name.trim()}>保存当前外观</button>
          </form>
          {failure && <div className={a.error} role="alert">{failure}</div>}
          {confirm ? <div className={a.row}>
            <span className={a.ellipsis} title={confirm.name}>{confirm.action === "replace" ? "覆盖" : "删除"}「{confirm.name}」？</span>
            <button className={a.plain} disabled={working} onClick={() => setConfirm(null)}>取消</button>
            <button className={a.danger} disabled={working} onClick={() => void store(confirm.action, confirm.name)}>
              {confirm.action === "replace" ? "确认覆盖" : "确认删除"}
            </button>
          </div> : <div className={a.hint} role="status">{notice || "保存主题、配色和背景，随时在本机切换。"}</div>}
          {presets.map(p => <div className={a.item} key={p.name}>
            <span className={a.dot} style={{ backgroundColor: swatch(p.appearance) }} />
            <strong className={a.ellipsis} title={p.name}>{p.name}</strong>
            <span className={a.hint}>{themes[p.theme]} · {BG_STYLES.find(bg => bg.id === p.appearance.bg_style)?.name}</span>
            <button className={a.secondary} disabled={busy || working} onClick={() => {
              setConfirm(null); setNotice(""); void update(p.appearance, p.theme);
            }}>应用</button>
            <button className={a.plain} disabled={working} onClick={() => {
              setConfirm({ action: "delete", name: p.name });
              nameRef.current?.scrollIntoView({ block: "start" });
            }}>删除</button>
          </div>)}
        </>}
      </div>
    </section>
  );
}
