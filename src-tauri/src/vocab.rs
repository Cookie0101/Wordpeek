//! 本地查词历史与生词本持久化模块：
//! - 持久化文件：`app_config_dir/study_store.json`，`.tmp` + `rename` 原子落盘，损坏自动备份 `.bak` 降级为空库；
//! - `history` 与 `vocab` 彻底独立：清空历史不影响生词本，关闭历史记录后生词本仍可自由增删查改；
//! - 历史按规范化词条去重（移顶、刷新译文与时间、`lookup_count += 1`），上限 500 条自动淘汰最旧项；
//! - 严格安全守卫：所有入口（尤其 `origin == "screenshot"`）绝不允许保存 `data:image/` Base64 原图或超大图像载荷；
//! - UTF-8 TSV（Anki 兼容）导出：`#separator:tab` / `#html:false` / `#tags column:5`，固定 5 列严格单行。

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::OnceLock;
use std::time::{SystemTime, UNIX_EPOCH};

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_dialog::DialogExt;

use crate::translate::AppConfig;

/// 查词历史最大保留条数
pub const MAX_HISTORY_ENTRIES: usize = 500;

/// Anki UTF-8 TSV 识别头（固定 5 列：`word\ttranslation\tphonetic\tnote\ttags`）
pub const ANKI_TSV_HEADER: &str = "#separator:tab\n#html:false\n#tags column:5";

const MAX_RAW_FIELD_BYTES: usize = 65_536;
const MAX_WORD_CHARS: usize = 4_000;
const MAX_TRANSLATION_CHARS: usize = 8_000;
const MAX_SENSE_CHARS: usize = 2_000;
const MAX_SENSES_COUNT: usize = 32;
const MAX_NOTE_CHARS: usize = 2_000;
const MAX_TAGS_COUNT: usize = 20;
const MAX_TAG_CHARS: usize = 48;
const MAX_SOURCE_CHARS: usize = 128;
const MAX_PHONE_CHARS: usize = 128;

/// 合法来源白名单
const VALID_ORIGINS: &[&str] = &["selection", "screenshot", "input", "manual"];

fn default_lookup_count() -> u32 {
    1
}

/// 单条查词历史记录
#[derive(Serialize, Deserialize, Clone, Default, Debug, PartialEq, Eq)]
pub struct HistoryEntry {
    pub id: String,
    pub word: String,
    pub translation: String,
    #[serde(default)]
    pub senses: Vec<String>,
    #[serde(default)]
    pub usphone: Option<String>,
    #[serde(default)]
    pub ukphone: Option<String>,
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub source_label: Option<String>,
    /// 来源：`"selection" | "screenshot" | "input" | "manual"`
    #[serde(default)]
    pub origin: String,
    pub created_at: u64,
    pub updated_at: u64,
    #[serde(default = "default_lookup_count")]
    pub lookup_count: u32,
}

/// 单条生词本收藏记录
#[derive(Serialize, Deserialize, Clone, Default, Debug, PartialEq, Eq)]
pub struct VocabEntry {
    pub id: String,
    pub word: String,
    pub translation: String,
    #[serde(default)]
    pub senses: Vec<String>,
    #[serde(default)]
    pub usphone: Option<String>,
    #[serde(default)]
    pub ukphone: Option<String>,
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub source_label: Option<String>,
    /// 来源：`"selection" | "screenshot" | "input" | "manual"`
    #[serde(default)]
    pub origin: String,
    pub created_at: u64,
    pub updated_at: u64,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub tags: Vec<String>,
}

/// 本地学习数据持久化结构（历史与生词本彻底独立）
#[derive(Serialize, Deserialize, Clone, Default, Debug, PartialEq, Eq)]
pub struct StudyStore {
    #[serde(default)]
    pub history: Vec<HistoryEntry>,
    #[serde(default)]
    pub vocab: Vec<VocabEntry>,
}

/// 写入历史或收藏生词时的统一输入载荷
#[derive(Serialize, Deserialize, Clone, Default, Debug)]
pub struct StudyEntryInput {
    pub word: String,
    #[serde(default)]
    pub translation: String,
    #[serde(default)]
    pub senses: Vec<String>,
    #[serde(default)]
    pub usphone: Option<String>,
    #[serde(default)]
    pub ukphone: Option<String>,
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub source_label: Option<String>,
    #[serde(default)]
    pub origin: String,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub tags: Option<Vec<String>>,
}

/// 收藏切换命令返回结果
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct ToggleVocabResult {
    pub saved: bool,
    pub entry: Option<VocabEntry>,
}

static STORE_DIR: OnceLock<PathBuf> = OnceLock::new();
static STORE_STATE: OnceLock<Mutex<Option<StudyStore>>> = OnceLock::new();
static ID_SEQ: AtomicU64 = AtomicU64::new(1);

/// 应用启动 `setup` 中调用，登记配置目录（`study_store.json` 落在此目录）
pub(crate) fn init_store_dir(dir: PathBuf) {
    let _ = STORE_DIR.set(dir);
}

fn store_state() -> &'static Mutex<Option<StudyStore>> {
    STORE_STATE.get_or_init(|| Mutex::new(None))
}

fn store_path() -> Result<PathBuf, String> {
    STORE_DIR
        .get()
        .map(|d| d.join("study_store.json"))
        .ok_or_else(|| "学习数据目录尚未初始化".to_string())
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn next_id(prefix: &str, now_ms: u64) -> String {
    let seq = ID_SEQ.fetch_add(1, Ordering::Relaxed);
    format!("{prefix}-{now_ms}-{seq}")
}

/// 词条归一化键：折叠空白 + 小写，用于历史去重与生词本判重
pub fn normalize_word_key(word: &str) -> String {
    word.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

fn is_base64_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'=' | b'-' | b'_')
}

fn is_image_base64_token(token: &str) -> bool {
    let clean = token.trim_matches(|c: char| {
        matches!(c, '"' | '\'' | '(' | ')' | '<' | '>' | '[' | ']' | ',' | ';')
    });
    if clean.len() < 48 || !clean.bytes().all(is_base64_char) {
        return false;
    }
    // 常见位图格式 Base64 魔数头（PNG / JPEG / GIF / WebP / BMP）
    if clean.starts_with("iVBORw0KGgo")
        || clean.starts_with("/9j/")
        || clean.starts_with("R0lGODlh")
        || clean.starts_with("R0lGODdh")
        || clean.starts_with("UklGR")
        || (clean.len() >= 128 && clean.starts_with("Qk"))
    {
        return true;
    }
    // 超长连续无空格 Base64 载荷（疑似未带 data:image 前缀的图像或二进制）
    clean.len() >= 2048
}

