//! 翻译模块：配置类型与持久化、命令层、语言检测。各翻译源实现在 sources/，执行链在 pipeline.rs。

pub(crate) mod dict_cache;
pub(crate) mod mdx;
mod pipeline;
mod sources;

pub use pipeline::translate_text;

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use parking_lot::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;


/// 应用配置，持久化在 app_config_dir/config.json
#[derive(Serialize, Deserialize, Clone)]
pub struct AppConfig {
    /// 旧字段：曾用于「百度启用为主源」，现仅作迁移依据（见 migrate_sources）
    #[serde(default = "default_source")]
    pub source: String,
    /// 句子翻译主源（单选，设置页互斥）："deepl" | "bing"；必应永远在链尾兜底
    #[serde(default = "default_sources")]
    pub sources: Vec<String>,
    #[serde(default = "default_hotkey")]
    pub hotkey: String,
    #[serde(default = "default_screenshot_hotkey")]
    pub screenshot_hotkey: String,
    /// 截图 OCR 识别语言："auto" | "zh" | "en"
    #[serde(default = "default_ocr_lang")]
    pub ocr_lang: String,
    #[serde(default = "default_input_hotkey")]
    pub input_hotkey: String,
    /// 划词轻提示开关的快捷键：按下翻转 selection_dot，不用进取设置页
    #[serde(default = "default_icon_hotkey")]
    pub icon_hotkey: String,
    /// 划词弹窗宽度（逻辑像素）：用户拖拽后落盘，重启恢复；高度自适应不存
    #[serde(default = "default_popup_width")]
    pub popup_width: f64,
    /// 截图翻译弹窗宽度（逻辑像素）：独立记忆，不再写死 560px
    #[serde(default = "default_shot_width")]
    pub shot_width: f64,
    /// 输入翻译窗口上次尺寸与最大化状态
    #[serde(default = "default_input_window")]
    pub input_window: WindowLayout,
    /// 设置窗口上次尺寸与最大化状态
    #[serde(default = "default_settings_window")]
    pub settings_window: WindowLayout,
    /// 设置窗口左侧导航栏宽度（逻辑像素，可拖动分隔条调节）
    #[serde(default = "default_settings_nav_width")]
    pub settings_nav_width: f64,
    /// 输入翻译窗口宽屏左右分栏比例（原文栏占比，0.28~0.72）
    #[serde(default = "default_input_split_ratio")]
    pub input_split_ratio: f64,
    /// 设置窗口上次停留的一级菜单：切页即落盘，重开设置窗口时回到上次页
    #[serde(default = "default_settings_section")]
    pub settings_section: String,
    /// 外观主题："system"（跟随系统）| "light" | "dark"
    #[serde(default = "default_theme")]
    pub theme: String,
    /// 外观配色与窗口背景配置（仅常规窗口生效，透明浮层窗忽略）
    #[serde(default)]
    pub appearance: crate::appearance::AppearanceConfig,
    /// 划词轻提示开关：开=静置后弹半透明小点，关=仅快捷键（不出点）。快捷键 icon_hotkey 翻转
    #[serde(default = "default_selection_dot", alias = "selection_icon")]
    pub selection_dot: bool,
    /// 首次引导气泡已展示过（展示时即刻置位落盘，失败不重试）
    #[serde(default)]
    pub dot_guide_shown: bool,
    /// 用户导入的本地离线 .mdx 词典列表（按顺序优先查词，支持自由重命名与排序）
    #[serde(default)]
    pub mdx_dicts: Vec<MdxDictConfig>,
    /// 在线 / 离线缓存词典源顺序与模式（有道 / 剑桥 / 欧路）
    #[serde(default = "default_dict_sources")]
    pub dict_sources: Vec<DictSourceConfig>,
    /// 句子翻译优先级顺序（记录可配置源 ID，如 "custom:<id>" | "niutrans" | "deepl"；必应永远兜底在末位）
    #[serde(default)]
    pub sentence_order: Vec<String>,
    /// 小牛翻译配置（整句 / 长文 / 中译英）
    #[serde(default)]
    pub niutrans: NiutransConfig,
    /// 用户添加的自建 DeepL / DeepLX 端点列表
    #[serde(default)]
    pub custom_deepls: Vec<CustomDeeplConfig>,
    /// 是否自动记录本地查词历史（关闭时跳过历史写入，不影响生词本增删查改）
    #[serde(default = "default_true")]
    pub history_enabled: bool,
}

/// 常规可缩放窗口的持久化尺寸与最大化状态（逻辑像素）
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct WindowLayout {
    pub width: f64,
    pub height: f64,
    pub maximized: bool,
}

impl Default for WindowLayout {
    fn default() -> Self {
        Self {
            width: 640.0,
            height: 440.0,
            maximized: false,
        }
    }
}

/// 窗口与分栏布局增量保存载荷：前端按需仅传变更字段，避免互相覆盖
#[derive(Deserialize, Default, Debug)]
pub struct LayoutPrefsPatch {
    pub popup_width: Option<f64>,
    pub shot_width: Option<f64>,
    pub input_window: Option<WindowLayout>,
    pub settings_window: Option<WindowLayout>,
    pub settings_nav_width: Option<f64>,
    pub input_split_ratio: Option<f64>,
}

/// 小牛翻译配置项
#[derive(Serialize, Deserialize, Clone, Default, Debug, PartialEq, Eq)]
pub struct NiutransConfig {
    #[serde(default)]
    pub api_key: String,
    #[serde(default)]
    pub enabled: bool,
}

