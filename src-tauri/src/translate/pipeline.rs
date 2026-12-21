//! 翻译管线：
//! - 英文单词/短语（英→中）：先查本地离线 `.mdx` 词典（<1ms），再按用户配置顺序与模式查询在线/缓存词典（有道/剑桥/欧路），均未命中则降级到句子翻译源；
//! - 整句/长段/中→英：直接走句子主源（DeepL 可选 + 必应兜底），避免单词词典无效等待。
//! 能力过滤（supports）与就绪过滤（ready）统一在这里落地，源内不再散落方向判断。

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;
use std::time::Duration;
use tokio::time::Instant;

use parking_lot::Mutex;

use crate::translate::{
    AppConfig, DictSourceConfig, WordInfo, default_dict_sources, dict_cache, mdx,
    normalize_dict_mode,
};
use super::sources::{custom_deepl, find_source};

pub(crate) fn dict_base_label(id: &str) -> &'static str {
    match id {
        "youdao" => "有道词典",
        "cambridge" => "剑桥双解",
        "eudic" => "欧路词典",
        _ => "词典",
    }
}

fn effective_dict_sources(cfg: &AppConfig) -> Vec<DictSourceConfig> {
    if cfg.dict_sources.is_empty() {
        default_dict_sources()
    } else {
        cfg.dict_sources.clone()
    }
}

/// 句子翻译顺序：按用户配置的 sentence_order 依次取已启用且就绪的渠道（自定义 DeepL / 小牛 / DeepL 免费），必应永远垫底兜底
pub(crate) fn sentence_order(cfg: &AppConfig) -> Vec<String> {
    let mut candidates: Vec<String> = Vec::new();
    let mut seen = HashSet::new();
    for id in &cfg.sentence_order {
        if seen.insert(id.clone()) {
            candidates.push(id.clone());
        }
    }
    for c in &cfg.custom_deepls {
        let key = format!("custom:{}", c.id);
        if seen.insert(key.clone()) {
            candidates.push(key);
        }
    }
    for builtin in ["niutrans", "deepl"] {
        if seen.insert(builtin.to_string()) {
            candidates.push(builtin.to_string());
        }
    }

    let mut order = Vec::new();
    for id in candidates {
        if id == "deepl" {
            if cfg.sources.iter().any(|s| s == "deepl") {
                order.push("deepl".into());
            }
        } else if id == "niutrans" {
            if cfg.niutrans.enabled && !cfg.niutrans.api_key.trim().is_empty() {
                order.push("niutrans".into());
            }
        } else if let Some(cid) = id.strip_prefix("custom:") {
            if cfg
                .custom_deepls
                .iter()
                .any(|c| c.id == cid && c.enabled && !c.endpoint.trim().is_empty())
            {
                order.push(id);
            }
        }
    }
    order.push("bing".into());
    order
}

/// 完整翻译源顺序：启用的词典源在前，句子主源与必应兜底在后
pub(crate) fn build_order(cfg: &AppConfig) -> Vec<String> {
    let mut order: Vec<String> = effective_dict_sources(cfg)
        .into_iter()
        .filter(|d| normalize_dict_mode(&d.mode) != "off")
        .map(|d| d.id)
        .collect();
    order.extend(sentence_order(cfg));
    order
}

/// 能力过滤后的执行顺序：不声明支持该方向的源（如英→中词典）不进链
#[cfg_attr(not(test), allow(dead_code))]
fn capable_order(cfg: &AppConfig, to: &str) -> Vec<String> {
    build_order(cfg)
        .into_iter()
        .filter(|s| {
            s.starts_with("custom:")
                || find_source(s).is_some_and(|src| src.supports("auto", to))
        })
        .collect()
}

async fn try_translate(
    source: &str,
    text: &str,
    cfg: &AppConfig,
    to: &str,
) -> Result<WordInfo, String> {
    let src = find_source(source).ok_or_else(|| format!("未知翻译源: {source}"))?;
    if !src.ready(cfg) {
        return Err("未配置密钥".into());
    }
    src.translate(text, to, cfg).await
}

