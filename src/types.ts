/** 划词事件载荷（Rust → 前端 selection 事件） */
export interface Selection {
  text: string;
  /** 整理前的原始划词文本（仅当 PDF 整理后与 trim 原文不同时由后端下发，供预览/还原） */
  raw_text?: string | null;
  x: number;
  y: number;
  source?: string;
}

/** PDF 文本整理统计摘要（与 Rust PdfCleanupStats 对应） */
export interface PdfCleanupStats {
  joined_lines: number;
  merged_hyphens: number;
  preserved_hyphens: number;
  preserved_formulas: number;
  preserved_paragraphs: number;
  collapsed_spaces: number;
}

/** PDF 文本整理完整结果（与 Rust PdfCleanupResult 对应） */
export interface PdfCleanupResult {
  raw: string;
  cleaned: string;
  changed: boolean;
  stats: PdfCleanupStats;
}

/** 本地离线 .mdx 词典配置项（与后端 MdxDictConfig 对应） */
export interface MdxDictConfig {
  id: string;
  name: string;
  path: string;
  enabled: boolean;
}

/** 内置词典的在线 / 离线缓存模式 */
export type DictMode = "offline_first" | "offline_only" | "online_only" | "off";

/** 在线 / 离线缓存词典源配置项（与后端 DictSourceConfig 对应） */
export interface DictSourceConfig {
  id: string;
  mode: DictMode;
}

/** 挑选 .mdx 文件后返回的词典基础信息 */
export interface PickedMdx {
  path: string;
  name: string;
  count: number;
}

/** 小牛翻译配置项（与后端 NiutransConfig 对应） */
export interface NiutransConfig {
  api_key: string;
  enabled: boolean;
}

/** 用户自定义自建 DeepL / DeepLX 端点（与后端 CustomDeeplConfig 对应） */
export interface CustomDeeplConfig {
  id: string;
  name: string;
  endpoint: string;
  token: string;
  enabled: boolean;
}

/** 外观配色预设标识 */
export type PaletteId =
  | "default"
  | "vscode"
  | "emerald"
  | "amber"
  | "rose"
  | "violet"
  | "custom";

/** 窗口背景风格 */
export type BgStyle = "solid" | "paper" | "mist" | "tint" | "image";

/** 外观配色与窗口背景配置（与后端 AppearanceConfig 对应，仅作用于常规窗口） */
export interface AppearanceConfig {
  palette: PaletteId;
  custom_accent: string | null;
  bg_style: BgStyle;
  bg_image: string | null;
  bg_opacity: number;
}

/** 配置文件结构（与后端 AppConfig 对应，snake_case） */
export interface AppConfig {
  source: string;
  /** 句子翻译源勾选（有序即降级链）：deepl/bing，至少一个 */
  sources: string[];
  /** 用户导入的本地离线 .mdx 词典（按顺序优先查词） */
  mdx_dicts?: MdxDictConfig[];
  /** 内置单词词典源顺序与在线/离线缓存模式（有道 / 剑桥 / 欧路） */
  dict_sources?: DictSourceConfig[];
  /** 句子翻译优先级顺序（custom:<id> / niutrans / deepl，必应永远兜底在末位） */
  sentence_order?: string[];
  /** 小牛翻译配置 */
  niutrans?: NiutransConfig;
  /** 自定义自建 DeepL / DeepLX 端点列表 */
  custom_deepls?: CustomDeeplConfig[];
  hotkey: string;
  screenshot_hotkey: string;
  ocr_lang: string;
  input_hotkey: string;
  /** 切换划词图标的快捷键（老配置缺字段时后端 serde 补默认 Alt+W） */
  icon_hotkey: string;
  /** 设置窗口上次停留的一级菜单，重开时恢复 */
  settings_section?: string;
  theme?: "system" | "light" | "dark";
  /** 外观配色与窗口背景配置 */
  appearance?: AppearanceConfig;
  selection_dot?: boolean;
  popup_width?: number;
  shot_width?: number;
  input_window?: { width: number; height: number; maximized: boolean };
  settings_window?: { width: number; height: number; maximized: boolean };
  settings_nav_width?: number;
  input_split_ratio?: number;
  /** 是否自动记录本地查词历史（默认开启，关闭不影响生词本） */
  history_enabled?: boolean;
}

export interface UpdateStatus {
  available: boolean;
  checked?: boolean;
  current_version: string;
  new_version: string | null;
}

/** 更新包下载进度（update-progress 事件；total 未知时为 null） */
export interface UpdateProgress {
  downloaded: number;
  total: number | null;
}

export interface WordForm {
  name: string;
  value: string;
}

export interface SynoGroup {
  pos: string;
  tran: string;
  words: string[];
}

