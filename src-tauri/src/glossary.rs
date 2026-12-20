//! 专业术语表：按项目维护术语，翻译结果命中标注 + 保留原始译文供比对。
//!
//! - 存储：`app_config_dir/glossaries.json`，`.tmp` + rename 原子写盘；解析失败备份为 `.json.bak` 后降级为空表。
//! - 匹配：只用当前启用项目里 `enabled` 且原文/译文非空的术语；按字符长度降序最长优先，
//!   ASCII 字母/数字两端做词边界保护（`head` 不命中 `overhead`），已占用区间不再重叠匹配。
//! - 标注：命中时写 `glossary_project` / `glossary_hits`，并把翻译源给出的原始译文完整保存在 `raw_senses`；
//!   只有输入文本整条就是某个术语时，`senses` 才换成术语译文，其余情况 `senses` 保持原译文、术语仅作参考。
//!   前端（src/lib/glossary.ts）使用同一套匹配规则做原文高亮。

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::OnceLock;

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};

use crate::translate::WordInfo;

const STORE_FILE: &str = "glossaries.json";

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq)]
pub struct GlossaryStore {
    #[serde(default)]
    pub active_project_id: Option<String>,
    #[serde(default)]
    pub projects: Vec<GlossaryProject>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq)]
pub struct GlossaryProject {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub terms: Vec<GlossaryTerm>,
    #[serde(default)]
    pub updated_at: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq)]
pub struct GlossaryTerm {
    #[serde(default)]
    pub id: String,
    pub source: String,
    pub target: String,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub case_sensitive: bool,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

fn default_true() -> bool {
    true
}

/// 单个术语在本次文本中的命中（同一术语多次出现只记一条，count 为次数）
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq)]
pub struct GlossaryHit {
    pub term_id: String,
    pub source: String,
    /// 原文中实际命中的片段（大小写不敏感时可能与 source 大小写不同）
    pub matched_text: String,
    pub target: String,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub case_sensitive: bool,
    #[serde(default = "default_one")]
    pub count: usize,
    /// 原始译文是否已经包含术语译文（「已吻合」）；否则为「术语参考」
    #[serde(default)]
    pub matched_in_translation: bool,
}

fn default_one() -> usize {
    1
}

/// 批量导入结果
#[derive(Serialize, Clone, Debug, Default, PartialEq, Eq)]
pub struct ImportReport {
    pub added: usize,
    pub updated: usize,
    pub skipped: usize,
}

#[derive(Serialize, Clone, Debug)]
pub struct ImportResult {
    pub store: GlossaryStore,
    pub added: usize,
    pub updated: usize,
    pub skipped: usize,
}

// ===================== 匹配引擎 =====================

/// 文本中一次命中的区间（字符下标，左闭右开）
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct TermMatch {
    pub term_index: usize,
    pub start: usize,
    pub end: usize,
    pub matched_text: String,
}

fn fold_char(c: char) -> char {
    if c.is_ascii() {
        return c.to_ascii_lowercase();
    }
    let mut lower = c.to_lowercase();
    match (lower.next(), lower.next()) {
        (Some(l), None) => l,
        _ => c,
    }
}

fn is_word_char(c: char) -> bool {
    c.is_ascii_alphanumeric()
}

fn term_usable(t: &GlossaryTerm) -> bool {
    t.enabled && !t.source.trim().is_empty() && !t.target.trim().is_empty()
}