/// 明显属于整句/长段时跳过单词词典直奔句子源（DeepL/必应）：
/// 1–3 个英文单词及常见短语（如 "look forward to"）仍走单词词典拿完整音标与释义；
/// 4 词及以上、含句末/分句标点、换行、超长文本或 3 字以上中文直接跳过，避免白等一次网络 RTT
pub(crate) fn should_skip_youdao_dict(text: &str) -> bool {
    let s = text.trim();
    if s.len() > 48 || s.contains('\n') {
        return true;
    }
    if s.chars()
        .any(|c| matches!(c, '.' | ',' | ';' | '!' | '?' | '。' | '，' | '；' | '！' | '？' | ':'))
    {
        return true;
    }
    let cjk = s
        .chars()
        .filter(|&c| ('\u{4e00}'..='\u{9fff}').contains(&c))
        .count();
    if cjk > 2 {
        return true;
    }
    s.split_whitespace().count() >= 4
}

/// 本地离线 `.mdx` 词典前置过滤（<1ms 纯本地查询）：
/// 放行含句点的缩写（如 `U.S.A.`、`e.g.`、`Ph.D.`）、多词固定搭配（如 `as a matter of fact`、`take something for granted`）
/// 以及含符号的专业术语（如 `C++`、`TCP/IP`），仅跳过明显的多行或超长整句/段落。
pub(crate) fn should_try_local_mdx(text: &str) -> bool {
    let s = text.trim();
    if s.is_empty() || s.contains('\n') || s.chars().count() > 80 {
        return false;
    }
    let words = s.split_whitespace().count();
    if words > 8 {
        return false;
    }
    // 5 词以上且带句末标点或分句标点基本为整句，跳过以免误触发词典
    if words >= 5
        && s.chars()
            .any(|c| matches!(c, ',' | ';' | '!' | '?' | '。' | '，' | '；' | '！' | '？'))
    {
        return false;
    }
    true
}

/// 是否适合查英文在线词典（有道/剑桥/欧路）：
/// 必须属于短词/短语、含至少一个 ASCII 英文字母、且不含中日韩文字（避免日文/韩文/纯数字白跑 3 个英文词典请求）
pub(crate) fn is_english_dict_candidate(text: &str) -> bool {
    if should_skip_youdao_dict(text) {
        return false;
    }
    let has_latin = text.chars().any(|c| c.is_ascii_alphabetic());
    let has_cjk_or_kana_or_hangul = text.chars().any(|c| {
        matches!(
            c,
            '\u{3040}'..='\u{30ff}' | '\u{3400}'..='\u{4dbf}' | '\u{4e00}'..='\u{9fff}' | '\u{ac00}'..='\u{d7af}'
        )
    });
    has_latin && !has_cjk_or_kana_or_hangul
}

/// 翻译超时与熔断参数：
/// - 单本在线词典 6s、单个句子源 12s，整条管线总预算 20s，杜绝多源连续故障累计卡 75 秒；
/// - 某源发生超时或连续 2 次网络/限流/5xx 故障后进入 60s 冷却（正常“词典未收录”不计入故障）。
pub(crate) const DICT_SOURCE_TIMEOUT: Duration = Duration::from_secs(6);
pub(crate) const SENTENCE_SOURCE_TIMEOUT: Duration = Duration::from_secs(12);
pub(crate) const TOTAL_BUDGET: Duration = Duration::from_secs(20);
const FALLBACK_RESERVE: Duration = Duration::from_secs(4);
const MDX_TIMEOUT: Duration = Duration::from_secs(3);
const MIN_ATTEMPT_BUDGET: Duration = Duration::from_millis(400);
const COOLDOWN_DURATION: Duration = Duration::from_secs(60);

#[derive(Default, Clone, Debug)]
struct SourceHealth {
    consecutive_failures: u32,
    cooldown_until: Option<Instant>,
}

static SOURCE_HEALTH: OnceLock<Mutex<HashMap<String, SourceHealth>>> = OnceLock::new();