/// 用户添加的自建 DeepL / DeepLX 端点配置项
#[derive(Serialize, Deserialize, Clone, Default, Debug, PartialEq, Eq)]
pub struct CustomDeeplConfig {
    pub id: String,
    pub name: String,
    pub endpoint: String,
    #[serde(default)]
    pub token: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

/// 支持在线 + 离线缓存双模式的内置词典源列表
pub(crate) const KNOWN_DICT_SOURCES: &[&str] = &["youdao", "cambridge", "eudic"];

fn default_true() -> bool {
    true
}

fn default_dict_mode() -> String {
    "offline_first".into()
}

/// 用户导入的本地离线 .mdx 词典配置项
#[derive(Serialize, Deserialize, Clone, Default, Debug, PartialEq, Eq)]
pub struct MdxDictConfig {
    pub id: String,
    pub name: String,
    pub path: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

/// 在线 / 离线缓存词典源配置：mode ∈ "offline_first" | "offline_only" | "online_only" | "off"
#[derive(Serialize, Deserialize, Clone, Default, Debug, PartialEq, Eq)]
pub struct DictSourceConfig {
    pub id: String,
    #[serde(default = "default_dict_mode")]
    pub mode: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct PickedMdx {
    pub path: String,
    pub name: String,
    pub count: u64,
}

pub(crate) fn default_dict_sources() -> Vec<DictSourceConfig> {
    KNOWN_DICT_SOURCES
        .iter()
        .map(|&id| DictSourceConfig {
            id: id.into(),
            mode: default_dict_mode(),
        })
        .collect()
}

pub(crate) fn normalize_dict_mode(mode: &str) -> String {
    match mode {
        "offline_first" | "offline_only" | "online_only" | "off" => mode.to_string(),
        _ => default_dict_mode(),
    }
}

/// 词典源列表归一化：去重、剔除未知 id、修复非法 mode、补齐新增的内置词典源
pub(crate) fn migrate_dict_sources(cfg: &mut AppConfig) {
    let mut seen = HashSet::new();
    let mut normalized = Vec::new();
    for ds in &cfg.dict_sources {
        if KNOWN_DICT_SOURCES.contains(&ds.id.as_str()) && seen.insert(ds.id.clone()) {
            normalized.push(DictSourceConfig {
                id: ds.id.clone(),
                mode: normalize_dict_mode(&ds.mode),
            });
        }
    }
    for &id in KNOWN_DICT_SOURCES {
        if seen.insert(id.to_string()) {
            normalized.push(DictSourceConfig {
                id: id.into(),
                mode: default_dict_mode(),
            });
        }
    }
    cfg.dict_sources = normalized;
}

/// 句子源配置归一化：清理自定义 DeepL 字段、保证 sentence_order 与当前渠道集合同步
pub(crate) fn migrate_sentence_config(cfg: &mut AppConfig) {
    let mut seen_ids = HashSet::new();
    let mut cleaned_customs = Vec::new();
    for (idx, mut item) in cfg.custom_deepls.drain(..).enumerate() {
        item.endpoint = item.endpoint.trim().to_string();
        item.token = item.token.trim().to_string();
        item.name = item.name.trim().to_string();
        if item.name.is_empty() {
            item.name = format!("自建 DeepL {}", idx + 1);
        }
        item.id = item.id.trim().to_string();
        if item.id.is_empty() {
            item.id = format!("deeplx-{idx}");
        }
        if seen_ids.insert(item.id.clone()) {
            cleaned_customs.push(item);
        }
    }
    cfg.custom_deepls = cleaned_customs;
    cfg.niutrans.api_key = cfg.niutrans.api_key.trim().to_string();

    let valid_custom_keys: Vec<String> = cfg
        .custom_deepls
        .iter()
        .map(|d| format!("custom:{}", d.id))
        .collect();
    let valid_custom_set: HashSet<&str> = valid_custom_keys.iter().map(String::as_str).collect();

    let mut seen_order = HashSet::new();
    let mut order = Vec::new();
    for id in &cfg.sentence_order {
        let valid = id == "niutrans" || id == "deepl" || valid_custom_set.contains(id.as_str());
        if valid && seen_order.insert(id.clone()) {
            order.push(id.clone());
        }
    }
    // 补齐未在 sentence_order 中登记的新增渠道（自定义 DeepL → 小牛 → DeepL 免费）
    for key in &valid_custom_keys {
        if seen_order.insert(key.clone()) {
            order.push(key.clone());
        }
    }
    for builtin in ["niutrans", "deepl"] {
        if seen_order.insert(builtin.to_string()) {
            order.push(builtin.to_string());
        }
    }
    cfg.sentence_order = order;
}

fn default_source() -> String {
    "youdao".into()
}

fn default_hotkey() -> String {
    "Alt+Z".into()
}

fn default_screenshot_hotkey() -> String {
    "Alt+S".into()
}

fn default_ocr_lang() -> String {
    "auto".into()
}

fn default_input_hotkey() -> String {
    "Alt+X".into()
}

fn default_icon_hotkey() -> String {
    "Alt+W".into()
}

fn default_popup_width() -> f64 {
    400.0
}

fn default_shot_width() -> f64 {
    560.0
}

pub(crate) fn default_input_window() -> WindowLayout {
    WindowLayout {
        width: 640.0,
        height: 440.0,
        maximized: false,
    }
}

pub(crate) fn default_settings_window() -> WindowLayout {
    WindowLayout {
        width: 680.0,
        height: 500.0,
        maximized: false,
    }
}

fn default_settings_nav_width() -> f64 {
    136.0
}

fn default_input_split_ratio() -> f64 {
    0.5
}

fn clamp_finite(v: f64, min: f64, max: f64, fallback: f64) -> f64 {
    if v.is_finite() {
        v.clamp(min, max)
    } else {
        fallback
    }
}

pub(crate) fn sanitize_window_layout(
    raw: &WindowLayout,
    defaults: WindowLayout,
    min_w: f64,
    max_w: f64,
    min_h: f64,
    max_h: f64,
) -> WindowLayout {
    WindowLayout {
        width: clamp_finite(raw.width, min_w, max_w, defaults.width).round(),
        height: clamp_finite(raw.height, min_h, max_h, defaults.height).round(),
        maximized: raw.maximized,
    }
}

/// 清洗配置中的窗口与分栏尺寸，防止旧配置/手改配置中的异常数值导致窗口不可见
pub(crate) fn sanitize_layout_config(cfg: &mut AppConfig) {
    cfg.popup_width = clamp_finite(cfg.popup_width, 280.0, 960.0, default_popup_width()).round();
    cfg.shot_width = clamp_finite(cfg.shot_width, 340.0, 1400.0, default_shot_width()).round();
    cfg.input_window = sanitize_window_layout(
        &cfg.input_window,
        default_input_window(),
        460.0,
        2400.0,
        320.0,
        1800.0,
    );
    cfg.settings_window = sanitize_window_layout(
        &cfg.settings_window,
        default_settings_window(),
        560.0,
        2400.0,
        420.0,
        1800.0,
    );
    cfg.settings_nav_width =
        clamp_finite(cfg.settings_nav_width, 108.0, 260.0, default_settings_nav_width()).round();
    cfg.input_split_ratio =
        (clamp_finite(cfg.input_split_ratio, 0.28, 0.72, default_input_split_ratio()) * 1000.0)
            .round()
            / 1000.0;
}

fn default_settings_section() -> String {
    "translate".into()
}

fn default_theme() -> String {
    "system".into()
}

fn default_selection_dot() -> bool {
    true
}

fn default_sources() -> Vec<String> {
    // 句子默认走必应（免 Key、无 IP 频控）；DeepL 是设置页可勾选的增强：勾上才进链，排在必应前面
    vec!["bing".into()]
}

/// 老配置迁移：句子源多选勾选归一化——只留 deepl/bing，
/// 按固定顺序去重，空则回默认；旧 sentence_source 字段由 serde 忽略
fn migrate_sources(cfg: &mut AppConfig) {
    let has = |id: &str| cfg.sources.iter().any(|s| s == id);
    // 老配置里勾过 deepl 的保留勾选（不抹掉用户选过的源），其余收敛到单选
    cfg.sources = if has("deepl") {
        vec!["deepl".into()]
    } else if has("bing") {
        vec!["bing".into()]
    } else {
        default_sources()
    };
}

impl Default for AppConfig {
    fn default() -> Self {
        AppConfig {
            source: default_source(),
            sources: default_sources(),
            hotkey: default_hotkey(),
            screenshot_hotkey: default_screenshot_hotkey(),
            ocr_lang: default_ocr_lang(),
            input_hotkey: default_input_hotkey(),
            icon_hotkey: default_icon_hotkey(),
            popup_width: default_popup_width(),
            shot_width: default_shot_width(),
            input_window: default_input_window(),
            settings_window: default_settings_window(),
            settings_nav_width: default_settings_nav_width(),
            input_split_ratio: default_input_split_ratio(),
            settings_section: default_settings_section(),
            selection_dot: default_selection_dot(),
            dot_guide_shown: false,
            theme: default_theme(),
            appearance: crate::appearance::AppearanceConfig::default(),
            mdx_dicts: Vec::new(),
            dict_sources: default_dict_sources(),
            sentence_order: vec!["niutrans".into(), "deepl".into()],
            niutrans: NiutransConfig::default(),
            custom_deepls: Vec::new(),
            history_enabled: default_true(),
        }
    }
}

pub(crate) type SharedConfig = Mutex<AppConfig>;

/// 落盘串行锁：写盘顺序与内存修改顺序一致；配置锁内绝不做磁盘 I/O（杀软/系统卡住写盘会冻住所有读配置路径）
static CONFIG_WRITE: Mutex<()> = Mutex::new(());

#[derive(Serialize, Deserialize, Clone, Default, Debug)]
pub struct WordForm {
    pub name: String,
    pub value: String,
}

#[derive(Serialize, Deserialize, Clone, Default, Debug)]
pub struct SynoGroup {
    pub pos: String,
    pub tran: String,
    pub words: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Default, Debug, PartialEq, Eq)]
pub struct ExampleItem {
    pub en: String,
    pub zh: String,
}

/// 翻译结果：词典源填充音标/释义/词形/例句/HTML，句子源只填 senses
#[derive(Serialize, Deserialize, Clone, Default, Debug)]
pub struct WordInfo {
    pub word: String,
    pub source: String,
    /// 可选展示名（如用户重命名的本地词典名，或「剑桥双解 · 离线缓存」）
    #[serde(default)]
    pub source_label: Option<String>,
    pub usphone: Option<String>,
    pub ukphone: Option<String>,
    /// 含词性的释义，如 "n. 错误，差错"
    pub senses: Vec<String>,
    pub word_forms: Vec<WordForm>,
    pub synos: Vec<SynoGroup>,
    pub exam_types: Vec<String>,
    /// 本地 MDX 词典清洗后的安全 HTML 富文本
    #[serde(default)]
    pub html: Option<String>,
    /// 英文原版释义（如剑桥英汉双解）
    #[serde(default)]
    pub en_defs: Vec<String>,
    /// 双语例句
    #[serde(default)]
    pub examples: Vec<ExampleItem>,
    /// 命中的术语表项目名（未命中或未启用术语表时为空）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub glossary_project: Option<String>,
    /// 术语命中标注（见 glossary::annotate_word_info）
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub glossary_hits: Vec<crate::glossary::GlossaryHit>,
    /// 术语命中时保留的翻译源原始译文，供与术语译文比对
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raw_senses: Option<Vec<String>>,
}

fn config_path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("config.json"))
}