export interface ExampleItem {
  en: string;
  zh: string;
}

/** 单条专业术语（与后端 GlossaryTerm 对应） */
export interface GlossaryTerm {
  id: string;
  source: string;
  target: string;
  note?: string | null;
  case_sensitive: boolean;
  enabled: boolean;
}

/** 术语表项目（按领域/论文/项目维护） */
export interface GlossaryProject {
  id: string;
  name: string;
  description: string;
  terms: GlossaryTerm[];
  updated_at: number;
}

/** 持久化术语表根结构 */
export interface GlossaryStore {
  active_project_id: string | null;
  projects: GlossaryProject[];
}

/** 翻译结果中的单条术语命中标注 */
export interface GlossaryHit {
  term_id: string;
  source: string;
  matched_text: string;
  target: string;
  note?: string | null;
  case_sensitive?: boolean;
  count?: number;
  matched_in_translation: boolean;
}

/** 批量导入术语返回结果 */
export interface GlossaryImportResult {
  store: GlossaryStore;
  added: number;
  updated: number;
  skipped: number;
}

export interface WordInfo {
  word: string;
  source: string;
  /** 可选展示名（如用户重命名的本地词典名，或「剑桥双解 · 离线缓存」） */
  source_label?: string | null;
  usphone: string | null;
  ukphone: string | null;
  senses: string[];
  word_forms: WordForm[];
  synos: SynoGroup[];
  exam_types: string[];
  /** 本地 MDX 词典清洗后的安全 HTML 富文本 */
  html?: string | null;
  /** 英文原版释义（如剑桥英汉双解） */
  en_defs?: string[];
  /** 双语例句 */
  examples?: ExampleItem[];
  /** 命中的术语表项目名（未命中或未启用时为空） */
  glossary_project?: string | null;
  /** 命中的专业术语列表 */
  glossary_hits?: GlossaryHit[];
  /** 术语命中时始终保留的翻译源原始译文，供比对 */
  raw_senses?: string[] | null;
}

/** 截图翻译结果卡片载荷（screenshot-result 事件） */
export interface ShotResult {
  shotId: number;
  processing?: boolean;
  ok: boolean;
  text: string | null;
  /** OCR 整理前原文（仅当 PDF 整理后与原文不同时下发，供预览/还原） */
  rawText?: string | null;
  info: WordInfo | null;
  error: string | null;
  /** 框选区物理坐标（虚拟屏坐标系） */
  sel: { x: number; y: number; w: number; h: number };
  /** 虚拟屏物理边界，用于卡片位置錨制 */
  virtual: { x: number; y: number; width: number; height: number };
  /** 松手瞬间鼠标位置（物理像素），卡片弹到鼠标旁边 */
  mouse: { x: number; y: number };
  /** 光标所在屏的工作区（排除任务栏，物理像素）；width/height 为 0 时表示未获取到 */
  work: { x: number; y: number; width: number; height: number };
}

/** 系统权限状态（macOS）：Windows 恒为 true */
export interface PermissionStatus {
  accessibility: boolean;
  screen_capture: boolean;
}

/** 按需单源结果（大模型翻译等）：前端自拼行，SourceCompare 渲染 */
export interface SourceResult {
  source: string;
  label: string;
  ok: boolean;
  senses: string[];
  error: string | null;
}

/** 查词与收藏来源类型 */
export type StudyOrigin = "selection" | "screenshot" | "input" | "manual";

/** 单条查词历史记录（与后端 HistoryEntry 对应） */
export interface HistoryEntry {
  id: string;
  word: string;
  translation: string;
  senses: string[];
  usphone: string | null;
  ukphone: string | null;
  source: string;
  source_label: string | null;
  origin: StudyOrigin | string;
  created_at: number;
  updated_at: number;
  lookup_count: number;
}

/** 单条生词本记录（与后端 VocabEntry 对应） */
export interface VocabEntry {
  id: string;
  word: string;
  translation: string;
  senses: string[];
  usphone: string | null;
  ukphone: string | null;
  source: string;
  source_label: string | null;
  origin: StudyOrigin | string;
  created_at: number;
  updated_at: number;
  note: string;
  tags: string[];
}

/** 写入历史或切换生词收藏时的统一入参（严禁携带截图原图或 Base64 图像） */
export interface StudyEntryInput {
  word: string;
  translation: string;
  senses: string[];
  usphone: string | null;
  ukphone: string | null;
  source: string;
  source_label: string | null;
  origin: StudyOrigin;
  note?: string;
  tags?: string[];
}

/** 切换生词本收藏态的返回值 */
export interface ToggleVocabResult {
  saved: boolean;
  entry: VocabEntry | null;
}