fn health_map() -> &'static Mutex<HashMap<String, SourceHealth>> {
    SOURCE_HEALTH.get_or_init(|| Mutex::new(HashMap::new()))
}

/// 判断错误是否属于“服务不可用/限流/网络异常”（应计入熔断），
/// 区分于正常的“词典未收录该词条”（不应触发冷却）
pub(crate) fn is_availability_error(err: &str) -> bool {
    let lower = err.to_ascii_lowercase();
    err.contains("请求失败")
        || err.contains("读取响应失败")
        || err.contains("请求超时")
        || err.contains("频繁")
        || err.contains("curl 启动失败")
        || lower.contains("http 429")
        || lower.contains("http 500")
        || lower.contains("http 502")
        || lower.contains("http 503")
        || lower.contains("http 504")
        || lower.contains("timeout")
        || lower.contains("timed out")
}

fn is_in_cooldown(key: &str, now: Instant) -> bool {
    health_map()
        .lock()
        .get(key)
        .and_then(|h| h.cooldown_until)
        .is_some_and(|until| now < until)
}

fn record_success(key: &str) {
    health_map().lock().remove(key);
}

fn record_failure(key: &str, is_timeout: bool, err: &str, now: Instant) {
    if !is_timeout && !is_availability_error(err) {
        return;
    }
    let mut map = health_map().lock();
    let entry = map.entry(key.to_string()).or_default();
    entry.consecutive_failures = entry.consecutive_failures.saturating_add(1);
    if is_timeout || entry.consecutive_failures >= 2 {
        entry.cooldown_until = Some(now + COOLDOWN_DURATION);
    }
}

fn remaining_timeout(deadline: Instant, cap: Duration) -> Option<Duration> {
    let rem = deadline.saturating_duration_since(Instant::now());
    if rem < MIN_ATTEMPT_BUDGET {
        None
    } else {
        Some(rem.min(cap))
    }
}

async fn wait_for_mdx<T>(
    mut task: tokio::task::JoinHandle<T>,
    timeout: Duration,
) -> Option<Result<T, tokio::task::JoinError>> {
    match tokio::time::timeout(timeout, &mut task).await {
        Ok(result) => Some(result),
        Err(_) => {
            task.abort(); // 尚未调度的查词可取消，已开始的阻塞读取在后台自行结束
            None
        }
    }
}

pub async fn translate_text(cfg: &AppConfig, text: &str, to: &str, progress: impl Fn(&str)) -> Result<WordInfo, String> {
    let to = if to == "en" { "en" } else { "zh" };
    run_pipeline(cfg, text, to, progress, |source| async move {
        try_translate(&source, text, cfg, to).await
    }).await
}