/// identifier 曾为 com.wordpeek.app，app_config_dir 随之变化；仅在新配置不存在时搬旧目录的 config.json，绝不覆盖当前配置
fn migrate_identifier_rename(app: &AppHandle) {
    let Some(path) = config_path(app) else { return };
    if path.exists() {
        return;
    }
    let legacy = app
        .path()
        .app_config_dir()
        .ok()
        .and_then(|d| d.parent().map(|p| p.join("com.wordpeek.app").join("config.json")));
    if let (Some(legacy), Some(dir)) = (legacy, path.parent()) {
        if std::fs::create_dir_all(dir).is_ok() && std::fs::copy(&legacy, &path).is_ok() {
            println!("[config] migrated legacy config from com.wordpeek.app");
        }
    }
}

/// 原子落盘：先写 .tmp 再 rename，中途失败不会留下截断的 config.json（fs::write 直写 = 配置丢失）。
/// 卸载重装不做旧目录迁移：搬回远古配置会覆盖用户当前设置（如翻译源复旧为 baidu）
fn write_config(path: &std::path::Path, cfg: &AppConfig) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("创建配置目录失败: {e}"))?;
    }
    let json = serde_json::to_string_pretty(cfg).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, json).map_err(|e| format!("写入配置文件失败: {e}"))?;
    std::fs::rename(&tmp, path).map_err(|e| format!("写入配置文件失败: {e}"))
}

