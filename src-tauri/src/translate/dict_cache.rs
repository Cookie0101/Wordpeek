//! 在线词典的本地持久化缓存（有道 / 剑桥 / 欧路各独立分文件）：
//! - 键规范化保留大小写（区分 `US/us`、`Polish/polish`、`May/may`、`Turkey/turkey`），杜绝误命中；
//! - 真 LRU 淘汰（记录 `last_used` 逻辑时钟），上限 10,000 词时优先保留高频常用词；
//! - 1.5s 防抖合并落盘（burst 查词只写一次盘），并在应用退出时同步 `flush_all()` 防丢数据；
//! - 向下兼容旧版直接存 `WordInfo` 的 JSON 缓存文件。

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::OnceLock;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};

use crate::translate::WordInfo;

/// 单源最大缓存词条数：10000 词覆盖绝大多数日常与学术阅读，单文件约 2~4MB
const MAX_ENTRIES_PER_SOURCE: usize = 10_000;
/// 批量延迟落盘防抖间隔：短时间连续划词合并为一次磁盘写入
const FLUSH_DEBOUNCE: Duration = Duration::from_millis(1500);

#[derive(Serialize, Deserialize, Clone, Debug)]
struct CacheEntry {
    info: WordInfo,
    #[serde(default)]
    last_used: u64,
}

/// 兼容旧版（直接序列化 WordInfo）与新版（带 last_used 的 CacheEntry）
#[derive(Deserialize)]
#[serde(untagged)]
enum StoredEntry {
    WithMeta(CacheEntry),
    Legacy(WordInfo),
}

static CACHE_DIR: OnceLock<PathBuf> = OnceLock::new();
static STORES: OnceLock<Mutex<HashMap<String, HashMap<String, CacheEntry>>>> = OnceLock::new();
static DIRTY_SOURCES: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
static FLUSH_SCHEDULED: AtomicBool = AtomicBool::new(false);
static TICK: OnceLock<AtomicU64> = OnceLock::new();
/// 写盘串行锁：锁顺序固定为 `WRITE_LOCK -> stores() / dirty()`，绝不反向拿锁
static WRITE_LOCK: Mutex<()> = Mutex::new(());

pub(crate) fn init_cache_dir(dir: PathBuf) {
    let _ = CACHE_DIR.set(dir.join("dict-cache"));
}

fn stores() -> &'static Mutex<HashMap<String, HashMap<String, CacheEntry>>> {
    STORES.get_or_init(|| Mutex::new(HashMap::new()))
}

fn dirty() -> &'static Mutex<HashSet<String>> {
    DIRTY_SOURCES.get_or_init(|| Mutex::new(HashSet::new()))
}

fn next_tick() -> u64 {
    let counter = TICK.get_or_init(|| {
        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(1);
        AtomicU64::new(now_ms)
    });
    counter.fetch_add(1, Ordering::Relaxed) + 1
}

fn file_for(source: &str) -> Option<PathBuf> {
    let safe: String = source
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .collect();
    if safe.is_empty() {
        return None;
    }
    CACHE_DIR.get().map(|d| d.join(format!("{safe}.json")))
}

fn parse_store_json(raw: &str) -> HashMap<String, CacheEntry> {
    let Ok(parsed) = serde_json::from_str::<HashMap<String, StoredEntry>>(raw) else {
        return HashMap::new();
    };
    let mut out = HashMap::with_capacity(parsed.len());
    for (k, v) in parsed {
        let entry = match v {
            StoredEntry::WithMeta(e) => e,
            StoredEntry::Legacy(info) => CacheEntry { info, last_used: 0 },
        };
        out.insert(k, entry);
    }
    out
}

fn ensure_loaded(map: &mut HashMap<String, HashMap<String, CacheEntry>>, source: &str) {
    if map.contains_key(source) {
        return;
    }
    let loaded = file_for(source)
        .and_then(|p| std::fs::read_to_string(p).ok())
        .map(|raw| parse_store_json(&raw))
        .unwrap_or_default();
    map.insert(source.to_string(), loaded);
}