async fn run_pipeline<F: std::future::Future<Output = Result<WordInfo, String>>>(
    cfg: &AppConfig,
    text: &str,
    to: &str,
    progress: impl Fn(&str),
    translate: impl Fn(String) -> F,
) -> Result<WordInfo, String> {
    let deadline = Instant::now() + TOTAL_BUDGET;
    let primary_deadline = deadline - FALLBACK_RESERVE;
    let mut errors: Vec<String> = Vec::new();

    // 1. 本地离线 MDX 词典（<1ms）：独立宽松过滤，支持 U.S.A. / 4+ 词搭配 / 专业术语与自定义双向词典
    if !cfg.mdx_dicts.is_empty() && should_try_local_mdx(text) {
        for dict in cfg
            .mdx_dicts
            .iter()
            .filter(|d| d.enabled && !d.path.trim().is_empty())
        {
            let path = dict.path.clone();
            let query = text.to_string();
            let Some(timeout) = remaining_timeout(primary_deadline, MDX_TIMEOUT) else {
                break;
            };
            progress(&dict.name);
            let task = tokio::task::spawn_blocking(move || mdx::lookup_mdx(&path, &query));
            let Some(res) = wait_for_mdx(task, timeout).await else {
                errors.push(format!("[{}] 本地查词超时", dict.name));
                continue;
            };
            match res {
                Ok(Ok(Some(hit))) => {
                    return Ok(WordInfo {
                        word: hit.matched_word,
                        source: "mdx".into(),
                        source_label: Some(dict.name.clone()),
                        senses: vec![hit.plain_text],
                        html: Some(hit.html),
                        ..Default::default()
                    });
                }
                Ok(Ok(None)) => {}
                Ok(Err(e)) => errors.push(format!("[{}] {e}", dict.name)),
                Err(e) => errors.push(format!("[{}] 本地查词异常: {e}", dict.name)),
            }
        }
    }

    // 2. 内置英→中单词词典（有道/剑桥/欧路）：离线缓存优先 + 总超时预算 + 故障源冷却
    if to == "zh" && is_english_dict_candidate(text) {
        for ds in effective_dict_sources(cfg) {
            let mode = normalize_dict_mode(&ds.mode);
            if mode == "off" {
                continue;
            }
            let label = dict_base_label(&ds.id);
            if mode == "offline_first" || mode == "offline_only" {
                if let Some(mut cached) = dict_cache::get(&ds.id, text) {
                    cached.source_label = Some(format!("{label} · 离线缓存"));
                    return Ok(cached);
                }
                if mode == "offline_only" {
                    errors.push(format!("[{label}] 本地离线缓存未命中"));
                    continue;
                }
            }

            let Some(src_impl) = find_source(&ds.id) else {
                continue;
            };
            if !src_impl.supports("auto", to) {
                continue;
            }

            if is_in_cooldown(&ds.id, Instant::now()) {
                errors.push(format!("[{label}] 近期异常，已临时跳过"));
                continue;
            }
            let Some(timeout) = remaining_timeout(primary_deadline, DICT_SOURCE_TIMEOUT) else {
                break;
            };

            progress(label);
            let attempt = tokio::time::timeout(timeout, translate(ds.id.clone()));
            match attempt.await {
                Ok(Ok(mut result)) => {
                    record_success(&ds.id);
                    if result.source_label.is_none() {
                        result.source_label = Some(label.into());
                    }
                    dict_cache::put(&ds.id, text, &result);
                    return Ok(result);
                }
                Ok(Err(e)) => {
                    record_failure(&ds.id, false, &e, Instant::now());
                    errors.push(format!("[{label}] {e}"));
                }
                Err(_) => {
                    record_failure(&ds.id, true, "请求超时", Instant::now());
                    errors.push(format!("[{label}] 请求超时（{:.0}s，已跳过）", timeout.as_secs_f32()));
                }
            }
        }
    }

    // 3. 句子翻译源（及单词词典全未命中时的兜底）：按优先级依次尝试自定义 DeepL / 小牛 / DeepL 免费 → 必应
    let order: Vec<String> = sentence_order(cfg)
        .into_iter()
        .filter(|s| {
            s.starts_with("custom:")
                || find_source(s).is_some_and(|src| src.supports("auto", to))
        })
        .collect();
    if order.is_empty() && errors.is_empty() {
        return Err("没有可用的翻译源：内置源已关闭且未勾选额外源".into());
    }
    let total_sentence = order.len();
    for (idx, src) in order.into_iter().enumerate() {
        let is_last = idx + 1 == total_sentence;
        // 故障源在冷却期直接跳过；但链尾最后兜底源（必应）始终给一次机会
        if !is_last && is_in_cooldown(&src, Instant::now()) {
            let disp = if let Some(cid) = src.strip_prefix("custom:") {
                cfg.custom_deepls
                    .iter()
                    .find(|c| c.id == cid)
                    .map(|c| c.name.as_str())
                    .unwrap_or("自建 DeepL")
            } else {
                src.as_str()
            };
            errors.push(format!("[{disp}] 近期异常，已临时跳过"));
            continue;
        }
        let attempt_deadline = if is_last { deadline } else { primary_deadline };
        let Some(timeout) = remaining_timeout(attempt_deadline, SENTENCE_SOURCE_TIMEOUT) else {
            if !is_last {
                continue;
            }
            errors.push("翻译总耗时已达上限，请检查网络或代理".into());
            break;
        };

        if let Some(cid) = src.strip_prefix("custom:") {
            let Some(item) = cfg.custom_deepls.iter().find(|c| c.id == cid) else {
                continue;
            };
            progress(&item.name);
            let attempt = tokio::time::timeout(
                timeout,
                custom_deepl::translate_with_endpoint(
                    text,
                    to,
                    &item.endpoint,
                    &item.token,
                    &item.name,
                ),
            );
            match attempt.await {
                Ok(Ok(result)) => {
                    record_success(&src);
                    return Ok(result);
                }
                Ok(Err(e)) => {
                    record_failure(&src, false, &e, Instant::now());
                    errors.push(format!("[{}] {e}", item.name));
                }
                Err(_) => {
                    record_failure(&src, true, "请求超时", Instant::now());
                    errors.push(format!(
                        "[{}] 请求超时（{:.0}s，已跳过）",
                        item.name,
                        timeout.as_secs_f32()
                    ));
                }
            }
            continue;
        }
        progress(match src.as_str() {
            "deepl" => "DeepL",
            "niutrans" => "小牛翻译",
            "bing" => "必应翻译",
            _ => &src,
        });
        let attempt = tokio::time::timeout(timeout, translate(src.clone()));
        match attempt.await {
            Ok(Ok(result)) => {
                record_success(&src);
                return Ok(result);
            }
            Ok(Err(e)) => {
                record_failure(&src, false, &e, Instant::now());
                errors.push(format!("[{src}] {e}"));
            }
            Err(_) => {
                record_failure(&src, true, "请求超时", Instant::now());
                errors.push(format!("[{src}] 请求超时（{:.0}s，已跳过）", timeout.as_secs_f32()));
            }
        }
    }
    Err(errors.join("；"))
}

