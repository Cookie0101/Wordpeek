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
            StoredEntry::Legacy(info) => {
                // 旧版把查询键转成小写。词头仅大小写不同时以词头恢复原键。
                let original = norm_key(&info.word);
                let key = if original.to_lowercase() == k { original } else { k };
                out.entry(key).or_insert(CacheEntry { info, last_used: 0 });
                continue;
            }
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

/// 两种离线模式均精确匹配。访问时间合并到下一次写入或退出刷新。
pub(crate) fn get(source: &str, word: &str) -> Option<WordInfo> {
    let key = norm_key(word);
    if key.is_empty() {
        return None;
    }
    let mut map = stores().lock();
    ensure_loaded(&mut map, source);
    let entry = map.get_mut(source)?.get_mut(&key)?;
    entry.last_used = next_tick();
    dirty().lock().insert(source.to_string());
    Some(entry.info.clone())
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
    std::thread::spawn(|| {
        let mut delay = FLUSH_DEBOUNCE;
        loop {
            std::thread::sleep(delay);
            delay = if flush_pending() {
                FLUSH_DEBOUNCE
            } else {
                (delay * 2).min(Duration::from_secs(30))
            };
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
        }
    });
}

/// 将所有待落盘的词典缓存同步原子写盘（后台防抖线程与应用退出钩子共用）
pub(crate) fn flush_all() {
    if !flush_pending() {
        flush_pending();
    }
}

fn flush_pending() -> bool {
    let _guard = WRITE_LOCK.lock();
    let sources: Vec<String> = dirty().lock().drain().collect();
    let mut ok = true;
    for source in sources {
        let Some(path) = file_for(&source) else {
            continue;
        };
        let snapshot = {
            let map = stores().lock();
            map.get(&source).cloned().unwrap_or_default()
        };
        if let Err(err) = persist(&path, &snapshot) {
            eprintln!("[dict-cache] {source} 写入失败，将重试: {err}");
            dirty().lock().insert(source);
            ok = false;
        }
    }
    ok
}

fn persist(path: &std::path::Path, snapshot: &HashMap<String, CacheEntry>) -> std::io::Result<()> {
    if snapshot.is_empty() {
        return match std::fs::remove_file(path) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            result => result,
        };
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_vec(snapshot)?)?;
    std::fs::rename(tmp, path)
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

        assert!(get(src, "US").is_none());
        assert_eq!(get(src, "us").unwrap().senses[0], "pron. 我们");
        assert!(get(src, "polish").is_none());
        assert_eq!(get(src, "Polish").unwrap().senses[0], "adj. 波兰的");
        put(src, "may", &sample_word("may", "可能"));
        assert!(get(src, "May").is_none());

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
        let old = legacy_json.replace("apple", "us").replace(r#""word":"us""#, r#""word":"US""#);
        let migrated = parse_store_json(&old);
        assert!(migrated.contains_key("US"));
        assert!(!migrated.contains_key("us"));
    }

    #[test]
    fn failed_flush_retries_and_clear_does_not_resurrect_entries() {
        let dir = std::env::temp_dir().join(format!("wp-cache-{}", std::process::id()));
        init_cache_dir(dir.clone());
        let src = "test_flush_retry";
        let path = file_for(src).unwrap();
        let tmp = path.with_extension("json.tmp");
        std::fs::create_dir_all(&tmp).unwrap(); // 阻塞临时文件写入
        put(src, "May", &sample_word("May", "五月"));
        assert!(!flush_pending());
        assert!(dirty().lock().contains(src));
        std::fs::remove_dir(&tmp).unwrap();
        flush_all();
        stores().lock().remove(src);
        assert_eq!(get(src, "May").unwrap().senses[0], "五月");
        flush_all();
        assert!(parse_store_json(&std::fs::read_to_string(&path).unwrap()).contains_key("May"));
        put(src, "us", &sample_word("us", "我们"));
        clear(src).unwrap();
        flush_all();
        std::thread::sleep(FLUSH_DEBOUNCE * 2 + Duration::from_millis(100));
        assert!(!path.exists());
        let _ = std::fs::remove_dir_all(dir);
    }
}