pub fn load_config(app: &AppHandle) -> AppConfig {
    migrate_identifier_rename(app);
    let path = config_path(app);
    let raw = path.as_ref().and_then(|p| std::fs::read_to_string(p).ok());
    let mut cfg: AppConfig = match raw {
        Some(s) => match serde_json::from_str(&s) {
            Ok(c) => c,
            Err(e) => {
                // 损坏的配置绝不静默丢弃：备份后用默认值，用户至少能找回来
                if let Some(p) = path {
                    let bak = p.with_extension("json.bak");
                    let _ = std::fs::rename(&p, &bak);
                    eprintln!("[config] 配置文件解析失败（{e}），已备份到 {} 并改用默认配置", bak.display());
                }
                AppConfig::default()
            }
        },
        None => {
            // 只在文件真的存在时才报：新建安装时文件本就不存在，不必吓人
            if path.as_ref().is_some_and(|p| p.exists()) {
                // 文件存在但读不了（如杀软占用）：打日志提醒，避免后面一次保存把真配置盖成默认值
                eprintln!("[config] 配置文件存在但读取失败，本次使用默认值");
            }
            AppConfig::default()
        }
    };
    migrate_sources(&mut cfg);
    migrate_dict_sources(&mut cfg);
    migrate_sentence_config(&mut cfg);
    crate::appearance::sanitize_loaded(&mut cfg.appearance);
    sanitize_layout_config(&mut cfg);
    cfg
}

#[tauri::command]
pub fn get_config(state: State<SharedConfig>) -> AppConfig {
    state.lock().clone()
}

/// 模块化落盘：以后端当前配置为基底，只改调用方负责的字段后整体写回，杜绝「一处保存覆盖另一处」
fn persist<F: FnOnce(&mut AppConfig)>(
    app: AppHandle,
    state: State<SharedConfig>,
    mutate: F,
) -> Result<(), String> {
    let path = config_path(&app).ok_or("无法定位配置目录")?;
    // 落盘串行锁：写盘顺序与内存修改顺序一致，否则并发保存时旧快照可能覆盖新字段（I/O 只在这把锁内）
    let _write = CONFIG_WRITE.lock();
    let cfg = {
        let mut guard = state.lock();
        let mut cfg = guard.clone();
        mutate(&mut cfg);
        crate::hotkeys::validate_hotkeys(&[&cfg.hotkey, &cfg.screenshot_hotkey, &cfg.input_hotkey, &cfg.icon_hotkey])?;
        // 快捷键格式不对会在注册时静默失败，保存时就拦住
        for h in [&cfg.hotkey, &cfg.screenshot_hotkey, &cfg.input_hotkey, &cfg.icon_hotkey] {
            crate::hotkeys::parse_hotkey(h)?;
        }
        *guard = cfg.clone();
        cfg
    };
    write_config(&path, &cfg)?;
    println!("[config] saved");

    let failed = crate::hotkeys::register_hotkeys(&app, &cfg);
    if !failed.is_empty() {
        return Err(format!(
            "配置已保存，但快捷键注册失败：{}（可能被其他程序占用）",
            failed.join("、")
        ));
    }
    // 广播配置变化：已打开的窗口据此作废按旧配置算出的结果（如对比区的排序要跟上新配置）
    let _ = app.emit("config-changed", ());
    Ok(())
}

/// 句子翻译源勾选（翻译源 tab）：deepl/bing 可自由勾选，至少保留一个
#[tauri::command]
pub fn save_sources(
    app: AppHandle,
    state: State<SharedConfig>,
    sources: Vec<String>,
) -> Result<(), String> {
    let has = |id: &str| sources.iter().any(|s| s == id);
    if !has("deepl") && !has("bing") {
        return Err("句子翻译至少保留一个源：DeepL 或 必应".into());
    }
    persist(app, state, |c| {
        // 归一化：单选，只认 deepl/bing（老调用方可能传两个，deepl 优先）
        c.sources = if has("deepl") {
            vec!["deepl".into()]
        } else {
            vec!["bing".into()]
        };
    })
}

/// 弹出原生文件选择器挑选本地 `.mdx` 词典，并自动解析词典头部标题与词条数
#[tauri::command]
pub async fn pick_mdx_file(app: AppHandle) -> Result<Option<PickedMdx>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_title("选择本地离线 MDX 词典")
        .add_filter("MDict 离线词典 (*.mdx)", &["mdx"])
        .pick_file(move |file_path| {
            let _ = tx.send(file_path);
        });
    let Some(fp) = rx.await.map_err(|_| "文件选择已取消".to_string())? else {
        return Ok(None);
    };
    let path = fp
        .into_path()
        .map_err(|e| format!("无法解析所选文件路径: {e}"))?;
    let path_str = path.to_string_lossy().to_string();
    let (name, count) = tokio::task::spawn_blocking(move || mdx::inspect_mdx(&path))
        .await
        .map_err(|e| format!("解析词典任务异常: {e}"))??;
    Ok(Some(PickedMdx {
        path: path_str,
        name,
        count,
    }))
}

/// 保存本地离线 `.mdx` 词典列表（支持自由重命名、开关、排序与删除），不重注册快捷键
#[tauri::command]
pub fn save_mdx_dicts(
    app: AppHandle,
    state: State<SharedConfig>,
    dicts: Vec<MdxDictConfig>,
) -> Result<(), String> {
    let path = config_path(&app).ok_or("无法定位配置目录")?;
    let mut cleaned = Vec::new();
    let mut seen_paths = HashSet::new();
    for (idx, mut d) in dicts.into_iter().enumerate() {
        let p = d.path.trim().to_string();
        if p.is_empty() {
            continue;
        }
        let dedup_key = if cfg!(windows) {
            p.to_lowercase()
        } else {
            p.clone()
        };
        if !seen_paths.insert(dedup_key) {
            continue;
        }
        d.path = p;
        let name = d.name.trim().to_string();
        d.name = if name.is_empty() {
            Path::new(&d.path)
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("本地词典")
                .to_string()
        } else {
            name
        };
        if d.id.trim().is_empty() {
            d.id = format!("mdx-{idx}");
        }
        cleaned.push(d);
    }
    let active_paths: Vec<String> = cleaned.iter().map(|d| d.path.clone()).collect();
    let _write = CONFIG_WRITE.lock();
    let snapshot = {
        let mut guard = state.lock();
        guard.mdx_dicts = cleaned;
        guard.clone()
    };
    write_config(&path, &snapshot)?;
    mdx::evict_unused(&active_paths);
    let _ = app.emit("config-changed", ());
    Ok(())
}