#[cfg(test)]
mod tests {
    use crate::translate::{
        AppConfig, CustomDeeplConfig, DictSourceConfig, MdxDictConfig, NiutransConfig,
    };

    use super::*;

    #[test]
    fn sentence_order_honors_custom_deepl_niutrans_and_priority() {
        let mut cfg = AppConfig::default();
        cfg.sources = vec!["deepl".into()];
        cfg.niutrans = NiutransConfig {
            api_key: "key-123".into(),
            enabled: true,
        };
        cfg.custom_deepls = vec![
            CustomDeeplConfig {
                id: "c1".into(),
                name: "自建主线".into(),
                endpoint: "https://deeplx.example.com/translate".into(),
                token: String::new(),
                enabled: true,
            },
            CustomDeeplConfig {
                id: "c2".into(),
                name: "停用备用".into(),
                endpoint: "https://backup.example.com/translate".into(),
                token: String::new(),
                enabled: false,
            },
        ];
        cfg.sentence_order = vec![
            "custom:c1".into(),
            "niutrans".into(),
            "custom:c2".into(),
            "deepl".into(),
        ];
        assert_eq!(
            sentence_order(&cfg),
            vec!["custom:c1", "niutrans", "deepl", "bing"]
        );
        assert_eq!(
            capable_order(&cfg, "en"),
            vec!["custom:c1", "niutrans", "deepl", "bing"]
        );

        // 小牛未填 Key 时自动跳过
        cfg.niutrans.api_key.clear();
        assert_eq!(sentence_order(&cfg), vec!["custom:c1", "deepl", "bing"]);
    }

    #[test]
    fn dict_sources_precede_sentence_sources() {
        // 默认：有道 → 剑桥 → 欧路 → 必应
        let cfg = AppConfig::default();
        assert_eq!(
            build_order(&cfg),
            vec!["youdao", "cambridge", "eudic", "bing"]
        );
        // 勾了 DeepL：DeepL 排在必应前，必应仍在链尾
        let mut cfg = AppConfig::default();
        cfg.sources = vec!["deepl".into()];
        assert_eq!(
            build_order(&cfg),
            vec!["youdao", "cambridge", "eudic", "deepl", "bing"]
        );
        // 关闭欧路、调高剑桥优先级：顺序立即跟随
        cfg.dict_sources = vec![
            DictSourceConfig {
                id: "cambridge".into(),
                mode: "offline_first".into(),
            },
            DictSourceConfig {
                id: "youdao".into(),
                mode: "online_only".into(),
            },
            DictSourceConfig {
                id: "eudic".into(),
                mode: "off".into(),
            },
        ];
        assert_eq!(
            build_order(&cfg),
            vec!["cambridge", "youdao", "deepl", "bing"]
        );
    }