/// 在 text 中查找术语命中：最长优先、ASCII 词边界、非重叠，结果按出现位置排序
pub(crate) fn find_matches(text: &str, terms: &[GlossaryTerm]) -> Vec<TermMatch> {
    let chars: Vec<char> = text.chars().collect();
    if chars.is_empty() {
        return Vec::new();
    }
    let folded: Vec<char> = chars.iter().map(|&c| fold_char(c)).collect();

    let mut order: Vec<(usize, Vec<char>)> = terms
        .iter()
        .enumerate()
        .filter(|(_, t)| term_usable(t))
        .map(|(i, t)| (i, t.source.trim().chars().collect::<Vec<char>>()))
        .collect();
    // 稳定排序：长度相同保持术语表顺序
    order.sort_by(|a, b| b.1.len().cmp(&a.1.len()));

    let mut taken = vec![false; chars.len()];
    let mut out = Vec::new();
    for (idx, pat) in order {
        let term = &terms[idx];
        let n = pat.len();
        if n == 0 || n > chars.len() {
            continue;
        }
        let pat_cmp: Vec<char> = if term.case_sensitive {
            pat.clone()
        } else {
            pat.iter().map(|&c| fold_char(c)).collect()
        };
        let hay = if term.case_sensitive { &chars } else { &folded };
        let need_left = is_word_char(pat[0]);
        let need_right = is_word_char(pat[n - 1]);
        let mut i = 0;
        while i + n <= chars.len() {
            if hay[i..i + n] == pat_cmp[..]
                && !(need_left && i > 0 && is_word_char(chars[i - 1]))
                && !(need_right && i + n < chars.len() && is_word_char(chars[i + n]))
                && !taken[i..i + n].iter().any(|&b| b)
            {
                taken[i..i + n].iter_mut().for_each(|b| *b = true);
                out.push(TermMatch {
                    term_index: idx,
                    start: i,
                    end: i + n,
                    matched_text: chars[i..i + n].iter().collect(),
                });
                i += n;
            } else {
                i += 1;
            }
        }
    }
    out.sort_by_key(|m| m.start);
    out
}

fn contains_target(senses: &[String], target: &str) -> bool {
    let t = target.trim();
    if t.is_empty() {
        return false;
    }
    let needle: String = t.chars().map(fold_char).collect();
    senses.iter().any(|s| {
        let hay: String = s.chars().map(fold_char).collect();
        hay.contains(&needle)
    })
}

fn active_project(store: &GlossaryStore) -> Option<&GlossaryProject> {
    let id = store.active_project_id.as_deref()?;
    store.projects.iter().find(|p| p.id == id)
}

/// 翻译结果命中标注：无命中原样返回；有命中时始终在 raw_senses 保留原译文，
/// 输入整条即某术语时 senses 换成术语译文
pub fn annotate_word_info(text: &str, mut info: WordInfo, store: &GlossaryStore) -> WordInfo {
    let Some(project) = active_project(store) else {
        return info;
    };
    let matches = find_matches(text, &project.terms);
    if matches.is_empty() {
        return info;
    }

    let original = info.senses.clone();
    let mut hits: Vec<GlossaryHit> = Vec::new();
    for m in &matches {
        let term = &project.terms[m.term_index];
        if let Some(h) = hits.iter_mut().find(|h| h.term_id == term.id && h.source == term.source.trim()) {
            h.count += 1;
            continue;
        }
        let target = term.target.trim().to_string();
        hits.push(GlossaryHit {
            term_id: term.id.clone(),
            source: term.source.trim().to_string(),
            matched_text: m.matched_text.clone(),
            matched_in_translation: contains_target(&original, &target),
            target,
            note: term
                .note
                .as_ref()
                .map(|n| n.trim().to_string())
                .filter(|n| !n.is_empty()),
            case_sensitive: term.case_sensitive,
            count: 1,
        });
    }

    // 整条命中：去掉首尾空白后，唯一一次命中恰好覆盖全文
    let lead = text.chars().take_while(|c| c.is_whitespace()).count();
    let trimmed_len = text.trim().chars().count();
    let whole = matches.len() == 1 && matches[0].start == lead && matches[0].end == lead + trimmed_len;
    if whole {
        info.senses = vec![hits[0].target.clone()];
    }

    info.glossary_project = Some(project.name.clone());
    info.glossary_hits = hits;
    info.raw_senses = Some(original);
    info
}

/// 用当前内存中的术语表标注（未初始化或未启用项目时原样返回）
pub fn annotate_with_active(text: &str, info: WordInfo) -> WordInfo {
    if GLOSSARY_DIR.get().is_none() {
        return info;
    }
    let store = current_store();
    annotate_word_info(text, info, &store)
}

// ===================== 存储结构操作（纯函数，便于单测） =====================

static ID_SEQ: AtomicU64 = AtomicU64::new(0);

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or_default()
}

fn new_id(prefix: &str) -> String {
    let seq = ID_SEQ.fetch_add(1, Ordering::Relaxed);
    format!("{prefix}-{:x}{:04x}", now_ms(), seq & 0xffff)
}

fn source_key(source: &str, case_sensitive: bool) -> String {
    let s = source.trim();
    if case_sensitive {
        s.to_string()
    } else {
        s.chars().map(fold_char).collect()
    }
}