/// 保存在线 / 离线缓存词典源列表（排序 + 各源模式），不重注册快捷键
#[tauri::command]
pub fn save_dict_sources(
    app: AppHandle,
    state: State<SharedConfig>,
    dict_sources: Vec<DictSourceConfig>,
) -> Result<(), String> {
    let path = config_path(&app).ok_or("无法定位配置目录")?;
    let _write = CONFIG_WRITE.lock();
    let snapshot = {
        let mut guard = state.lock();
        guard.dict_sources = dict_sources;
        migrate_dict_sources(&mut guard);
        guard.clone()
    };
    write_config(&path, &snapshot)?;
    let _ = app.emit("config-changed", ());
    Ok(())
}

/// 查询各内置在线词典当前已缓存的本地词条数量
#[tauri::command]
pub fn get_dict_cache_stats() -> HashMap<String, usize> {
    dict_cache::stats(KNOWN_DICT_SOURCES)
}

/// 清空指定内置词典的本地离线缓存
#[tauri::command]
pub fn clear_dict_cache(source: String) -> Result<(), String> {
    if !KNOWN_DICT_SOURCES.contains(&source.as_str()) {
        return Err(format!("未知词典源: {source}"));
    }
    dict_cache::clear(&source)
}

/// 保存句子翻译配置（DeepL 免费开关、优先级顺序、小牛翻译、自定义 DeepL/DeepLX 列表），不重注册快捷键
#[tauri::command]
pub fn save_sentence_config(
    app: AppHandle,
    state: State<SharedConfig>,
    sources: Vec<String>,
    sentence_order: Vec<String>,
    niutrans: NiutransConfig,
    custom_deepls: Vec<CustomDeeplConfig>,
) -> Result<(), String> {
    for item in &custom_deepls {
        let ep = item.endpoint.trim();
        if !ep.is_empty() {
            sources::custom_deepl::validate_endpoint(ep)?;
        }
    }
    let path = config_path(&app).ok_or("无法定位配置目录")?;
    let has_deepl = sources.iter().any(|s| s == "deepl");
    let _write = CONFIG_WRITE.lock();
    let snapshot = {
        let mut guard = state.lock();
        guard.sources = if has_deepl {
            vec!["deepl".into()]
        } else {
            vec!["bing".into()]
        };
        guard.sentence_order = sentence_order;
        guard.niutrans = niutrans;
        guard.custom_deepls = custom_deepls;
        migrate_sentence_config(&mut guard);
        guard.clone()
    };
    write_config(&path, &snapshot)?;
    let _ = app.emit("config-changed", ());
    Ok(())
}

/// 测试小牛翻译 API Key 连通性（设置页一键测试）
#[tauri::command]
pub async fn test_niutrans(api_key: String) -> Result<String, String> {
    let attempt = tokio::time::timeout(
        std::time::Duration::from_secs(10),
        sources::niutrans::translate_with_key("Hello world", "zh", &api_key),
    )
    .await;
    match attempt {
        Ok(Ok(info)) => Ok(format!(
            "连接成功（示例译文：{}）",
            info.senses.first().map(String::as_str).unwrap_or("")
        )),
        Ok(Err(e)) => Err(e),
        Err(_) => Err("请求超时（10s），请检查网络或代理设置".into()),
    }
}

/// 测试自定义 DeepL / DeepLX 端点连通性（设置页一键测试）
#[tauri::command]
pub async fn test_custom_deepl(endpoint: String, token: String) -> Result<String, String> {
    let attempt = tokio::time::timeout(
        std::time::Duration::from_secs(10),
        sources::custom_deepl::translate_with_endpoint("Hello world", "zh", &endpoint, &token, "测试"),
    )
    .await;
    match attempt {
        Ok(Ok(info)) => Ok(format!(
            "连接成功（示例译文：{}）",
            info.senses.first().map(String::as_str).unwrap_or("")
        )),
        Ok(Err(e)) => Err(e),
        Err(_) => Err("请求超时（10s），请检查端点地址或网络".into()),
    }
}

/// 快捷键 + OCR 语言（快捷键 tab 的「保存」按钮）
#[tauri::command]
pub fn save_settings(
    app: AppHandle,
    state: State<SharedConfig>,
    hotkey: String,
    screenshot_hotkey: String,
    input_hotkey: String,
    icon_hotkey: String,
    ocr_lang: String,
) -> Result<(), String> {
    persist(app, state, |c| {
        c.hotkey = hotkey;
        c.screenshot_hotkey = screenshot_hotkey;
        c.input_hotkey = input_hotkey;
        c.icon_hotkey = icon_hotkey;
        c.ocr_lang = ocr_lang;
    })
}

/// 弹窗宽度（拖拽后落盘）：不走 persist——不重注册快捷键、不发 config-changed（不无谓作废对比区缓存）
#[tauri::command]
pub fn save_popup_width(app: AppHandle, state: State<SharedConfig>, width: f64) -> Result<(), String> {
    save_layout_prefs(
        app,
        state,
        LayoutPrefsPatch {
            popup_width: Some(width),
            ..Default::default()
        },
    )
}