    #[test]
    fn capable_order_filters_by_supports_and_ready() {
        let mut cfg = AppConfig::default();
        // 默认（未勾 DeepL）：译为英文时所有英→中词典被 supports 过滤，链里只剩必应
        assert_eq!(capable_order(&cfg, "en"), vec!["bing"]);
        // 勾了 DeepL：DeepL 顶到最前，必应兜底；译为中文时词典仍在链首
        cfg.sources = vec!["deepl".into()];
        assert_eq!(capable_order(&cfg, "en"), vec!["deepl", "bing"]);
        assert_eq!(
            capable_order(&cfg, "zh"),
            vec!["youdao", "cambridge", "eudic", "deepl", "bing"]
        );
    }

    #[test]
    fn skips_youdao_for_sentences_but_keeps_words_and_phrases() {
        assert!(!should_skip_youdao_dict("hello"));
        assert!(!should_skip_youdao_dict("machine learning"));
        assert!(!should_skip_youdao_dict("look forward to"));
        assert!(should_skip_youdao_dict("The rain in Spain falls mainly on the plain"));
        assert!(should_skip_youdao_dict("Hello, world!"));
        assert!(should_skip_youdao_dict("今天天气很好"));
        // 非英文短词（日文/韩文/数字）不走英文在线词典
        assert!(is_english_dict_candidate("resilient"));
        assert!(is_english_dict_candidate("look forward to"));
        assert!(!is_english_dict_candidate("こんにちは"));
        assert!(!is_english_dict_candidate("안녕하세요"));
        assert!(!is_english_dict_candidate("12345"));
    }

