//! 在线词典的本地持久化缓存（有道 / 剑桥 / 欧路各独立分文件）：
//! 查过的词自动落盘到 `app_config_dir/dict-cache/<source>.json`，再次划到 < 0.1ms 离线秒出；
//! 同时支撑每个词典的「离线优先」与「仅离线」模式。

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::OnceLock;

use parking_lot::Mutex;

use crate::translate::WordInfo;

/// 单源最大缓存词条数：10000 词覆盖绝大多数日常与学术阅读，单文件约 2~4MB
const MAX_ENTRIES_PER_SOURCE: usize = 10_000;

static CACHE_DIR: OnceLock<PathBuf> = OnceLock::new();
static STORES: OnceLock<Mutex<HashMap<String, HashMap<String, WordInfo>>>> = OnceLock::new();
/// 写盘串行锁：避免同一源并发落盘互相踩 .tmp 文件
static WRITE_LOCK: Mutex<()> = Mutex::new(());

pub(crate) fn init_cache_dir(dir: PathBuf) {
    let _ = CACHE_DIR.set(dir.join("dict-cache"));
}

fn stores() -> &'static Mutex<HashMap<String, HashMap<String, WordInfo>>> {
    STORES.get_or_init(|| Mutex::new(HashMap::new()))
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

fn ensure_loaded(map: &mut HashMap<String, HashMap<String, WordInfo>>, source: &str) {
    if map.contains_key(source) {
        return;
    }
    let loaded = file_for(source)
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|raw| serde_json::from_str::<HashMap<String, WordInfo>>(&raw).ok())
        .unwrap_or_default();
    map.insert(source.to_string(), loaded);
}

fn norm_key(word: &str) -> String {
    word.trim().to_lowercase()
}

/// 读取某词典源的本地离线缓存（命中即 < 0.1ms 返回）
pub(crate) fn get(source: &str, word: &str) -> Option<WordInfo> {
    let key = norm_key(word);
    if key.is_empty() {
        return None;
    }
    let mut map = stores().lock();
    ensure_loaded(&mut map, source);
    map.get(source).and_then(|m| m.get(&key)).cloned()
}

/// 写入缓存并在后台线程原子落盘，绝不阻塞查词返回。
/// 锁顺序固定为 `WRITE_LOCK -> stores()`，后台线程落盘前现读最新快照，
/// 彻底避免并发写入乱序覆盖或清空缓存后被旧写线程“复活”。
pub(crate) fn put(source: &str, word: &str, info: &WordInfo) {
    let key = norm_key(word);
    if key.is_empty() {
        return;
    }
    {
        let mut map = stores().lock();
        ensure_loaded(&mut map, source);
        let bucket = map.entry(source.to_string()).or_default();
        if bucket.len() >= MAX_ENTRIES_PER_SOURCE && !bucket.contains_key(&key) {
            if let Some(old_k) = bucket.keys().next().cloned() {
                bucket.remove(&old_k);
            }
        }
        bucket.insert(key, info.clone());
    }
    let source = source.to_string();
    std::thread::spawn(move || {
        let Some(path) = file_for(&source) else {
            return;
        };
        let _guard = WRITE_LOCK.lock();
        let snapshot = {
            let map = stores().lock();
            map.get(&source).cloned().unwrap_or_default()
        };
        if snapshot.is_empty() {
            if path.exists() {
                let _ = std::fs::remove_file(&path);
            }
            return;
        }
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let Ok(json) = serde_json::to_string(&snapshot) else {
            return;
        };
        let tmp = path.with_extension("json.tmp");
        if std::fs::write(&tmp, json).is_ok() {
            let _ = std::fs::rename(&tmp, &path);
        }
    });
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

/// 清空指定词典源的本地离线缓存（严格按 WRITE_LOCK -> stores() 顺序防止与写线程竞态）
pub(crate) fn clear(source: &str) -> Result<(), String> {
    let _guard = WRITE_LOCK.lock();
    {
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