/// 窗口与分栏布局偏好增量落盘：不重注册快捷键、不发 config-changed，仅在数值真有变化时写盘
#[tauri::command]
pub fn save_layout_prefs(
    app: AppHandle,
    state: State<SharedConfig>,
    patch: LayoutPrefsPatch,
) -> Result<(), String> {
    let path = config_path(&app).ok_or("无法定位配置目录")?;
    let _write = CONFIG_WRITE.lock();
    let snapshot = {
        let mut guard = state.lock();
        let mut changed = false;

        if let Some(w) = patch.popup_width {
            let next = clamp_finite(w, 280.0, 960.0, guard.popup_width).round();
            if (guard.popup_width - next).abs() > 0.5 {
                guard.popup_width = next;
                changed = true;
            }
        }
        if let Some(w) = patch.shot_width {
            let next = clamp_finite(w, 340.0, 1400.0, guard.shot_width).round();
            if (guard.shot_width - next).abs() > 0.5 {
                guard.shot_width = next;
                changed = true;
            }
        }
        if let Some(ref win) = patch.input_window {
            let next = sanitize_window_layout(win, guard.input_window.clone(), 460.0, 2400.0, 320.0, 1800.0);
            if next.maximized != guard.input_window.maximized
                || (next.width - guard.input_window.width).abs() > 0.5
                || (next.height - guard.input_window.height).abs() > 0.5
            {
                guard.input_window = next;
                changed = true;
            }
        }
        if let Some(ref win) = patch.settings_window {
            let next =
                sanitize_window_layout(win, guard.settings_window.clone(), 560.0, 2400.0, 420.0, 1800.0);
            if next.maximized != guard.settings_window.maximized
                || (next.width - guard.settings_window.width).abs() > 0.5
                || (next.height - guard.settings_window.height).abs() > 0.5
            {
                guard.settings_window = next;
                changed = true;
            }
        }
        if let Some(nav_w) = patch.settings_nav_width {
            let next = clamp_finite(nav_w, 108.0, 260.0, guard.settings_nav_width).round();
            if (guard.settings_nav_width - next).abs() > 0.5 {
                guard.settings_nav_width = next;
                changed = true;
            }
        }
        if let Some(ratio) = patch.input_split_ratio {
            let next = (clamp_finite(ratio, 0.28, 0.72, guard.input_split_ratio) * 1000.0).round() / 1000.0;
            if (guard.input_split_ratio - next).abs() > 0.002 {
                guard.input_split_ratio = next;
                changed = true;
            }
        }

        if !changed {
            return Ok(());
        }
        guard.clone()
    };
    write_config(&path, &snapshot)
}

/// 设置页当前一级菜单：切页即落盘，重开时回到上次页；不走 persist（不碰快捷键、不发 config-changed）
#[tauri::command]
pub fn save_settings_section(
    app: AppHandle,
    state: State<SharedConfig>,
    section: String,
) -> Result<(), String> {
    let path = config_path(&app).ok_or("无法定位配置目录")?;
    let _write = CONFIG_WRITE.lock();
    let snapshot = {
        let mut guard = state.lock();
        if guard.settings_section == section {
            return Ok(());
        }
        guard.settings_section = section;
        guard.clone()
    };
    write_config(&path, &snapshot)
}

/// 外观主题：不走 persist（不碰快捷键、不发 config-changed），各窗口下次加载/获焦时自己重新落地
#[tauri::command]
pub fn save_theme(app: AppHandle, state: State<SharedConfig>, theme: String) -> Result<(), String> {
    if !matches!(theme.as_str(), "system" | "light" | "dark") {
        return Err(format!("未知主题: {theme}"));
    }
    let path = config_path(&app).ok_or("无法定位配置目录")?;
    let _write = CONFIG_WRITE.lock();
    let snapshot = {
        let mut guard = state.lock();
        if guard.theme == theme {
            return Ok(());
        }
        guard.theme = theme;
        guard.clone()
    };
    write_config(&path, &snapshot)?;
    let _ = app.emit("theme-changed", &snapshot.theme);
    Ok(())
}

/// 持久化外观配色与背景配置（不碰快捷键、不发 config-changed；调用方负责广播 appearance-changed）
pub(crate) fn save_appearance_config(
    app: &AppHandle,
    state: &State<SharedConfig>,
    appearance: crate::appearance::AppearanceConfig,
    theme: Option<String>,
) -> Result<(), String> {
    let path = config_path(app).ok_or("无法定位配置目录")?;
    let _write = CONFIG_WRITE.lock();
    let mut snapshot = state.lock().clone();
    let previous_theme = snapshot.theme.clone();
    if let Some(mode) = theme {
        if !matches!(mode.as_str(), "system" | "light" | "dark") {
            return Err(format!("未知主题: {mode}"));
        }
        snapshot.theme = mode;
    }
    snapshot.appearance = appearance;
    // 预设的模式和外观一起落盘，失败时保持内存和其他窗口不变。
    write_config(&path, &snapshot)?;
    {
        let mut guard = state.lock();
        guard.appearance = snapshot.appearance;
        guard.theme.clone_from(&snapshot.theme);
    }
    if previous_theme != snapshot.theme {
        let _ = app.emit("theme-changed", &snapshot.theme);
    }
    Ok(())
}

/// 开关本地查词历史记录：不重注册快捷键，落盘后广播 config-changed
#[tauri::command]
pub fn save_history_enabled(
    app: AppHandle,
    state: State<SharedConfig>,
    enabled: bool,
) -> Result<(), String> {
    let path = config_path(&app).ok_or("无法定位配置目录")?;
    let _write = CONFIG_WRITE.lock();
    let snapshot = {
        let mut guard = state.lock();
        if guard.history_enabled == enabled {
            return Ok(());
        }
        guard.history_enabled = enabled;
        guard.clone()
    };
    write_config(&path, &snapshot)?;
    let _ = app.emit("config-changed", ());
    Ok(())
}

/// 内部小改动落盘（如 dot_guide_shown 置位）：锁内改字段取快照，锁外写盘。
/// 与 persist 的区别：不重注册快捷键、不发 config-changed（单布尔无需广播）
pub(crate) fn with_config_write(app: &AppHandle, mutate: impl FnOnce(&mut AppConfig)) {
    let Some(path) = config_path(app) else {
        eprintln!("[config] 无法定位配置目录，改动未落盘");
        return;
    };
    let snapshot = {
        let shared = app.state::<SharedConfig>();
        let mut guard = shared.lock();
        mutate(&mut guard);
        guard.clone()
    };
    let _write = CONFIG_WRITE.lock();
    if let Err(e) = write_config(&path, &snapshot) {
        eprintln!("[config] 落盘失败: {e}");
    }
}

/// 划词轻提示开关（全局快捷键 icon_hotkey / 托盘勾选项触发）：翻转 selection_dot 并落盘；
/// 鼠标监听后台探测时每次现读该字段，改完立即生效。切换后 HUD 反馈新状态并刷新托盘勾选
pub(crate) fn toggle_selection_dot(app: &AppHandle) {
    let Some(path) = config_path(app) else {
        eprintln!("[dot] 无法定位配置目录，切换未落盘");
        return;
    };
    // 锁内只翻字段取快照，磁盘 I/O 在锁外（同其余 save_* 命令）
    let (enabled, snapshot) = {
        let shared = app.state::<SharedConfig>();
        let mut guard = shared.lock();
        guard.selection_dot = !guard.selection_dot;
        (guard.selection_dot, guard.clone())
    };
    let _write = CONFIG_WRITE.lock();
    if let Err(e) = write_config(&path, &snapshot) {
        eprintln!("[dot] 切换落盘失败: {e}");
    }
    // 关闭时顺手把可能还显着的小点收掉
    if !enabled {
        if let Some(win) = app.get_webview_window("icon") {
            let _ = win.hide();
        }
    }
    crate::windows::show_hud(
        app,
        if enabled { "划词轻提示已开启" } else { "划词轻提示已关闭" },
    );
    crate::tray::refresh_dot_item(app, enabled);
    let _ = app.emit("selection-dot-changed", enabled);
}