/// 规范化缓存键：仅合并空白、**保留原始大小写**（避免 US/us、Polish/polish、May/may、Turkey/turkey 碰撞）
pub(crate) fn norm_key(word: &str) -> String {
    word.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// 判断是否为全大写缩写（如 US / AI / IT / NATO）：全大写词绝不回退到小写缓存
fn is_all_caps_word(s: &str) -> bool {
    let mut has_upper = false;
    for c in s.chars() {
        if c.is_ascii_lowercase() {
            return false;
        }
        if c.is_ascii_uppercase() {
            has_upper = true;
        }
    }
    has_upper
}

/// 读取某词典源的本地离线缓存（命中即 < 0.1ms 返回并刷新 LRU 时间戳）。
/// - `allow_lower_fallback = false`（离线优先模式）：严格区分大小写，杜绝 Polish/polish 等误命中；
/// - `allow_lower_fallback = true`（仅离线模式）：精确未命中且非全大写缩写时，才允许回退小写词条（如句首 Hello）。
pub(crate) fn get(source: &str, word: &str, allow_lower_fallback: bool) -> Option<WordInfo> {
    let key = norm_key(word);
    if key.is_empty() {
        return None;
    }
    let mut map = stores().lock();
    ensure_loaded(&mut map, source);
    let bucket = map.get_mut(source)?;
    if let Some(entry) = bucket.get_mut(&key) {
        entry.last_used = next_tick();
        return Some(entry.info.clone());
    }
    if allow_lower_fallback && !is_all_caps_word(&key) {
        let lower = key.to_lowercase();
        if lower != key {
            if let Some(entry) = bucket.get_mut(&lower) {
                entry.last_used = next_tick();
                return Some(entry.info.clone());
            }
        }
    }
    None
}

fn insert_with_lru(
    bucket: &mut HashMap<String, CacheEntry>,
    key: String,
    info: WordInfo,
    max_entries: usize,
) {
    if bucket.len() >= max_entries && !bucket.contains_key(&key) {
        if let Some(lru_key) = bucket
            .iter()
            .min_by_key(|(_, e)| e.last_used)
            .map(|(k, _)| k.clone())
        {
            bucket.remove(&lru_key);
        }
    }
    bucket.insert(
        key,
        CacheEntry {
            info,
            last_used: next_tick(),
        },
    );
}

/// 写入缓存并调度 1.5s 防抖合并落盘，绝不阻塞查词返回，也避免每次查词起线程全量重写文件
pub(crate) fn put(source: &str, word: &str, info: &WordInfo) {
    let key = norm_key(word);
    if key.is_empty() {
        return;
    }
    {
        let mut map = stores().lock();
        ensure_loaded(&mut map, source);
        let bucket = map.entry(source.to_string()).or_default();
        insert_with_lru(bucket, key, info.clone(), MAX_ENTRIES_PER_SOURCE);
    }
    dirty().lock().insert(source.to_string());
    schedule_flush();
}

fn schedule_flush() {
    if FLUSH_SCHEDULED
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return;
    }
    std::thread::spawn(|| loop {
        std::thread::sleep(FLUSH_DEBOUNCE);
        flush_all();
        FLUSH_SCHEDULED.store(false, Ordering::SeqCst);
        // 双检：防止刚清标志的瞬间又有新写入进入 dirty 而没人调度
        if dirty().lock().is_empty() {
            break;
        }
        if FLUSH_SCHEDULED
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            break;
        }
    });
}