/// 检测文本是否包含图片 data URI 或疑似原始 Base64 图像载荷
pub fn contains_image_payload(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    if lower.contains("data:image/") || lower.contains("data:application/octet-stream;base64,") {
        return true;
    }
    text.split_whitespace().any(is_image_base64_token)
}

/// 剥离文本中的 `data:image/...`、`data:application/octet-stream;base64,...`、`<img ...>` 与裸图片 Base64 令牌
pub fn strip_image_payloads(text: &str) -> String {
    let mut lines_out = Vec::new();
    for raw_line in text.replace("\r\n", "\n").replace('\r', "\n").split('\n') {
        let mut line = strip_data_image_uris(raw_line);
        line = strip_html_img_tags(&line);
        let kept_tokens: Vec<&str> = line
            .split_whitespace()
            .filter(|tok| !is_image_base64_token(tok))
            .collect();
        let cleaned = kept_tokens.join(" ");
        if !cleaned.is_empty() {
            lines_out.push(cleaned);
        }
    }
    lines_out.join("\n").trim().to_string()
}

fn strip_data_image_uris(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let bytes = input.as_bytes();
    let lower = input.to_ascii_lowercase();
    let mut i = 0;
    while i < input.len() {
        let rest = &lower[i..];
        let matched = rest.starts_with("data:image/")
            || rest.starts_with("data:application/octet-stream;base64,");
        if matched {
            let mut end = i;
            while end < bytes.len() {
                let b = bytes[end];
                if !b.is_ascii()
                    || b.is_ascii_whitespace()
                    || matches!(b, b'"' | b'\'' | b')' | b'>' | b'<')
                {
                    break;
                }
                end += 1;
            }
            i = end;
            continue;
        }
        let ch = input[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn strip_html_img_tags(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let lower = input.to_ascii_lowercase();
    let mut i = 0;
    while i < input.len() {
        if lower[i..].starts_with("<img") {
            let after_tag = i + 4;
            let boundary_ok = after_tag >= input.len()
                || input.as_bytes()[after_tag].is_ascii_whitespace()
                || input.as_bytes()[after_tag] == b'>'
                || input.as_bytes()[after_tag] == b'/';
            if boundary_ok {
                if let Some(rel_end) = input[i..].find('>') {
                    i += rel_end + 1;
                    continue;
                } else {
                    break;
                }
            }
        }
        let ch = input[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn truncate_chars(s: &str, max_chars: usize) -> String {
    if s.chars().count() <= max_chars {
        return s.to_string();
    }
    s.chars().take(max_chars).collect()
}

fn sanitize_origin(origin: &str) -> String {
    let trimmed = origin.trim().to_ascii_lowercase();
    if VALID_ORIGINS.contains(&trimmed.as_str()) {
        trimmed
    } else {
        "manual".to_string()
    }
}

fn sanitize_optional_field(raw: Option<String>, max_chars: usize) -> Result<Option<String>, String> {
    let Some(s) = raw else { return Ok(None) };
    if s.len() > MAX_RAW_FIELD_BYTES {
        return Err("字段内容过大，疑似包含图像载荷".into());
    }
    let cleaned = truncate_chars(strip_image_payloads(&s).trim(), max_chars);
    if cleaned.is_empty() {
        Ok(None)
    } else {
        Ok(Some(cleaned))
    }
}

fn sanitize_tags(tags: Vec<String>) -> Result<Vec<String>, String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for raw in tags {
        if raw.len() > MAX_RAW_FIELD_BYTES {
            return Err("标签内容过大，疑似包含图像载荷".into());
        }
        if contains_image_payload(&raw) {
            return Err("标签不允许包含图片数据".into());
        }
        let cleaned: String = raw
            .trim()
            .chars()
            .filter(|c| !c.is_control())
            .collect::<String>()
            .split_whitespace()
            .collect::<Vec<_>>()
            .join("_");
        let cleaned = truncate_chars(&cleaned, MAX_TAG_CHARS);
        if cleaned.is_empty() {
            continue;
        }
        let key = cleaned.to_lowercase();
        if seen.insert(key) {
            out.push(cleaned);
            if out.len() >= MAX_TAGS_COUNT {
                break;
            }
        }
    }
    Ok(out)
}

struct SanitizedStudyEntry {
    word: String,
    translation: String,
    senses: Vec<String>,
    usphone: Option<String>,
    ukphone: Option<String>,
    source: String,
    source_label: Option<String>,
    origin: String,
    note: String,
    tags: Vec<String>,
}

fn sanitize_input(input: StudyEntryInput) -> Result<SanitizedStudyEntry, String> {
    if input.word.len() > MAX_RAW_FIELD_BYTES || input.translation.len() > MAX_RAW_FIELD_BYTES {
        return Err("词条或译文过大，疑似包含图像载荷，已拒绝保存".into());
    }
    if input.senses.iter().any(|s| s.len() > MAX_RAW_FIELD_BYTES) {
        return Err("释义内容过大，疑似包含图像载荷，已拒绝保存".into());
    }

    let word_had_image = contains_image_payload(&input.word);
    let word = truncate_chars(strip_image_payloads(&input.word).trim(), MAX_WORD_CHARS);
    if word.is_empty() {
        return Err(if word_had_image {
            "不允许保存图片数据作为词条".into()
        } else {
            "词条不能为空".into()
        });
    }

    let senses_had_image = input.senses.iter().any(|s| contains_image_payload(s));
    let mut senses = Vec::new();
    for raw in input.senses {
        let cleaned = truncate_chars(strip_image_payloads(&raw).trim(), MAX_SENSE_CHARS);
        if !cleaned.is_empty() {
            senses.push(cleaned);
            if senses.len() >= MAX_SENSES_COUNT {
                break;
            }
        }
    }

    let trans_had_image = contains_image_payload(&input.translation);
    let mut translation = truncate_chars(
        strip_image_payloads(&input.translation).trim(),
        MAX_TRANSLATION_CHARS,
    );
    if translation.is_empty() && !senses.is_empty() {
        translation = truncate_chars(&senses.join("；"), MAX_TRANSLATION_CHARS);
    }
    if translation.is_empty() && (trans_had_image || senses_had_image) {
        return Err("不允许保存图片数据作为译文".into());
    }

    let usphone = sanitize_optional_field(input.usphone, MAX_PHONE_CHARS)?;
    let ukphone = sanitize_optional_field(input.ukphone, MAX_PHONE_CHARS)?;
    let source = truncate_chars(strip_image_payloads(&input.source).trim(), MAX_SOURCE_CHARS);
    let source_label = sanitize_optional_field(input.source_label, MAX_SOURCE_CHARS)?;
    let origin = sanitize_origin(&input.origin);

    let note = match input.note {
        Some(raw) => {
            if raw.len() > MAX_RAW_FIELD_BYTES {
                return Err("备注内容过大，疑似包含图像载荷".into());
            }
            truncate_chars(strip_image_payloads(&raw).trim(), MAX_NOTE_CHARS)
        }
        None => String::new(),
    };
    let tags = match input.tags {
        Some(t) => sanitize_tags(t)?,
        None => Vec::new(),
    };

    // 最终底线防线：确保清洗后任何字段都不会携带图像载荷落盘
    if contains_image_payload(&word)
        || contains_image_payload(&translation)
        || senses.iter().any(|s| contains_image_payload(s))
        || contains_image_payload(&note)
        || usphone.as_deref().is_some_and(contains_image_payload)
        || ukphone.as_deref().is_some_and(contains_image_payload)
        || contains_image_payload(&source)
        || source_label.as_deref().is_some_and(contains_image_payload)
    {
        return Err("检测到未清理的图片载荷，已拦截落盘".into());
    }

    Ok(SanitizedStudyEntry {
        word,
        translation,
        senses,
        usphone,
        ukphone,
        source,
        source_label,
        origin,
        note,
        tags,
    })
}

fn query_tokens(query: Option<&str>) -> Vec<String> {
    query
        .unwrap_or("")
        .trim()
        .to_lowercase()
        .split_whitespace()
        .map(ToString::to_string)
        .collect()
}

fn matches_fields(tokens: &[String], fields: &[&str]) -> bool {
    if tokens.is_empty() {
        return true;
    }
    let lowered: Vec<String> = fields.iter().map(|f| f.to_lowercase()).collect();
    tokens
        .iter()
        .all(|tok| lowered.iter().any(|f| f.contains(tok)))
}

impl StudyStore {
    /// 按配置开关决定是否记录查词历史：`history_enabled == false` 时静默跳过、不修改历史列表
    pub fn record_history_if_enabled(
        &mut self,
        history_enabled: bool,
        input: StudyEntryInput,
        now_ms: u64,
    ) -> Result<Option<HistoryEntry>, String> {
        if !history_enabled {
            return Ok(None);
        }
        self.record_history_at(input, now_ms).map(Some)
    }

    /// 记录一次查词历史：同词条移到顶部并更新译文、`updated_at`、`lookup_count += 1`；上限 500 条裁剪最旧项
    pub fn record_history_at(
        &mut self,
        input: StudyEntryInput,
        now_ms: u64,
    ) -> Result<HistoryEntry, String> {
        let clean = sanitize_input(input)?;
        let key = normalize_word_key(&clean.word);

        let entry = if let Some(pos) = self
            .history
            .iter()
            .position(|e| normalize_word_key(&e.word) == key)
        {
            let mut existing = self.history.remove(pos);
            existing.word = clean.word;
            existing.translation = clean.translation;
            existing.senses = clean.senses;
            existing.usphone = clean.usphone;
            existing.ukphone = clean.ukphone;
            existing.source = clean.source;
            existing.source_label = clean.source_label;
            existing.origin = clean.origin;
            existing.updated_at = now_ms;
            existing.lookup_count = existing.lookup_count.saturating_add(1);
            existing
        } else {
            HistoryEntry {
                id: next_id("hist", now_ms),
                word: clean.word,
                translation: clean.translation,
                senses: clean.senses,
                usphone: clean.usphone,
                ukphone: clean.ukphone,
                source: clean.source,
                source_label: clean.source_label,
                origin: clean.origin,
                created_at: now_ms,
                updated_at: now_ms,
                lookup_count: 1,
            }
        };

        self.history.insert(0, entry.clone());
        if self.history.len() > MAX_HISTORY_ENTRIES {
            self.history.truncate(MAX_HISTORY_ENTRIES);
        }
        Ok(entry)
    }

    /// 大小写不敏感多字段搜索历史，并按 `limit` 截断
    pub fn list_history(&self, query: Option<&str>, limit: Option<usize>) -> Vec<HistoryEntry> {
        let tokens = query_tokens(query);
        let max_len = limit.unwrap_or(self.history.len());
        self.history
            .iter()
            .filter(|e| {
                let mut fields: Vec<&str> = Vec::with_capacity(6 + e.senses.len());
                fields.push(&e.word);
                fields.push(&e.translation);
                fields.push(&e.source);
                fields.push(&e.origin);
                if let Some(ref lbl) = e.source_label {
                    fields.push(lbl);
                }
                for sense in &e.senses {
                    fields.push(sense);
                }
                matches_fields(&tokens, &fields)
            })
            .take(max_len)
            .cloned()
            .collect()
    }

    pub fn delete_history_item(&mut self, id: &str) -> bool {
        let before = self.history.len();
        self.history.retain(|e| e.id != id);
        self.history.len() != before
    }

    /// 清空全部查词历史（绝不触碰 `vocab` 生词本）
    pub fn clear_history(&mut self) -> bool {
        if self.history.is_empty() {
            return false;
        }
        self.history.clear();
        true
    }

    /// 大小写不敏感多字段搜索生词本（覆盖词条、译文、释义、备注、标签、来源）
    pub fn list_vocab(&self, query: Option<&str>) -> Vec<VocabEntry> {
        let tokens = query_tokens(query);
        self.vocab
            .iter()
            .filter(|e| {
                let mut fields: Vec<&str> = Vec::with_capacity(7 + e.senses.len() + e.tags.len());
                fields.push(&e.word);
                fields.push(&e.translation);
                fields.push(&e.note);
                fields.push(&e.source);
                fields.push(&e.origin);
                if let Some(ref lbl) = e.source_label {
                    fields.push(lbl);
                }
                for sense in &e.senses {
                    fields.push(sense);
                }
                for tag in &e.tags {
                    fields.push(tag);
                }
                matches_fields(&tokens, &fields)
            })
            .cloned()
            .collect()
    }

    pub fn is_vocab_saved(&self, word: &str) -> bool {
        let key = normalize_word_key(word);
        if key.is_empty() {
            return false;
        }
        self.vocab.iter().any(|e| normalize_word_key(&e.word) == key)
    }

    /// 切换生词收藏态：已收藏则取消，未收藏则写入生词本顶部
    pub fn toggle_vocab_at(
        &mut self,
        input: StudyEntryInput,
        now_ms: u64,
    ) -> Result<ToggleVocabResult, String> {
        let clean = sanitize_input(input)?;
        let key = normalize_word_key(&clean.word);

        if let Some(pos) = self
            .vocab
            .iter()
            .position(|e| normalize_word_key(&e.word) == key)
        {
            self.vocab.remove(pos);
            return Ok(ToggleVocabResult {
                saved: false,
                entry: None,
            });
        }

        let entry = VocabEntry {
            id: next_id("vocab", now_ms),
            word: clean.word,
            translation: clean.translation,
            senses: clean.senses,
            usphone: clean.usphone,
            ukphone: clean.ukphone,
            source: clean.source,
            source_label: clean.source_label,
            origin: clean.origin,
            created_at: now_ms,
            updated_at: now_ms,
            note: clean.note,
            tags: clean.tags,
        };
        self.vocab.insert(0, entry.clone());
        Ok(ToggleVocabResult {
            saved: true,
            entry: Some(entry),
        })
    }

    /// 更新指定生词的备注与标签
    pub fn update_vocab_note_at(
        &mut self,
        id: &str,
        note: String,
        tags: Vec<String>,
        now_ms: u64,
    ) -> Result<VocabEntry, String> {
        if note.len() > MAX_RAW_FIELD_BYTES {
            return Err("备注内容过大，疑似包含图像载荷".into());
        }
        if contains_image_payload(&note) {
            return Err("备注不允许包含图片数据".into());
        }
        let clean_note = truncate_chars(strip_image_payloads(&note).trim(), MAX_NOTE_CHARS);
        let clean_tags = sanitize_tags(tags)?;

        let item = self
            .vocab
            .iter_mut()
            .find(|e| e.id == id)
            .ok_or_else(|| "未找到对应的生词记录".to_string())?;
        item.note = clean_note;
        item.tags = clean_tags;
        item.updated_at = now_ms;
        Ok(item.clone())
    }

    pub fn remove_vocab_item(&mut self, id: &str) -> bool {
        let before = self.vocab.len();
        self.vocab.retain(|e| e.id != id);
        self.vocab.len() != before
    }

    /// 按可选 `ids` 挑选待导出的生词（为空/未传时导出全部生词）
    pub fn select_vocab_for_export(&self, ids: Option<&[String]>) -> Vec<VocabEntry> {
        match ids {
            Some(list) if !list.is_empty() => {
                let wanted: HashSet<&str> = list.iter().map(String::as_str).collect();
                self.vocab
                    .iter()
                    .filter(|e| wanted.contains(e.id.as_str()))
                    .cloned()
                    .collect()
            }
            _ => self.vocab.clone(),
        }
    }
}

/// 从指定路径加载学习库；损坏 JSON 自动备份为 `.json.bak` 并降级为空库
pub fn load_store_from_path(path: &Path) -> StudyStore {
    let raw = match std::fs::read_to_string(path) {
        Ok(s) => s,
        Err(e) => {
            if e.kind() != std::io::ErrorKind::NotFound {
                eprintln!("[vocab] 读取 study_store.json 失败（{e}），本次使用空库");
            }
            return StudyStore::default();
        }
    };
    match serde_json::from_str::<StudyStore>(&raw) {
        Ok(mut store) => {
            if store.history.len() > MAX_HISTORY_ENTRIES {
                store.history.truncate(MAX_HISTORY_ENTRIES);
            }
            store
        }
        Err(e) => {
            let bak = path.with_extension("json.bak");
            let _ = std::fs::rename(path, &bak);
            eprintln!(
                "[vocab] study_store.json 解析失败（{e}），已备份到 {} 并降级为空库",
                bak.display()
            );
            StudyStore::default()
        }
    }
}

/// 原子写盘：先写 `.json.tmp` 再 `rename` 覆盖目标文件
pub fn save_store_to_path(path: &Path, store: &StudyStore) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("创建数据目录失败: {e}"))?;
    }
    let json = serde_json::to_string_pretty(store).map_err(|e| format!("序列化失败: {e}"))?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, json).map_err(|e| format!("写入临时文件失败: {e}"))?;
    std::fs::rename(&tmp, path).map_err(|e| format!("原子落盘失败: {e}"))
}

fn with_store<R>(
    persist: bool,
    f: impl FnOnce(&mut StudyStore) -> Result<(R, bool), String>,
) -> Result<R, String> {
    let path = store_path()?;
    let mut guard = store_state().lock();
    let store = guard.get_or_insert_with(|| load_store_from_path(&path));
    let (result, changed) = f(store)?;
    if persist && changed {
        save_store_to_path(&path, store)?;
    }
    Ok(result)
}

fn wrap_ipa(phone: &str) -> String {
    let trimmed = phone.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if (trimmed.starts_with('/') && trimmed.ends_with('/'))
        || (trimmed.starts_with('[') && trimmed.ends_with(']'))
    {
        trimmed.to_string()
    } else {
        format!("/{trimmed}/")
    }
}

/// 格式化美/英音标供 TSV 第 3 列展示
pub fn format_phonetic(usphone: Option<&str>, ukphone: Option<&str>) -> String {
    let us = usphone.map(str::trim).filter(|s| !s.is_empty());
    let uk = ukphone.map(str::trim).filter(|s| !s.is_empty());
    match (us, uk) {
        (Some(u), Some(k)) => format!("US {} · UK {}", wrap_ipa(u), wrap_ipa(k)),
        (Some(u), None) => format!("US {}", wrap_ipa(u)),
        (None, Some(k)) => format!("UK {}", wrap_ipa(k)),
        (None, None) => String::new(),
    }
}

/// 清洗单个 TSV 单元格：
/// - 统一 `\r\n` / `\r` 为 `\n`，多行内容以 `；` 连接，确保每条生词严格单行；
/// - 制表符 `\t` 转为空格，移除其余 ASCII 控制字符；
/// - 含双引号 `"` 时按 RFC 4180 / Anki TSV 规则外包引号并双写内部引号（`""`）。
pub fn sanitize_tsv_cell(raw: &str) -> String {
    let normalized = raw.replace("\r\n", "\n").replace('\r', "\n");
    let mut lines = Vec::new();
    for line in normalized.split('\n') {
        let cleaned: String = line
            .chars()
            .map(|c| {
                if c == '\t' {
                    ' '
                } else if c.is_control() {
                    ' '
                } else {
                    c
                }
            })
            .collect();
        let trimmed = cleaned.trim();
        if !trimmed.is_empty() {
            lines.push(trimmed.to_string());
        }
    }
    let joined = lines.join("；");
    if joined.contains('"') {
        format!("\"{}\"", joined.replace('"', "\"\""))
    } else {
        joined
    }
}

fn format_anki_tags(tags: &[String]) -> String {
    let cleaned: Vec<String> = tags
        .iter()
        .filter_map(|t| {
            let norm: String = t
                .replace("\r\n", " ")
                .replace(['\r', '\n', '\t'], " ")
                .chars()
                .filter(|c| !c.is_control())
                .collect::<String>()
                .split_whitespace()
                .collect::<Vec<_>>()
                .join("_");
            if norm.is_empty() {
                None
            } else {
                Some(norm)
            }
        })
        .collect();
    sanitize_tsv_cell(&cleaned.join(" "))
}

/// 生成合法 UTF-8 Anki 兼容 TSV：
/// 带 3 行 Anki 识别头（`#separator:tab` / `#html:false` / `#tags column:5`），
/// 固定 5 列：`word\ttranslation\tphonetic\tnote\ttags`，每条生词严格单行。
pub fn format_vocab_tsv(entries: &[VocabEntry]) -> String {
    let mut lines = Vec::with_capacity(entries.len() + 1);
    lines.push(ANKI_TSV_HEADER.to_string());
    for entry in entries {
        let mut word = sanitize_tsv_cell(&entry.word);
        // 首列以 `#` 开头时在 Anki 中会被当作注释行，外包引号确保作为词条正常导入
        if word.starts_with('#') {
            word = format!("\"{}\"", word.replace('"', "\"\""));
        }
        let raw_translation = if entry.translation.trim().is_empty() {
            entry.senses.join("\n")
        } else {
            entry.translation.clone()
        };
        let translation = sanitize_tsv_cell(&raw_translation);
        let phonetic =
            sanitize_tsv_cell(&format_phonetic(entry.usphone.as_deref(), entry.ukphone.as_deref()));
        let note = sanitize_tsv_cell(&entry.note);
        let tags = format_anki_tags(&entry.tags);
        lines.push(format!("{word}\t{translation}\t{phonetic}\t{note}\t{tags}"));
    }
    let mut out = lines.join("\n");
    out.push('\n');
    out
}

/// 记录查词历史：读取 `AppConfig.history_enabled`，关闭时静默不写入
#[tauri::command]
pub fn record_history(
    app: AppHandle,
    config: State<'_, Mutex<AppConfig>>,
    entry: StudyEntryInput,
) -> Result<Option<HistoryEntry>, String> {
    let enabled = config.lock().history_enabled;
    if !enabled {
        return Ok(None);
    }
    let now = now_epoch_ms();
    let item = with_store(true, |store| {
        let recorded = store.record_history_if_enabled(enabled, entry, now)?;
        let changed = recorded.is_some();
        Ok((recorded, changed))
    })?;
    if item.is_some() {
        let _ = app.emit("study-store-changed", ());
    }
    Ok(item)
}

#[tauri::command]
pub fn list_history(
    query: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<HistoryEntry>, String> {
    with_store(false, |store| {
        Ok((store.list_history(query.as_deref(), limit), false))
    })
}

// 只在内存中短暂保留最后一次删除。先持有撤销锁，再访问学习库。
static LAST_DELETE: Mutex<Option<(String, StudyStore)>> = Mutex::new(None);

impl StudyStore {
    fn take_entries(&mut self, kind: &str, ids: HashSet<String>) -> Result<Self, String> {
        let mut removed = Self::default();
        match kind {
            "history" => removed.history = self.history.extract_if(.., |e| ids.contains(&e.id)).collect(),
            "vocab" => removed.vocab = self.vocab.extract_if(.., |e| ids.contains(&e.id)).collect(),
            _ => return Err("未知的学习列表".into()),
        }
        Ok(removed)
    }

    fn restore_entries(&mut self, removed: &Self) {
        if !removed.history.is_empty() {
            let mut words: HashSet<_> = self.history.iter().map(|e| normalize_word_key(&e.word)).collect();
            self.history.extend(removed.history.iter().filter(|e| words.insert(normalize_word_key(&e.word))).cloned());
            self.history.sort_by_key(|e| std::cmp::Reverse(e.updated_at));
            self.history.truncate(MAX_HISTORY_ENTRIES);
        }
        if !removed.vocab.is_empty() {
            let mut words: HashSet<_> = self.vocab.iter().map(|e| normalize_word_key(&e.word)).collect();
            self.vocab.extend(removed.vocab.iter().filter(|e| words.insert(normalize_word_key(&e.word))).cloned());
            self.vocab.sort_by_key(|e| std::cmp::Reverse(e.created_at));
        }
    }
}

fn commit_study_edit<T>(edit: impl FnOnce(&mut StudyStore) -> Result<T, String>) -> Result<T, String> {
    let path = store_path()?;
    let mut guard = store_state().lock();
    let current = guard.get_or_insert_with(|| load_store_from_path(&path));
    let mut next = current.clone();
    let result = edit(&mut next)?;
    save_store_to_path(&path, &next)?;
    *current = next;
    Ok(result)
}

#[tauri::command]
pub fn delete_study_entries(app: AppHandle, kind: String, ids: Vec<String>) -> Result<String, String> {
    let mut undo = LAST_DELETE.lock();
    let removed = commit_study_edit(|store| {
        let removed = store.take_entries(&kind, ids.into_iter().collect())?;
        if removed.history.is_empty() && removed.vocab.is_empty() {
            return Err("记录已变更，请重新选择".into());
        }
        Ok(removed)
    })?;
    let token = next_id("undo", now_epoch_ms());
    *undo = Some((token.clone(), removed));
    drop(undo);
    let expected = token.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(30)).await;
        let mut undo = LAST_DELETE.lock();
        if undo.as_ref().is_some_and(|(key, _)| key == &expected) {
            *undo = None;
        }
    });
    let _ = app.emit("study-store-changed", ());
    Ok(token)
}