fn clean_note(note: Option<String>) -> Option<String> {
    note.map(|n| n.trim().to_string()).filter(|n| !n.is_empty())
}

impl GlossaryStore {
    fn project_mut(&mut self, id: &str) -> Result<&mut GlossaryProject, String> {
        self.projects
            .iter_mut()
            .find(|p| p.id == id)
            .ok_or_else(|| "术语表项目不存在".to_string())
    }

    /// 修复手工编辑或旧版本留下的空 id、悬空激活项
    pub(crate) fn normalize(&mut self) {
        for p in &mut self.projects {
            if p.id.trim().is_empty() {
                p.id = new_id("gp");
            }
            for t in &mut p.terms {
                if t.id.trim().is_empty() {
                    t.id = new_id("gt");
                }
            }
        }
        if let Some(id) = &self.active_project_id {
            if !self.projects.iter().any(|p| &p.id == id) {
                self.active_project_id = None;
            }
        }
    }

    pub(crate) fn set_active(&mut self, project_id: Option<String>) -> Result<(), String> {
        let id = project_id.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
        if let Some(id) = &id {
            if !self.projects.iter().any(|p| &p.id == id) {
                return Err("术语表项目不存在".into());
            }
        }
        self.active_project_id = id;
        Ok(())
    }

    pub(crate) fn create_project(&mut self, name: &str, description: &str) -> Result<String, String> {
        let name = name.trim();
        if name.is_empty() {
            return Err("项目名称不能为空".into());
        }
        let id = new_id("gp");
        self.projects.push(GlossaryProject {
            id: id.clone(),
            name: name.to_string(),
            description: description.trim().to_string(),
            terms: Vec::new(),
            updated_at: now_ms(),
        });
        // 第一个项目自动启用，省一步操作
        if self.active_project_id.is_none() && self.projects.len() == 1 {
            self.active_project_id = Some(id.clone());
        }
        Ok(id)
    }

    pub(crate) fn update_project(&mut self, id: &str, name: &str, description: &str) -> Result<(), String> {
        let name = name.trim();
        if name.is_empty() {
            return Err("项目名称不能为空".into());
        }
        let p = self.project_mut(id)?;
        p.name = name.to_string();
        p.description = description.trim().to_string();
        p.updated_at = now_ms();
        Ok(())
    }

    pub(crate) fn delete_project(&mut self, id: &str) -> Result<(), String> {
        let before = self.projects.len();
        self.projects.retain(|p| p.id != id);
        if self.projects.len() == before {
            return Err("术语表项目不存在".into());
        }
        if self.active_project_id.as_deref() == Some(id) {
            self.active_project_id = None;
        }
        Ok(())
    }

    /// 新增或更新术语：id 命中则替换；否则同原文（按大小写规则）的旧术语被更新；都没有则新增。返回术语 id
    pub(crate) fn upsert_term(&mut self, project_id: &str, term: GlossaryTerm) -> Result<String, String> {
        let source = term.source.trim().to_string();
        let target = term.target.trim().to_string();
        if source.is_empty() || target.is_empty() {
            return Err("术语原文和译文都不能为空".into());
        }
        let p = self.project_mut(project_id)?;
        let key = source_key(&source, term.case_sensitive);
        let by_id = if term.id.trim().is_empty() {
            None
        } else {
            p.terms.iter().position(|t| t.id == term.id)
        };
        let pos = by_id.or_else(|| {
            p.terms.iter().position(|t| {
                t.case_sensitive == term.case_sensitive
                    && source_key(&t.source, term.case_sensitive) == key
            })
        });
        let id = match pos {
            Some(i) => {
                let id = p.terms[i].id.clone();
                p.terms[i] = GlossaryTerm {
                    id: id.clone(),
                    source,
                    target,
                    note: clean_note(term.note),
                    case_sensitive: term.case_sensitive,
                    enabled: term.enabled,
                };
                // 改了原文后可能与另一条重复：保留当前这条
                let keep = id.clone();
                let ck = source_key(&p.terms[i].source, p.terms[i].case_sensitive);
                let cs = p.terms[i].case_sensitive;
                p.terms.retain(|t| t.id == keep || !(t.case_sensitive == cs && source_key(&t.source, cs) == ck));
                id
            }
            None => {
                let id = if term.id.trim().is_empty() { new_id("gt") } else { term.id.trim().to_string() };
                p.terms.push(GlossaryTerm {
                    id: id.clone(),
                    source,
                    target,
                    note: clean_note(term.note),
                    case_sensitive: term.case_sensitive,
                    enabled: term.enabled,
                });
                id
            }
        };
        p.updated_at = now_ms();
        Ok(id)
    }