    #[tokio::test]
    async fn local_mdx_dict_hits_before_online_sources() {
        use mdictlib::MdxBuilder;

        let dir = std::env::temp_dir().join(format!("wp-pipeline-mdx-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let path = dir.join("oxford-mini.mdx");
        let mut builder = MdxBuilder::new();
        builder.header_attribute("Title", "Oxford Test").unwrap();
        builder
            .add_entry("serendipity", "<div class=\"def\">意外发现珍奇事物的本领</div>")
            .unwrap();
        builder
            .add_entry("U.S.A.", "<div class=\"def\">美利坚合众国</div>")
            .unwrap();
        builder
            .add_entry("as a matter of fact", "<div class=\"def\">事实上；其实</div>")
            .unwrap();
        builder.finish(std::fs::File::create(&path).unwrap()).unwrap();

        let mut cfg = AppConfig::default();
        cfg.mdx_dicts = vec![MdxDictConfig {
            id: "mdx-1".into(),
            name: "我的牛津离线".into(),
            path: path.to_string_lossy().to_string(),
            enabled: true,
        }];

        let info = translate_text(&cfg, "serendipity", "zh", |_| {})
            .await
            .expect("本地 MDX 应离线命中");
        assert_eq!(info.source, "mdx");
        assert_eq!(info.source_label.as_deref(), Some("我的牛津离线"));
        assert!(info.html.as_deref().unwrap_or("").contains("意外发现"));
        assert!(info.senses[0].contains("意外发现"));

        // 含句点缩写与 5 词固定搭配也能命中本地 MDX（不被在线词典的严格短词规则拦掉）
        let usa = translate_text(&cfg, "U.S.A.", "zh", |_| {})
            .await
            .expect("U.S.A. 应命中本地 MDX");
        assert_eq!(usa.source, "mdx");
        assert!(usa.senses[0].contains("美利坚"));

        let idiom = translate_text(&cfg, "as a matter of fact", "zh", |_| {})
            .await
            .expect("多词固定搭配应命中本地 MDX");
        assert_eq!(idiom.source, "mdx");
        assert!(idiom.senses[0].contains("事实上"));

        mdx::evict_unused(&[]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test(start_paused = true)]
    async fn slow_local_lookup_stops_waiting_at_mdx_limit() {
        let start = Instant::now();
        let task = tokio::spawn(std::future::pending::<()>());
        assert!(wait_for_mdx(task, MDX_TIMEOUT).await.is_none());
        assert!(start.elapsed() >= MDX_TIMEOUT);
        assert!(start.elapsed() < MDX_TIMEOUT + Duration::from_millis(10));
    }

    #[tokio::test(start_paused = true)]
    async fn slow_dictionaries_leave_time_for_bing() {
        let mut cfg = AppConfig::default();
        cfg.sources = vec!["deepl".into()];
        cfg.dict_sources = default_dict_sources();
        for source in &mut cfg.dict_sources {
            source.mode = "online_only".into();
            record_success(&source.id);
        }
        let calls = &std::cell::RefCell::new(Vec::new());
        let start = Instant::now();
        let stages = std::cell::RefCell::new(Vec::new());
        let result = run_pipeline(&cfg, "example", "zh", |name| stages.borrow_mut().push(name.to_owned()), |source| async move {
            calls.borrow_mut().push(source.to_owned());
            if source != "bing" {
                return std::future::pending().await;
            }
            tokio::time::sleep(Duration::from_secs(3)).await;
            Ok(WordInfo { source: source.into(), ..Default::default() })
        }).await.unwrap();
        for source in &cfg.dict_sources {
            record_success(&source.id);
        }
        assert_eq!(result.source, "bing");
        assert_eq!(calls.borrow().len(), 4);
        assert_eq!(stages.borrow().len(), 4);
        assert_eq!(stages.borrow().last().unwrap(), "必应翻译");
        assert!(!calls.borrow().iter().any(|s| s == "deepl"));
        assert!(start.elapsed() >= TOTAL_BUDGET - FALLBACK_RESERVE);
        assert!(start.elapsed() <= TOTAL_BUDGET);
    }

    #[test]
    fn source_cooldown_trips_on_timeout_and_resets_on_success() {
        let key = "test_cooldown_src";
        let now = Instant::now();
        record_success(key);
        assert!(!is_in_cooldown(key, now));

        // 正常“未收录”不触发冷却
        record_failure(key, false, "剑桥词典未找到该词条", now);
        record_failure(key, false, "剑桥词典未找到该词条", now);
        assert!(!is_in_cooldown(key, now));

        // 连续两次网络异常触发 60s 冷却
        record_failure(key, false, "请求失败: connection refused", now);
        assert!(!is_in_cooldown(key, now));
        record_failure(key, false, "请求失败: connection refused", now);
        assert!(is_in_cooldown(key, now));

        assert!(!is_in_cooldown(key, now + COOLDOWN_DURATION));

        // 成功后立即解除冷却
        record_success(key);
        assert!(!is_in_cooldown(key, now));

        // 单次超时立即触发冷却
        record_failure(key, true, "请求超时", now);
        assert!(is_in_cooldown(key, now));
        record_success(key);
    }

    // 真网络请求：默认忽略，跑法 cargo test -- --ignored
    #[tokio::test]
    #[ignore]
    async fn chinese_input_translates_to_english_via_bing() {
        let cfg = AppConfig::default();
        let info = translate_text(&cfg, "今天天气很好", "en", |_| {})
            .await
            .expect("中译英应有必应结果");
        assert_eq!(info.source, "bing");
        assert!(!info.senses.is_empty());
        println!("en result: {:?}", info.senses);
    }

    // 真网络请求：默认忽略，跑法 cargo test -- --ignored
    #[tokio::test]
    #[ignore]
    async fn default_strategy_falls_back_to_bing() {
        let cfg = AppConfig::default();
        let info = translate_text(&cfg, "The rain in Spain falls mainly on the plain", "zh", |_| {})
            .await
            .expect("整句应有必应兜底结果");
        assert_eq!(info.source, "bing");
    }
}