#[tauri::command]
pub fn undo_study_delete(app: AppHandle, token: String) -> Result<(), String> {
    let mut undo = LAST_DELETE.lock();
    let (_, removed) = undo.as_ref().filter(|(key, _)| key == &token).ok_or("撤销已过期")?;
    commit_study_edit(|store| {
        store.restore_entries(removed);
        Ok(())
    })?;
    *undo = None;
    drop(undo);
    let _ = app.emit("study-store-changed", ());
    Ok(())
}

#[tauri::command]
pub fn delete_history_item(app: AppHandle, id: String) -> Result<bool, String> {
    let removed = with_store(true, |store| {
        let ok = store.delete_history_item(&id);
        Ok((ok, ok))
    })?;
    if removed {
        let _ = app.emit("study-store-changed", ());
    }
    Ok(removed)
}

#[tauri::command]
pub fn clear_history(app: AppHandle) -> Result<(), String> {
    let changed = with_store(true, |store| {
        let ok = store.clear_history();
        Ok((ok, ok))
    })?;
    if changed {
        let _ = app.emit("study-store-changed", ());
    }
    Ok(())
}

#[tauri::command]
pub fn list_vocab(query: Option<String>) -> Result<Vec<VocabEntry>, String> {
    with_store(false, |store| Ok((store.list_vocab(query.as_deref()), false)))
}