    pub(crate) fn delete_term(&mut self, project_id: &str, term_id: &str) -> Result<(), String> {
        let p = self.project_mut(project_id)?;
        let before = p.terms.len();
        p.terms.retain(|t| t.id != term_id);
        if p.terms.len() == before {
            return Err("术语不存在".into());
        }
        p.updated_at = now_ms();
        Ok(())
    }

    /// 批量导入：同原文（不区分大小写）的已有术语更新译文/备注，其余新增；文本内重复以后出现的为准
    pub(crate) fn import_terms(&mut self, project_id: &str, raw_text: &str) -> Result<ImportReport, String> {
        let (parsed, skipped) = parse_bulk_terms(raw_text);
        let p = self.project_mut(project_id)?;
        let mut report = ImportReport { skipped, ..Default::default() };
        let mut added_keys: Vec<String> = Vec::new();
        for item in parsed {
            let key = source_key(&item.source, false);
            if let Some(t) = p
                .terms
                .iter_mut()
                .find(|t| !t.case_sensitive && source_key(&t.source, false) == key)
            {
                let note = clean_note(item.note).or_else(|| t.note.clone());
                let changed = t.target != item.target || t.note != note;
                t.target = item.target;
                t.note = note;
                if !added_keys.contains(&key) {
                    if changed {
                        report.updated += 1;
                    } else {
                        report.skipped += 1;
                    }
                }
                continue;
            }
            p.terms.push(GlossaryTerm {
                id: new_id("gt"),
                source: item.source,
                target: item.target,
                note: clean_note(item.note),
                case_sensitive: false,
                enabled: true,
            });
            added_keys.push(key);
            report.added += 1;
        }
        p.updated_at = now_ms();
        Ok(report)
    }
}

/// 解析一行导入文本得到的术语
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ParsedTerm {
    pub source: String,
    pub target: String,
    pub note: Option<String>,
}

/// 按行解析 `source\ttarget[\tnote]` 或 `source=target`；空行和 `#` 注释忽略，缺译文的行计入 skipped
pub(crate) fn parse_bulk_terms(raw: &str) -> (Vec<ParsedTerm>, usize) {
    let mut out = Vec::new();
    let mut skipped = 0;
    for line in raw.lines() {
        let line = line.trim_matches(|c: char| c == '\u{feff}' || c.is_whitespace());
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let parsed = if line.contains('\t') {
            let mut parts = line.splitn(3, '\t');
            let s = parts.next().unwrap_or("").trim();
            let t = parts.next().unwrap_or("").trim();
            let n = parts.next().map(|n| n.trim().to_string()).filter(|n| !n.is_empty());
            (s.to_string(), t.to_string(), n)
        } else if let Some((s, t)) = line.split_once('=') {
            (s.trim().to_string(), t.trim().to_string(), None)
        } else {
            (String::new(), String::new(), None)
        };
        if parsed.0.is_empty() || parsed.1.is_empty() {
            skipped += 1;
            continue;
        }
        out.push(ParsedTerm { source: parsed.0, target: parsed.1, note: parsed.2 });
    }
    (out, skipped)
}

// ===================== 持久化 =====================

pub(crate) fn store_path(dir: &Path) -> PathBuf {
    dir.join(STORE_FILE)
}

/// 读术语表：不存在 → 空表；解析失败 → 备份为 .json.bak 后返回空表
pub(crate) fn load_store(path: &Path) -> GlossaryStore {
    let raw = match std::fs::read_to_string(path) {
        Ok(s) => s,
        Err(e) => {
            if path.exists() {
                eprintln!("[glossary] 术语表存在但读取失败（{e}），本次使用空表");
            }
            return GlossaryStore::default();
        }
    };
    match serde_json::from_str::<GlossaryStore>(&raw) {
        Ok(mut store) => {
            store.normalize();
            store
        }
        Err(e) => {
            let bak = path.with_extension("json.bak");
            let _ = std::fs::rename(path, &bak);
            eprintln!("[glossary] 术语表解析失败（{e}），已备份到 {} 并改用空表", bak.display());
            GlossaryStore::default()
        }
    }
}