/// 设置页直接开关划词轻提示：即时落盘、同步托盘勾选与小点显隐
#[tauri::command]
pub fn set_selection_dot(
    app: AppHandle,
    state: State<SharedConfig>,
    enabled: bool,
) -> Result<(), String> {
    let path = config_path(&app).ok_or("无法定位配置目录")?;
    let _write = CONFIG_WRITE.lock();
    let snapshot = {
        let mut guard = state.lock();
        if guard.selection_dot == enabled {
            return Ok(());
        }
        guard.selection_dot = enabled;
        guard.clone()
    };
    write_config(&path, &snapshot)?;
    if !enabled {
        crate::selection::dot::hide_selection_dot(&app);
    }
    crate::tray::refresh_dot_item(&app, enabled);
    let _ = app.emit("selection-dot-changed", enabled);
    Ok(())
}

/// 语言方向检测：日文假名/韩文一律判为译向中文；其余按「中文词数 vs 英文词数」加权判定主体语言
/// （中文词 ≈2 汉字、英文词 5~6 字母，比字符数会把「请检查 API timeout 的返回值」误判成英文），
/// 译为对方语言；打平算中文为主
pub(crate) fn detect_to(text: &str) -> &'static str {
    let mut han = 0usize;
    let mut words = 0usize;
    let mut in_word = false;
    for c in text.chars() {
        if matches!(c, '\u{3040}'..='\u{30ff}' | '\u{ac00}'..='\u{d7af}') {
            // 含日文假名或韩文谚文：默认译为中文（避免日文含汉字被误判成中译英）
            return "zh";
        }
        if matches!(c, '\u{3400}'..='\u{4dbf}' | '\u{4e00}'..='\u{9fff}') {
            han += 1;
            in_word = false;
        } else if c.is_alphabetic() {
            // 字母连段计为一个词（其它字母文字也当英文词算）
            if !in_word {
                words += 1;
                in_word = true;
            }
        } else {
            in_word = false;
        }
    }
    // 两个汉字算一个中文词；打平算中文为主（保住旧的「有汉字就 →en」），没汉字一律 →zh
    let zh_words = (han + 1) / 2;
    if han > 0 && zh_words >= words { "en" } else { "zh" }
}

/// 解析目标语言：调用方没传 / 传了 "auto" → 自动检测
fn resolve_to(text: &str, to: Option<&str>) -> &'static str {
    match to {
        Some(t) if !t.is_empty() && t != "auto" => {
            if t == "en" { "en" } else { "zh" }
        }
        _ => detect_to(text),
    }
}

/// 崩溃日志落配置目录：tokio 任务里的 panic 默认只打到看不见的 stderr（追加写，不轮转）
pub(crate) fn log_panic(dir: &Path, msg: &str) {
    use std::io::Write;
    if std::fs::create_dir_all(dir).is_ok() {
        if let Ok(mut f) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(dir.join("panic.log"))
        {
            let ms = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis();
            let _ = writeln!(f, "[unix {ms}ms] {msg}");
        }
    }
}

