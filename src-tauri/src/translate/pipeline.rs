//! 翻译管线：
//! - 英文单词/短语（英→中）：先查本地离线 `.mdx` 词典（<1ms），再按用户配置顺序与模式查询在线/缓存词典（有道/剑桥/欧路），均未命中则降级到句子翻译源；
//! - 整句/长段/中→英：直接走句子主源（DeepL 可选 + 必应兜底），避免单词词典无效等待。
//! 能力过滤（supports）与就绪过滤（ready）统一在这里落地，源内不再散落方向判断。

use std::collections::HashSet;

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
/// 翻译核心：按顺序逐源尝试，首个成功即返回、全失败才报错；to: "zh" | "en"。
pub(crate) const SOURCE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(15);

pub async fn translate_text(cfg: &AppConfig, text: &str, to: &str) -> Result<WordInfo, String> {
    let to = if to == "en" { "en" } else { "zh" };
    let mut errors: Vec<String> = Vec::new();

    // 1. 短词/短语（译向中文）：先查本地离线 MDX（<1ms，兼容英汉/日汉等自定义词典）
    if to == "zh" && !should_skip_youdao_dict(text) {
        for dict in cfg
            .mdx_dicts
            .iter()
            .filter(|d| d.enabled && !d.path.trim().is_empty())
        {
            let path = dict.path.clone();
            let query = text.to_string();
            let res = tokio::task::spawn_blocking(move || mdx::lookup_mdx(&path, &query)).await;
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

        // 内置英→中词典（有道/剑桥/欧路）仅对英文单词/短语触发，日/韩文与纯数字直接跳过
        if is_english_dict_candidate(text) {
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

                let attempt = tokio::time::timeout(SOURCE_TIMEOUT, try_translate(&ds.id, text, cfg, to));
                match attempt.await {
                    Ok(Ok(mut result)) => {
                        if result.source_label.is_none() {
                            result.source_label = Some(label.into());
                        }
                        dict_cache::put(&ds.id, text, &result);
                        return Ok(result);
                    }
                    Ok(Err(e)) => errors.push(format!("[{label}] {e}")),
                    Err(_) => {
                        errors.push(format!("[{label}] 请求超时（{:#?}，已跳过）", SOURCE_TIMEOUT));
                    }
                }
            }
        }
    }

    // 2. 句子翻译源（及单词词典全未命中时的兜底）：按优先级依次尝试自定义 DeepL / 小牛 / DeepL 免费 → 必应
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
    for src in order {
        if let Some(cid) = src.strip_prefix("custom:") {
            let Some(item) = cfg.custom_deepls.iter().find(|c| c.id == cid) else {
                continue;
            };
            let attempt = tokio::time::timeout(
                SOURCE_TIMEOUT,
                custom_deepl::translate_with_endpoint(
                    text,
                    to,
                    &item.endpoint,
                    &item.token,
                    &item.name,
                ),
            );
            match attempt.await {
                Ok(Ok(result)) => return Ok(result),
                Ok(Err(e)) => errors.push(format!("[{}] {e}", item.name)),
                Err(_) => errors.push(format!(
                    "[{}] 请求超时（{:#?}，已跳过）",
                    item.name, SOURCE_TIMEOUT
                )),
            }
            continue;
        }
        let attempt = tokio::time::timeout(SOURCE_TIMEOUT, try_translate(&src, text, cfg, to));
        match attempt.await {
            Ok(Ok(result)) => return Ok(result),
            Ok(Err(e)) => {
                errors.push(format!("[{src}] {e}"));
            }
            Err(_) => {
                errors.push(format!("[{src}] 请求超时（{:#?}，已跳过）", SOURCE_TIMEOUT));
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
        builder.finish(std::fs::File::create(&path).unwrap()).unwrap();

        let mut cfg = AppConfig::default();
        cfg.mdx_dicts = vec![MdxDictConfig {
            id: "mdx-1".into(),
            name: "我的牛津离线".into(),
            path: path.to_string_lossy().to_string(),
            enabled: true,
        }];

        let info = translate_text(&cfg, "serendipity", "zh")
            .await
            .expect("本地 MDX 应离线命中");
        assert_eq!(info.source, "mdx");
        assert_eq!(info.source_label.as_deref(), Some("我的牛津离线"));
        assert!(info.html.as_deref().unwrap_or("").contains("意外发现"));
        assert!(info.senses[0].contains("意外发现"));

        mdx::evict_unused(&[]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    // 真网络请求：默认忽略，跑法 cargo test -- --ignored
    #[tokio::test]
    #[ignore]
    async fn chinese_input_translates_to_english_via_bing() {
        let cfg = AppConfig::default();
        let info = translate_text(&cfg, "今天天气很好", "en")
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
        let info = translate_text(&cfg, "The rain in Spain falls mainly on the plain", "zh")
            .await
            .expect("整句应有必应兜底结果");
        assert_eq!(info.source, "bing");
    }
}