/// 原子写盘：先写 .tmp 再 rename
pub(crate) fn save_store(path: &Path, store: &GlossaryStore) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("创建配置目录失败: {e}"))?;
    }
    let json = serde_json::to_string_pretty(store).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, json).map_err(|e| format!("写入术语表失败: {e}"))?;
    std::fs::rename(&tmp, path).map_err(|e| format!("写入术语表失败: {e}"))
}

static GLOSSARY_DIR: OnceLock<PathBuf> = OnceLock::new();
static STORE: OnceLock<Mutex<Option<GlossaryStore>>> = OnceLock::new();
/// 写盘串行锁：修改 + 落盘整体串行，内存只在写盘成功后替换
static WRITE_LOCK: Mutex<()> = Mutex::new(());

pub(crate) fn init_glossary_dir(dir: PathBuf) {
    let _ = GLOSSARY_DIR.set(dir);
}

fn store_cell() -> &'static Mutex<Option<GlossaryStore>> {
    STORE.get_or_init(|| Mutex::new(None))
}

fn current_store() -> GlossaryStore {
    let mut guard = store_cell().lock();
    if guard.is_none() {
        let store = GLOSSARY_DIR
            .get()
            .map(|d| load_store(&store_path(d)))
            .unwrap_or_default();
        *guard = Some(store);
    }
    guard.clone().unwrap_or_default()
}

fn mutate<T>(f: impl FnOnce(&mut GlossaryStore) -> Result<T, String>) -> Result<(GlossaryStore, T), String> {
    let dir = GLOSSARY_DIR.get().ok_or("术语表目录未初始化")?;
    let _write = WRITE_LOCK.lock();
    let mut next = current_store();
    let out = f(&mut next)?;
    save_store(&store_path(dir), &next)?;
    *store_cell().lock() = Some(next.clone());
    Ok((next, out))
}

// ===================== Tauri 命令 =====================

#[tauri::command]
pub fn get_glossary_store() -> GlossaryStore {
    current_store()
}

#[tauri::command]
pub fn set_active_glossary_project(project_id: Option<String>) -> Result<GlossaryStore, String> {
    mutate(|s| s.set_active(project_id)).map(|(s, _)| s)
}

#[tauri::command]
pub fn create_glossary_project(name: String, description: Option<String>) -> Result<GlossaryStore, String> {
    mutate(|s| s.create_project(&name, description.as_deref().unwrap_or(""))).map(|(s, _)| s)
}

#[tauri::command]
pub fn update_glossary_project(
    id: String,
    name: String,
    description: Option<String>,
) -> Result<GlossaryStore, String> {
    mutate(|s| s.update_project(&id, &name, description.as_deref().unwrap_or(""))).map(|(s, _)| s)
}

#[tauri::command]
pub fn delete_glossary_project(id: String) -> Result<GlossaryStore, String> {
    mutate(|s| s.delete_project(&id)).map(|(s, _)| s)
}

#[tauri::command]
pub fn upsert_glossary_term(project_id: String, term: GlossaryTerm) -> Result<GlossaryStore, String> {
    mutate(|s| s.upsert_term(&project_id, term)).map(|(s, _)| s)
}

#[tauri::command]
pub fn delete_glossary_term(project_id: String, term_id: String) -> Result<GlossaryStore, String> {
    mutate(|s| s.delete_term(&project_id, &term_id)).map(|(s, _)| s)
}