#[tauri::command]
pub fn is_vocab_saved(word: String) -> Result<bool, String> {
    with_store(false, |store| Ok((store.is_vocab_saved(&word), false)))
}

#[tauri::command]
pub fn toggle_vocab(
    app: AppHandle,
    entry: StudyEntryInput,
) -> Result<ToggleVocabResult, String> {
    let now = now_epoch_ms();
    let res = with_store(true, |store| {
        let toggled = store.toggle_vocab_at(entry, now)?;
        Ok((toggled, true))
    })?;
    let _ = app.emit("study-store-changed", ());
    Ok(res)
}

#[tauri::command]
pub fn update_vocab_note(
    app: AppHandle,
    id: String,
    note: String,
    tags: Vec<String>,
) -> Result<VocabEntry, String> {
    let now = now_epoch_ms();
    let updated = with_store(true, |store| {
        let item = store.update_vocab_note_at(&id, note, tags, now)?;
        Ok((item, true))
    })?;
    let _ = app.emit("study-store-changed", ());
    Ok(updated)
}

#[tauri::command]
pub fn remove_vocab_item(app: AppHandle, id: String) -> Result<bool, String> {
    let removed = with_store(true, |store| {
        let ok = store.remove_vocab_item(&id);
        Ok((ok, ok))
    })?;
    if removed {
        let _ = app.emit("study-store-changed", ());
    }
    Ok(removed)
}