#[tauri::command]
pub async fn translate(
    progress: tauri::ipc::Channel<String>,
    state: State<'_, SharedConfig>,
    text: String,
    to: Option<String>,
) -> Result<WordInfo, String> {
    let cfg = state.lock().clone();
    let to = resolve_to(&text, to.as_deref());
    let info = translate_text(&cfg, &text, to, |name| {
        let _ = progress.send(name.to_owned());
    }).await?;
    // 术语表标注在翻译管线之后：词典缓存里只存原始结果，切换项目即时生效
    Ok(crate::glossary::annotate_with_active(&text, info))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn config_defaults_fill_screenshot_fields() {
        // 旧配置文件没有这两个新字段，serde 默认值必须兜底
        let cfg: AppConfig = serde_json::from_str("{}").unwrap();
        assert_eq!(cfg.screenshot_hotkey, "Alt+S");
        assert_eq!(cfg.ocr_lang, "auto");
    }

    #[test]
    fn migrate_sources_normalizes_to_single_source() {
        // 新配置无勾选：默认必应
        let mut cfg: AppConfig = serde_json::from_str("{}").unwrap();
        migrate_sources(&mut cfg);
        assert_eq!(cfg.sources, vec!["bing"]);
        // 老配置同时勾了 deepl+bing（还带未知 id）：收敛到 deepl
        let mut cfg: AppConfig =
            serde_json::from_str(r#"{"sources":["bing","glm","deepl"]}"#).unwrap();
        migrate_sources(&mut cfg);
        assert_eq!(cfg.sources, vec!["deepl"]);
        // 只勾必应：保留单选
        let mut cfg: AppConfig = serde_json::from_str(r#"{"sources":["bing"]}"#).unwrap();
        migrate_sources(&mut cfg);
        assert_eq!(cfg.sources, vec!["bing"]);
        // 勾选为空/全不可用：回默认（必应）
        let mut cfg: AppConfig = serde_json::from_str(r#"{"sources":["glm"]}"#).unwrap();
        migrate_sources(&mut cfg);
        assert_eq!(cfg.sources, vec!["bing"]);
    }

    #[test]
    fn legacy_baidu_primary_migrates_to_default_sources() {
        // 旧「启用为主源」= source: "baidu"；百度源已下线 → 句子源回默认必应
        let mut cfg: AppConfig = serde_json::from_str(
            r#"{"source":"baidu","baidu":{"appid":"a","secret":"b"}}"#,
        )
        .unwrap();
        migrate_sources(&mut cfg);
        assert_eq!(cfg.sources, vec!["bing"]);
    }

    #[test]
    fn config_defaults_fill_input_hotkey() {
        let cfg: AppConfig = serde_json::from_str("{}").unwrap();
        assert_eq!(cfg.input_hotkey, "Alt+X");
        assert_eq!(cfg.popup_width, 400.0);
        assert_eq!(cfg.settings_section, "translate");
    }

    #[test]
    fn selection_dot_reads_legacy_selection_icon_field() {
        // 旧配置文件里字段名是 selection_icon，serde alias 必须平滑读取
        let json = r#"{"source":"youdao","sources":["bing"],"hotkey":"Alt+Z","screenshot_hotkey":"Alt+S","ocr_lang":"auto","input_hotkey":"Alt+X","icon_hotkey":"Alt+W","popup_width":400.0,"settings_section":"translate","theme":"system","selection_icon":false}"#;
        let cfg: AppConfig = serde_json::from_str(json).unwrap();
        assert!(!cfg.selection_dot);
        // 新序列化写出的是新字段名
        let out = serde_json::to_string(&cfg).unwrap();
        assert!(out.contains("\"selection_dot\":false"));
        assert!(!out.contains("selection_icon"));
    }

    #[test]
    fn detect_to_by_script() {
        assert_eq!(detect_to("那只敏捷的棕色狐狸"), "en");
        assert_eq!(detect_to("hello world"), "zh");
        assert_eq!(detect_to("mixed 中文 text"), "zh"); // 英文句里只夹一个中文词：主体是英文
        assert_eq!(detect_to(""), "zh");
        // 中英混排：按中文词 vs 英文词加权，不再“一个汉字就算中文”
        assert_eq!(detect_to("The 型号 说明 is wrong"), "zh");
        assert_eq!(detect_to("Click the OK button to 确认"), "zh");
        assert_eq!(detect_to("React 组件"), "en"); // 打平仍按旧的「有汉字就 →en」
        // 中文为主只夹几个术语 → 仍译为英文
        assert_eq!(detect_to("请检查 API timeout 的返回值"), "en");
        // 日文（含汉字+假名）与韩文 → 必须译为中文，不能误判为中译英
        assert_eq!(detect_to("こんにちは世界"), "zh");
        assert_eq!(detect_to("日本語の翻訳テスト"), "zh");
        assert_eq!(detect_to("안녕하세요 반갑습니다"), "zh");
    }

    #[test]
    fn migrate_dict_sources_fills_defaults_and_normalizes_modes() {
        // 旧配置缺 dict_sources / mdx_dicts 时自动补齐三源离线优先
        let mut cfg: AppConfig = serde_json::from_str("{}").unwrap();
        migrate_dict_sources(&mut cfg);
        assert!(cfg.mdx_dicts.is_empty());
        assert_eq!(
            cfg.dict_sources
                .iter()
                .map(|d| (d.id.as_str(), d.mode.as_str()))
                .collect::<Vec<_>>(),
            vec![
                ("youdao", "offline_first"),
                ("cambridge", "offline_first"),
                ("eudic", "offline_first"),
            ]
        );

        // 保留用户顺序与有效模式，剔除未知源，修复非法模式，补齐遗漏源
        cfg.dict_sources = vec![
            DictSourceConfig {
                id: "cambridge".into(),
                mode: "online_only".into(),
            },
            DictSourceConfig {
                id: "unknown".into(),
                mode: "off".into(),
            },
            DictSourceConfig {
                id: "youdao".into(),
                mode: "bogus".into(),
            },
        ];
        migrate_dict_sources(&mut cfg);
        assert_eq!(
            cfg.dict_sources
                .iter()
                .map(|d| (d.id.as_str(), d.mode.as_str()))
                .collect::<Vec<_>>(),
            vec![
                ("cambridge", "online_only"),
                ("youdao", "offline_first"),
                ("eudic", "offline_first"),
            ]
        );
    }

    #[test]
    fn migrate_sentence_config_normalizes_order_and_custom_channels() {
        let mut cfg: AppConfig = serde_json::from_str("{}").unwrap();
        migrate_sentence_config(&mut cfg);
        assert_eq!(cfg.sentence_order, vec!["niutrans", "deepl"]);

        cfg.custom_deepls = vec![CustomDeeplConfig {
            id: "d1".into(),
            name: "  我的 DeepLX  ".into(),
            endpoint: " http://127.0.0.1:1188/translate ".into(),
            token: " tok ".into(),
            enabled: true,
        }];
        cfg.sentence_order = vec!["deepl".into(), "custom:deleted".into(), "niutrans".into()];
        migrate_sentence_config(&mut cfg);
        assert_eq!(cfg.custom_deepls[0].name, "我的 DeepLX");
        assert_eq!(cfg.custom_deepls[0].endpoint, "http://127.0.0.1:1188/translate");
        assert_eq!(cfg.custom_deepls[0].token, "tok");
        assert_eq!(cfg.sentence_order, vec!["deepl", "niutrans", "custom:d1"]);
    }

    #[test]
    fn config_defaults_enable_history_and_respect_false() {
        let cfg: AppConfig = serde_json::from_str("{}").unwrap();
        assert!(cfg.history_enabled);
        let cfg_off: AppConfig = serde_json::from_str(r#"{"history_enabled":false}"#).unwrap();
        assert!(!cfg_off.history_enabled);
    }

    #[test]
    fn layout_config_defaults_and_sanitization() {
        let mut cfg: AppConfig = serde_json::from_str("{}").unwrap();
        assert_eq!(cfg.shot_width, 560.0);
        assert_eq!(cfg.settings_window, default_settings_window());
        assert_eq!(cfg.input_window, default_input_window());
        assert_eq!(cfg.settings_nav_width, 136.0);
        assert_eq!(cfg.input_split_ratio, 0.5);

        cfg.popup_width = 50.0;
        cfg.shot_width = 9999.0;
        cfg.settings_nav_width = f64::NAN;
        cfg.input_split_ratio = 0.05;
        cfg.settings_window = WindowLayout {
            width: 100.0,
            height: 99999.0,
            maximized: true,
        };
        sanitize_layout_config(&mut cfg);
        assert_eq!(cfg.popup_width, 280.0);
        assert_eq!(cfg.shot_width, 1400.0);
        assert_eq!(cfg.settings_nav_width, 136.0);
        assert_eq!(cfg.input_split_ratio, 0.28);
        assert_eq!(
            cfg.settings_window,
            WindowLayout {
                width: 560.0,
                height: 1800.0,
                maximized: true,
            }
        );
    }
}