#[tauri::command]
pub fn import_glossary_terms(project_id: String, raw_text: String) -> Result<ImportResult, String> {
    mutate(|s| s.import_terms(&project_id, &raw_text)).map(|(store, r)| ImportResult {
        store,
        added: r.added,
        updated: r.updated,
        skipped: r.skipped,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn term(id: &str, source: &str, target: &str) -> GlossaryTerm {
        GlossaryTerm {
            id: id.into(),
            source: source.into(),
            target: target.into(),
            note: None,
            case_sensitive: false,
            enabled: true,
        }
    }

    fn matched(text: &str, terms: &[GlossaryTerm]) -> Vec<String> {
        find_matches(text, terms).into_iter().map(|m| m.matched_text).collect()
    }

    fn store_with(terms: Vec<GlossaryTerm>) -> GlossaryStore {
        GlossaryStore {
            active_project_id: Some("p1".into()),
            projects: vec![GlossaryProject {
                id: "p1".into(),
                name: "NLP 论文".into(),
                description: String::new(),
                terms,
                updated_at: 0,
            }],
        }
    }

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("wp-glossary-{tag}-{}-{}", std::process::id(), now_ms()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn persistence_round_trip_uses_atomic_write() {
        let dir = temp_dir("roundtrip");
        let path = store_path(&dir);
        assert_eq!(load_store(&path), GlossaryStore::default());

        let mut store = GlossaryStore::default();
        let pid = store.create_project("Transformer", "注意力相关").unwrap();
        store.upsert_term(&pid, term("", "self-attention", "自注意力")).unwrap();
        save_store(&path, &store).unwrap();
        assert!(!path.with_extension("json.tmp").exists());

        let loaded = load_store(&path);
        assert_eq!(loaded, store);
        assert_eq!(loaded.active_project_id.as_deref(), Some(pid.as_str()));
        assert_eq!(loaded.projects[0].terms[0].target, "自注意力");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn corrupt_json_is_backed_up_and_degrades_to_empty() {
        let dir = temp_dir("corrupt");
        let path = store_path(&dir);
        std::fs::write(&path, "{ not json").unwrap();
        let store = load_store(&path);
        assert_eq!(store, GlossaryStore::default());
        assert!(!path.exists());
        let bak = path.with_extension("json.bak");
        assert_eq!(std::fs::read_to_string(&bak).unwrap(), "{ not json");
        // 降级后仍能正常写入新表
        save_store(&path, &store).unwrap();
        assert_eq!(load_store(&path), store);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn dangling_active_project_and_empty_ids_are_normalized() {
        let dir = temp_dir("normalize");
        let path = store_path(&dir);
        std::fs::write(
            &path,
            r#"{"active_project_id":"gone","projects":[{"id":"","name":"A","terms":[{"source":"x","target":"y"}]}]}"#,
        )
        .unwrap();
        let store = load_store(&path);
        assert_eq!(store.active_project_id, None);
        assert!(!store.projects[0].id.is_empty());
        assert!(!store.projects[0].terms[0].id.is_empty());
        assert!(store.projects[0].terms[0].enabled);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn project_crud_and_activation() {
        let mut store = GlossaryStore::default();
        assert!(store.create_project("  ", "").is_err());
        let a = store.create_project("论文 A", "desc").unwrap();
        let b = store.create_project("论文 B", "").unwrap();
        // 第一个项目自动启用，后续新建不抢占
        assert_eq!(store.active_project_id.as_deref(), Some(a.as_str()));

        store.update_project(&b, " 论文 B2 ", " 新描述 ").unwrap();
        assert_eq!(store.projects[1].name, "论文 B2");
        assert_eq!(store.projects[1].description, "新描述");
        assert!(store.update_project("missing", "x", "").is_err());

        store.set_active(Some(b.clone())).unwrap();
        assert_eq!(store.active_project_id.as_deref(), Some(b.as_str()));
        assert!(store.set_active(Some("missing".into())).is_err());
        store.set_active(None).unwrap();
        assert_eq!(store.active_project_id, None);

        store.set_active(Some(a.clone())).unwrap();
        store.delete_project(&a).unwrap();
        assert_eq!(store.active_project_id, None);
        assert_eq!(store.projects.len(), 1);
        assert!(store.delete_project(&a).is_err());
    }

    #[test]
    fn term_upsert_dedups_and_deletes() {
        let mut store = GlossaryStore::default();
        let p = store.create_project("P", "").unwrap();
        assert!(store.upsert_term(&p, term("", " ", "x")).is_err());
        let id = store.upsert_term(&p, term("", "Transformer", "Transformer 模型")).unwrap();
        // 同原文不同大小写（均不区分大小写）→ 更新原条目而不是重复新增
        let id2 = store.upsert_term(&p, term("", "transformer", "变换器")).unwrap();
        assert_eq!(id, id2);
        assert_eq!(store.projects[0].terms.len(), 1);
        assert_eq!(store.projects[0].terms[0].target, "变换器");

        // 按 id 编辑：改原文、备注、开关
        let mut edited = term(&id, "Transformers", "变换器族");
        edited.note = Some("  复数 ".into());
        edited.enabled = false;
        store.upsert_term(&p, edited).unwrap();
        let t = &store.projects[0].terms[0];
        assert_eq!((t.source.as_str(), t.note.as_deref(), t.enabled), ("Transformers", Some("复数"), false));

        store.delete_term(&p, &id).unwrap();
        assert!(store.projects[0].terms.is_empty());
        assert!(store.delete_term(&p, &id).is_err());
    }

    #[test]
    fn longest_match_wins_over_shorter_terms() {
        let terms = vec![
            term("t1", "attention", "注意力"),
            term("t2", "multi-head attention", "多头注意力"),
            term("t3", "head", "头"),
        ];
        let ms = find_matches("We use multi-head attention and attention pooling.", &terms);
        let got: Vec<(usize, &str)> = ms.iter().map(|m| (m.term_index, m.matched_text.as_str())).collect();
        assert_eq!(got, vec![(1, "multi-head attention"), (0, "attention")]);
    }

    #[test]
    fn ascii_word_boundaries_prevent_false_hits() {
        let terms = vec![term("t1", "head", "头"), term("t2", "map", "映射")];
        assert!(matched("The overhead of bitmap mapping", &terms).is_empty());
        assert_eq!(matched("head-to-head map.", &terms), vec!["head", "head", "map"]);

        let terms = vec![
            term("t1", "state-of-the-art", "最先进的"),
            term("t2", "self-attention", "自注意力"),
            term("t3", "C++", "C++ 语言"),
            term("t4", "art", "艺术"),
        ];
        assert_eq!(
            matched("A state-of-the-art self-attention model in C++, not self-attentional art.", &terms),
            vec!["state-of-the-art", "self-attention", "C++", "art"]
        );
        // C++ 左侧仍要词边界
        assert!(matched("ObjC++ code", &terms[2..3]).is_empty());
    }

    #[test]
    fn case_sensitivity_is_respected() {
        let mut apple = term("t1", "Apple", "苹果公司");
        apple.case_sensitive = true;
        let terms = vec![apple, term("t2", "bert", "BERT 模型")];
        assert_eq!(matched("apple and Apple use BERT", &terms), vec!["Apple", "BERT"]);
        assert!(matched("APPLE", &terms[..1]).is_empty());
    }

    #[test]
    fn cjk_terms_match_without_ascii_boundaries() {
        let terms = vec![term("t1", "注意力机制", "attention mechanism"), term("t2", "注意力", "attention")];
        let ms = matched("本文提出的注意力机制优于传统注意力。", &terms);
        assert_eq!(ms, vec!["注意力机制", "注意力"]);
    }

    #[test]
    fn overlapping_matches_are_skipped_and_disabled_terms_ignored() {
        let mut off = term("t3", "neural network", "神经网络");
        off.enabled = false;
        let terms = vec![
            term("t1", "deep neural", "深层神经"),
            term("t2", "neural network", "神经网络"),
            off,
            term("t4", "", "空"),
            term("t5", "network", ""),
        ];
        // neural network 更长先占用，与之重叠的 deep neural 被跳过；停用/空字段术语不参与
        let ms = find_matches("a deep neural network", &terms);
        assert_eq!(ms.len(), 1);
        assert_eq!((ms[0].term_index, ms[0].matched_text.as_str()), (1, "neural network"));
        // 等长术语按表顺序先占用
        let same_len = vec![term("a", "ab cd", "1"), term("b", "cd ef", "2")];
        assert_eq!(matched("ab cd ef", &same_len), vec!["ab cd"]);
    }

    #[test]
    fn bulk_import_parses_tabs_and_equals_and_merges() {
        let raw = "\u{feff}# 注释\nattention\t注意力\t核心概念\nembedding = 嵌入\n\nbad line\nempty=\nAttention\t注意力机制\n";
        let (parsed, skipped) = parse_bulk_terms(raw);
        assert_eq!(skipped, 2);
        assert_eq!(parsed.len(), 3);
        assert_eq!(parsed[0].note.as_deref(), Some("核心概念"));
        assert_eq!(parsed[1], ParsedTerm { source: "embedding".into(), target: "嵌入".into(), note: None });

        let mut store = GlossaryStore::default();
        let p = store.create_project("P", "").unwrap();
        store.upsert_term(&p, term("", "embedding", "词嵌入")).unwrap();
        let r = store.import_terms(&p, raw).unwrap();
        // attention 新增（文本内重复以后者为准、不重复计数），embedding 更新
        assert_eq!(r, ImportReport { added: 1, updated: 1, skipped: 2 });
        let terms = &store.projects[0].terms;
        assert_eq!(terms.len(), 2);
        let att = terms.iter().find(|t| t.source == "attention").unwrap();
        assert_eq!(att.target, "注意力机制");
        assert_eq!(att.note.as_deref(), Some("核心概念"));
        assert_eq!(terms.iter().find(|t| t.source == "embedding").unwrap().target, "嵌入");

        // 再导入同样内容：无变化计入 skipped
        let r2 = store.import_terms(&p, "embedding=嵌入").unwrap();
        assert_eq!(r2, ImportReport { added: 0, updated: 0, skipped: 1 });
        assert!(store.import_terms("missing", "a=b").is_err());
    }

    fn sentence_info(senses: &[&str]) -> WordInfo {
        WordInfo {
            word: "x".into(),
            source: "bing".into(),
            senses: senses.iter().map(|s| s.to_string()).collect(),
            ..Default::default()
        }
    }

    #[test]
    fn annotate_without_hits_or_active_project_keeps_info() {
        let store = store_with(vec![term("t1", "transformer", "Transformer 模型")]);
        let info = annotate_word_info("hello world", sentence_info(&["你好世界"]), &store);
        assert!(info.glossary_hits.is_empty());
        assert_eq!(info.raw_senses, None);
        assert_eq!(info.glossary_project, None);
        assert_eq!(info.senses, vec!["你好世界"]);

        let mut off = store.clone();
        off.active_project_id = None;
        let info = annotate_word_info("transformer", sentence_info(&["变压器"]), &off);
        assert!(info.glossary_hits.is_empty());
        assert_eq!(info.senses, vec!["变压器"]);
    }

    #[test]
    fn annotate_sentence_hits_keep_original_senses_for_comparison() {
        let mut t2 = term("t2", "self-attention", "自注意力");
        t2.note = Some("勿译作自我关注".into());
        let store = store_with(vec![term("t1", "Transformer", "Transformer 模型"), t2]);
        let info = annotate_word_info(
            "The Transformer relies on self-attention. A transformer is fast.",
            sentence_info(&["Transformer 模型依赖自我关注。变压器很快。"]),
            &store,
        );
        assert_eq!(info.glossary_project.as_deref(), Some("NLP 论文"));
        assert_eq!(info.senses, vec!["Transformer 模型依赖自我关注。变压器很快。"]);
        assert_eq!(info.raw_senses.as_deref(), Some(&info.senses[..]));
        assert_eq!(info.glossary_hits.len(), 2);
        let h1 = &info.glossary_hits[0];
        assert_eq!((h1.term_id.as_str(), h1.matched_text.as_str(), h1.count), ("t1", "Transformer", 2));
        assert!(h1.matched_in_translation);
        let h2 = &info.glossary_hits[1];
        assert_eq!(h2.target, "自注意力");
        assert_eq!(h2.note.as_deref(), Some("勿译作自我关注"));
        assert!(!h2.matched_in_translation);
    }

    #[test]
    fn annotate_whole_text_hit_shows_term_and_preserves_raw() {
        let store = store_with(vec![term("t1", "transformer", "Transformer 模型")]);
        let info = annotate_word_info(
            "  Transformer ",
            sentence_info(&["n. 变压器", "n. 变换器"]),
            &store,
        );
        assert_eq!(info.senses, vec!["Transformer 模型"]);
        assert_eq!(
            info.raw_senses,
            Some(vec!["n. 变压器".to_string(), "n. 变换器".to_string()])
        );
        assert_eq!(info.glossary_hits[0].matched_text, "Transformer");
        assert!(!info.glossary_hits[0].matched_in_translation);

        // 新字段向后兼容：旧缓存 JSON 缺字段也能反序列化
        let old: WordInfo = serde_json::from_str(
            r#"{"word":"a","source":"bing","usphone":null,"ukphone":null,"senses":[],"word_forms":[],"synos":[],"exam_types":[]}"#,
        )
        .unwrap();
        assert!(old.glossary_hits.is_empty() && old.raw_senses.is_none() && old.glossary_project.is_none());
    }
}