#[tauri::command]
pub fn build_vocab_tsv(ids: Option<Vec<String>>) -> Result<String, String> {
    with_store(false, |store| {
        let selected = store.select_vocab_for_export(ids.as_deref());
        Ok((format_vocab_tsv(&selected), false))
    })
}

/// 弹出系统保存对话框写出 UTF-8 `.tsv` 文件（Anki 可直接导入）；取消返回 `Ok(None)`
#[tauri::command]
pub async fn export_vocab_tsv_file(
    app: AppHandle,
    ids: Option<Vec<String>>,
) -> Result<Option<String>, String> {
    let tsv = build_vocab_tsv(ids)?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_title("导出 Anki 生词本 (TSV)")
        .set_file_name("wordpeek-vocab.tsv")
        .add_filter("Anki TSV 文件 (*.tsv)", &["tsv"])
        .save_file(move |file_path| {
            let _ = tx.send(file_path);
        });
    let Some(fp) = rx.await.map_err(|_| "文件保存已取消".to_string())? else {
        return Ok(None);
    };
    let path = fp
        .into_path()
        .map_err(|e| format!("无法解析保存路径: {e}"))?;
    let path_str = path.to_string_lossy().to_string();
    tokio::task::spawn_blocking(move || {
        std::fs::write(&path, tsv.as_bytes()).map_err(|e| format!("写入 TSV 文件失败: {e}"))
    })
    .await
    .map_err(|e| format!("导出任务异常: {e}"))??;
    Ok(Some(path_str))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_store_path(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "wordpeek-vocab-test-{tag}-{}-{}",
            std::process::id(),
            now_epoch_ms()
        ));
        let _ = std::fs::create_dir_all(&dir);
        dir.join("study_store.json")
    }

    fn sample_input(word: &str, translation: &str, origin: &str) -> StudyEntryInput {
        StudyEntryInput {
            word: word.into(),
            translation: translation.into(),
            senses: vec![translation.into()],
            usphone: Some("ˈæpl".into()),
            ukphone: Some("ˈæp.əl".into()),
            source: "youdao".into(),
            source_label: Some("有道词典".into()),
            origin: origin.into(),
            note: None,
            tags: None,
        }
    }

    #[test]
    fn roundtrip_persistence_in_temp_dir() {
        let path = temp_store_path("roundtrip");
        let mut store = StudyStore::default();
        store
            .record_history_at(sample_input("serendipity", "意外发现珍奇事物的运气", "selection"), 1000)
            .unwrap();
        let toggled = store
            .toggle_vocab_at(sample_input("ephemeral", "短暂的", "input"), 2000)
            .unwrap();
        assert!(toggled.saved);
        let id = toggled.entry.unwrap().id;
        store
            .update_vocab_note_at(&id, "常用于形容昙花一现的事物".into(), vec!["GRE".into(), "文学".into()], 2500)
            .unwrap();

        save_store_to_path(&path, &store).unwrap();
        assert!(!path.with_extension("json.tmp").exists());

        let reloaded = load_store_from_path(&path);
        assert_eq!(reloaded, store);
        assert_eq!(reloaded.history.len(), 1);
        assert_eq!(reloaded.vocab.len(), 1);
        assert_eq!(reloaded.vocab[0].note, "常用于形容昙花一现的事物");
        assert_eq!(reloaded.vocab[0].tags, vec!["GRE", "文学"]);

        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn corrupted_store_backs_up_to_bak_and_falls_back_to_empty() {
        let path = temp_store_path("corrupt");
        std::fs::write(&path, "{broken json!!!").unwrap();

        let loaded = load_store_from_path(&path);
        assert!(loaded.history.is_empty());
        assert!(loaded.vocab.is_empty());
        assert!(!path.exists());
        let bak = path.with_extension("json.bak");
        assert!(bak.exists());
        assert_eq!(std::fs::read_to_string(&bak).unwrap(), "{broken json!!!");

        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn history_disabled_skips_recording_but_vocab_still_works() {
        let cfg = AppConfig {
            history_enabled: false,
            ..AppConfig::default()
        };
        let mut store = StudyStore::default();
        let skipped = store
            .record_history_if_enabled(
                cfg.history_enabled,
                sample_input("hello", "你好", "selection"),
                1000,
            )
            .unwrap();
        assert!(skipped.is_none());
        assert!(store.history.is_empty());

        // 关闭历史时，生词本仍可自由增删改查
        let added = store
            .toggle_vocab_at(sample_input("hello", "你好", "selection"), 1001)
            .unwrap();
        assert!(added.saved);
        assert!(store.is_vocab_saved("HELLO"));
        let id = added.entry.unwrap().id;
        store
            .update_vocab_note_at(&id, "常用问候".into(), vec!["基础".into()], 1002)
            .unwrap();
        assert_eq!(store.list_vocab(Some("基础")).len(), 1);
        assert!(store.remove_vocab_item(&id));
        assert!(!store.is_vocab_saved("hello"));
    }

    #[test]
    fn batch_undo_preserves_newer_entries_and_other_list() {
        let mut store = StudyStore::default();
        let a = store.record_history_at(sample_input("Apple", "苹果", "selection"), 100).unwrap();
        let b = store.record_history_at(sample_input("Banana", "香蕉", "input"), 200).unwrap();
        let v = store.toggle_vocab_at(sample_input("Apple", "苹果", "selection"), 300).unwrap().entry.unwrap();
        let removed = store.take_entries("history", HashSet::from([a.id, b.id])).unwrap();
        assert!(store.history.is_empty());
        assert_eq!(store.vocab.len(), 1);
        let new = store.record_history_at(sample_input("apple", "新译文", "input"), 400).unwrap();
        store.restore_entries(&removed);
        assert_eq!(store.history.len(), 2);
        assert_eq!(store.history[0], new);
        let removed = store.take_entries("vocab", HashSet::from([v.id.clone()])).unwrap();
        assert!(store.vocab.is_empty());
        store.restore_entries(&removed);
        assert_eq!(store.vocab, vec![v]);
    }

    #[test]
    fn history_dedups_moves_to_top_increments_count_and_caps_at_500() {
        let mut store = StudyStore::default();
        let first = store
            .record_history_at(sample_input("Apple", "苹果", "selection"), 100)
            .unwrap();
        store
            .record_history_at(sample_input("Banana", "香蕉", "input"), 200)
            .unwrap();

        // 大小写和多余空格不同但归一化一致：移回顶部、更新译文、lookup_count += 1、保留 id/created_at
        let updated = store
            .record_history_at(sample_input("  apple  ", "n. 苹果；苹果公司", "screenshot"), 300)
            .unwrap();
        assert_eq!(store.history.len(), 2);
        assert_eq!(store.history[0].id, first.id);
        assert_eq!(store.history[0].created_at, 100);
        assert_eq!(store.history[0].updated_at, 300);
        assert_eq!(store.history[0].lookup_count, 2);
        assert_eq!(store.history[0].translation, "n. 苹果；苹果公司");
        assert_eq!(store.history[0].origin, "screenshot");
        assert_eq!(updated.lookup_count, 2);

        // 写入超过 500 条时自动裁剪最旧项
        for i in 0..510u64 {
            store
                .record_history_at(
                    sample_input(&format!("word-{i}"), &format!("译文-{i}"), "selection"),
                    1000 + i,
                )
                .unwrap();
        }
        assert_eq!(store.history.len(), MAX_HISTORY_ENTRIES);
        assert_eq!(store.history[0].word, "word-509");
        assert_eq!(store.history[MAX_HISTORY_ENTRIES - 1].word, "word-10");
        assert!(!store.history.iter().any(|e| e.word == "word-0"));
    }

    #[test]
    fn case_insensitive_multi_field_search_across_history_and_vocab() {
        let mut store = StudyStore::default();
        store
            .record_history_at(
                StudyEntryInput {
                    word: "Transformer".into(),
                    translation: "变换器；自注意力架构".into(),
                    senses: vec!["n. 变压器".into(), "n. 自注意力神经网络".into()],
                    source: "cambridge".into(),
                    source_label: Some("剑桥双解".into()),
                    origin: "screenshot".into(),
                    ..Default::default()
                },
                1000,
            )
            .unwrap();
        store
            .record_history_at(sample_input("ubiquitous", "无处不在的", "selection"), 1001)
            .unwrap();

        assert_eq!(store.list_history(Some("TRANSFORMER"), None).len(), 1);
        assert_eq!(store.list_history(Some("剑桥"), None).len(), 1);
        assert_eq!(store.list_history(Some("变压器"), None).len(), 1);
        assert_eq!(store.list_history(Some("screenshot"), None).len(), 1);
        assert_eq!(store.list_history(Some(""), Some(1)).len(), 1);

        let v = store
            .toggle_vocab_at(sample_input("Latency", "延迟", "input"), 2000)
            .unwrap()
            .entry
            .unwrap();
        store
            .update_vocab_note_at(&v.id, "分布式系统关键指标".into(), vec!["Systems".into(), "论文".into()], 2001)
            .unwrap();
        assert_eq!(store.list_vocab(Some("latency")).len(), 1);
        assert_eq!(store.list_vocab(Some("分布式")).len(), 1);
        assert_eq!(store.list_vocab(Some("systems")).len(), 1);
        assert_eq!(store.list_vocab(Some("论文 延迟")).len(), 1);
        assert_eq!(store.list_vocab(Some("不存在")).len(), 0);
    }

    #[test]
    fn clear_history_never_affects_vocab() {
        let mut store = StudyStore::default();
        store
            .record_history_at(sample_input("alpha", "阿尔法", "selection"), 100)
            .unwrap();
        store
            .record_history_at(sample_input("beta", "贝塔", "input"), 101)
            .unwrap();
        store
            .toggle_vocab_at(sample_input("alpha", "阿尔法", "selection"), 102)
            .unwrap();
        store
            .toggle_vocab_at(sample_input("gamma", "伽马", "screenshot"), 103)
            .unwrap();

        assert!(store.clear_history());
        assert!(store.history.is_empty());
        assert_eq!(store.vocab.len(), 2);
        assert!(store.is_vocab_saved("alpha"));
        assert!(store.is_vocab_saved("gamma"));
    }

    #[test]
    fn screenshot_and_all_origins_reject_or_strip_image_payloads() {
        let mut store = StudyStore::default();
        let fake_png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

        // 纯图片作为词条：直接拒收
        let err = store
            .record_history_at(sample_input(fake_png, "图片译文", "screenshot"), 100)
            .unwrap_err();
        assert!(err.contains("图片"));
        assert!(store.history.is_empty());

        // 纯图片作为译文：直接拒收
        let err2 = store
            .toggle_vocab_at(
                StudyEntryInput {
                    word: "caption".into(),
                    translation: fake_png.into(),
                    senses: vec![fake_png.into()],
                    origin: "screenshot".into(),
                    ..Default::default()
                },
                101,
            )
            .unwrap_err();
        assert!(err2.contains("图片"));
        assert!(store.vocab.is_empty());

        // 文本夹带 data:image/ 或 <img> 标签：安全剥离，仅落盘纯文本
        let recorded = store
            .record_history_at(
                StudyEntryInput {
                    word: format!("OCR text {fake_png}"),
                    translation: format!("识别译文 <img src=\"{fake_png}\"> 结束"),
                    senses: vec![
                        "n. 正常释义".into(),
                        fake_png.into(),
                        format!("v. 夹带 {fake_png}"),
                    ],
                    origin: "screenshot".into(),
                    ..Default::default()
                },
                102,
            )
            .unwrap();
        assert_eq!(recorded.word, "OCR text");
        assert_eq!(recorded.translation, "识别译文 结束");
        assert_eq!(recorded.senses, vec!["n. 正常释义", "v. 夹带"]);
        let serialized = serde_json::to_string(&store).unwrap();
        assert!(!serialized.to_ascii_lowercase().contains("data:image/"));
        assert!(!serialized.contains("iVBORw0KGgo"));

        // 超大图像/Base64 载荷：直接拒收
        let huge = "A".repeat(70_000);
        assert!(store
            .record_history_at(sample_input(&huge, "too big", "screenshot"), 103)
            .is_err());

        // 备注含图片：直接拒收
        let saved = store
            .toggle_vocab_at(sample_input("safe", "安全的", "screenshot"), 104)
            .unwrap()
            .entry
            .unwrap();
        assert!(store
            .update_vocab_note_at(&saved.id, format!("见图 {fake_png}"), vec![], 105)
            .is_err());
    }

    #[test]
    fn format_vocab_tsv_handles_anki_headers_tabs_newlines_quotes_cjk_ipa_and_empty_fields() {
        let entries = vec![
            VocabEntry {
                id: "v1".into(),
                word: "say \"hello\"\tnow".into(),
                translation: "n. 问候\r\nv. 打招呼\t(口语)\n常用语".into(),
                senses: vec![],
                usphone: Some("həˈloʊ".into()),
                ukphone: Some("həˈləʊ".into()),
                source: "youdao".into(),
                source_label: Some("有道词典".into()),
                origin: "selection".into(),
                created_at: 1,
                updated_at: 1,
                note: "第一行 \"引用\"\r\n第二行\t缩进".into(),
                tags: vec!["日常 口语".into(), "CET4".into()],
            },
            VocabEntry {
                id: "v2".into(),
                word: "空字段测试".into(),
                translation: String::new(),
                senses: vec!["测试多行释义1".into(), "测试多行释义2".into()],
                usphone: None,
                ukphone: None,
                source: "bing".into(),
                source_label: None,
                origin: "input".into(),
                created_at: 2,
                updated_at: 2,
                note: String::new(),
                tags: vec![],
            },
            VocabEntry {
                id: "v3".into(),
                word: "#define".into(),
                translation: "宏定义".into(),
                senses: vec!["宏定义".into()],
                usphone: Some("/dɪˈfaɪn/".into()),
                ukphone: None,
                source: "mdx".into(),
                source_label: None,
                origin: "screenshot".into(),
                created_at: 3,
                updated_at: 3,
                note: String::new(),
                tags: vec!["C/C++".into()],
            },
        ];

        let tsv = format_vocab_tsv(&entries);
        assert!(!tsv.contains('\r'));
        let lines: Vec<&str> = tsv.lines().collect();
        assert_eq!(lines[0], "#separator:tab");
        assert_eq!(lines[1], "#html:false");
        assert_eq!(lines[2], "#tags column:5");
        assert_eq!(lines.len(), 6);

        // 每条生词严格单行且正好 5 列（4 个制表符）
        for row in &lines[3..] {
            let cols: Vec<&str> = row.split('\t').collect();
            assert_eq!(cols.len(), 5, "unexpected column count in row: {row}");
        }

        let row1: Vec<&str> = lines[3].split('\t').collect();
        assert_eq!(row1[0], "\"say \"\"hello\"\" now\"");
        assert_eq!(row1[1], "n. 问候；v. 打招呼 (口语)；常用语");
        assert_eq!(row1[2], "US /həˈloʊ/ · UK /həˈləʊ/");
        assert_eq!(row1[3], "\"第一行 \"\"引用\"\"；第二行 缩进\"");
        assert_eq!(row1[4], "日常_口语 CET4");

        let row2: Vec<&str> = lines[4].split('\t').collect();
        assert_eq!(row2[0], "空字段测试");
        assert_eq!(row2[1], "测试多行释义1；测试多行释义2");
        assert_eq!(row2[2], "");
        assert_eq!(row2[3], "");
        assert_eq!(row2[4], "");

        let row3: Vec<&str> = lines[5].split('\t').collect();
        assert_eq!(row3[0], "\"#define\"");
        assert_eq!(row3[2], "US /dɪˈfaɪn/");
        assert_eq!(row3[4], "C/C++");
    }
}