/// 将所有待落盘的词典缓存同步原子写盘（后台防抖线程与应用退出钩子共用）
pub(crate) fn flush_all() {
    let _guard = WRITE_LOCK.lock();
    let sources: Vec<String> = {
        let mut d = dirty().lock();
        if d.is_empty() {
            return;
        }
        d.drain().collect()
    };
    for source in sources {
        let Some(path) = file_for(&source) else {
            continue;
        };
        let snapshot = {
            let map = stores().lock();
            map.get(&source).cloned().unwrap_or_default()
        };
        if snapshot.is_empty() {
            if path.exists() {
                let _ = std::fs::remove_file(&path);
            }
            continue;
        }
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let Ok(json) = serde_json::to_string(&snapshot) else {
            continue;
        };
        let tmp = path.with_extension("json.tmp");
        if std::fs::write(&tmp, json).is_ok() {
            let _ = std::fs::rename(&tmp, &path);
        }
    }
}

/// 查询各在线词典当前已缓存的词条数（供设置页展示）
pub(crate) fn stats(sources: &[&str]) -> HashMap<String, usize> {
    let mut map = stores().lock();
    let mut out = HashMap::new();
    for &src in sources {
        ensure_loaded(&mut map, src);
        out.insert(src.to_string(), map.get(src).map_or(0, HashMap::len));
    }
    out
}

/// 清空指定词典源的本地离线缓存（严格按 WRITE_LOCK -> stores()/dirty() 顺序防止与写线程竞态）
pub(crate) fn clear(source: &str) -> Result<(), String> {
    let _guard = WRITE_LOCK.lock();
    {
        dirty().lock().remove(source);
        let mut map = stores().lock();
        map.insert(source.to_string(), HashMap::new());
    }
    if let Some(path) = file_for(source) {
        if path.exists() {
            std::fs::remove_file(&path).map_err(|e| format!("清理缓存失败: {e}"))?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_word(word: &str, sense: &str) -> WordInfo {
        WordInfo {
            word: word.into(),
            source: "youdao".into(),
            senses: vec![sense.into()],
            ..Default::default()
        }
    }

    #[test]
    fn preserves_case_to_prevent_acronym_and_proper_noun_collisions() {
        let src = "test_case_sensitivity";
        let _ = clear(src);
        put(src, "us", &sample_word("us", "pron. 我们"));
        put(src, "Polish", &sample_word("Polish", "adj. 波兰的"));

        // 离线优先（strict）：US 不能命中 us，polish 不能命中 Polish
        assert!(get(src, "US", false).is_none());
        assert_eq!(get(src, "us", false).unwrap().senses[0], "pron. 我们");
        assert!(get(src, "polish", false).is_none());
        assert_eq!(get(src, "Polish", false).unwrap().senses[0], "adj. 波兰的");

        // 仅离线（allow_lower_fallback）：全大写 US 依然不回退到 us；但句首首字母大写可回退
        assert!(get(src, "US", true).is_none());
        put(src, "hello", &sample_word("hello", "int. 你好"));
        assert_eq!(get(src, "Hello", true).unwrap().senses[0], "int. 你好");

        let _ = clear(src);
    }

    #[test]
    fn evicts_least_recently_used_entry_instead_of_hot_word() {
        let mut bucket = HashMap::new();
        insert_with_lru(&mut bucket, "hot".into(), sample_word("hot", "热词"), 2);
        insert_with_lru(&mut bucket, "cold".into(), sample_word("cold", "冷词"), 2);
        // 访问一次 hot，使其成为最近使用
        bucket.get_mut("hot").unwrap().last_used = next_tick();
        // 插入第 3 个词：应淘汰 cold，保留 hot
        insert_with_lru(&mut bucket, "new".into(), sample_word("new", "新词"), 2);
        assert!(bucket.contains_key("hot"));
        assert!(bucket.contains_key("new"));
        assert!(!bucket.contains_key("cold"));
    }

    #[test]
    fn parses_both_legacy_and_meta_cache_json() {
        let legacy_json = r#"{"apple":{"word":"apple","source":"youdao","usphone":null,"ukphone":null,"senses":["n. 苹果"],"word_forms":[],"synos":[],"exam_types":[]}}"#;
        let parsed = parse_store_json(legacy_json);
        assert_eq!(parsed["apple"].info.senses, vec!["n. 苹果"]);
        assert_eq!(parsed["apple"].last_used, 0);
    }
}
