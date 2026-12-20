//! 欧路词典（在线免 Key）：
//! 1. 主路径查 `dict.eudic.net/dicts/prefix/<word>`（纯 JSON，无网页图片混淆、速度快）
//! 2. 并发补查 `dict.eudic.net/dicts/en/<word>`（仅提取英/美音标与近义词，超时 3s 静默降级不拖慢）

use std::time::Duration;

use super::{TranslateFut, TranslateSource, WEB_UA, http};
use crate::translate::mdx::strip_html_tags;
use crate::translate::{AppConfig, SynoGroup, WordInfo};

pub(crate) struct EudicDict;

impl TranslateSource for EudicDict {
    /// 欧路词典主用于英→中单词/短语查询
    fn supports(&self, _from: &str, to: &str) -> bool {
        to == "zh"
    }

    fn translate<'a>(
        &'a self,
        text: &'a str,
        _to: &'a str,
        _cfg: &'a AppConfig,
    ) -> TranslateFut<'a> {
        Box::pin(translate_eudic(text))
    }
}

fn percent_encode_path(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.trim().as_bytes() {
        match *b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*b as char);
            }
            _ => {
                out.push_str(&format!("%{:02X}", b));
            }
        }
    }
    out
}

async fn fetch_prefix(encoded: &str) -> Result<serde_json::Value, String> {
    let url = format!("https://dict.eudic.net/dicts/prefix/{encoded}");
    http()
        .get(&url)
        .header("user-agent", WEB_UA)
        .send()
        .await
        .map_err(|e| format!("欧路请求失败: {e}"))?
        .json::<serde_json::Value>()
        .await
        .map_err(|e| format!("欧路响应解析失败: {e}"))
}

async fn fetch_page_html(encoded: &str) -> Option<String> {
    let url = format!("https://dict.eudic.net/dicts/en/{encoded}");
    let fut = async move {
        let resp = http()
            .get(&url)
            .header("user-agent", WEB_UA)
            .timeout(Duration::from_secs(3))
            .send()
            .await
            .ok()?;
        if !resp.status().is_success() {
            return None;
        }
        resp.text().await.ok()
    };
    tokio::time::timeout(Duration::from_secs(3), fut)
        .await
        .ok()
        .flatten()
}

async fn translate_eudic(text: &str) -> Result<WordInfo, String> {
    let q = text.trim();
    if q.is_empty() {
        return Err("查询词为空".into());
    }
    let encoded = percent_encode_path(q);
    let (prefix_res, page_html) = tokio::join!(fetch_prefix(&encoded), fetch_page_html(&encoded));
    let prefix_json = prefix_res?;
    let mut info = parse_eudic_prefix_json(q, &prefix_json)?;
    if let Some(html) = page_html {
        let (uk, us, synos) = parse_eudic_page_extras(&html);
        info.ukphone = uk;
        info.usphone = us;
        info.synos = synos;
    }
    Ok(info)
}

/// 解析 `/dicts/prefix/` JSON：寻找大小写无关精确匹配的词条，拆分多条词性释义
pub(crate) fn parse_eudic_prefix_json(
    query: &str,
    json: &serde_json::Value,
) -> Result<WordInfo, String> {
    let arr = json.as_array().ok_or("欧路词典返回格式异常")?;
    let q_lower = query.trim().to_lowercase();
    let hit = arr
        .iter()
        .find(|item| {
            item["value"]
                .as_str()
                .is_some_and(|v| v.trim().to_lowercase() == q_lower)
                && item["label"]
                    .as_str()
                    .is_some_and(|l| !l.trim().is_empty())
        })
        .ok_or("欧路词典未找到该词条")?;

    let word = hit["value"].as_str().unwrap_or(query).trim().to_string();
    let label = hit["label"].as_str().unwrap_or_default().trim();
    // 欧路 prefix 常见格式： "n. 苹果；[俚]家伙" 或 "vt. 接受 vi. 同意"
    let senses: Vec<String> = label
        .split(['\n', '\r'])
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect();
    if senses.is_empty() {
        return Err("欧路词典未找到释义".into());
    }

    Ok(WordInfo {
        word,
        source: "eudic".into(),
        source_label: Some("欧路词典".into()),
        senses,
        ..Default::default()
    })
}

/// 从欧路网页版提取音标（`class="Phonitic"`）与近义词（`ExpSYNchild`），失败不影响主释义
pub(crate) fn parse_eudic_page_extras(
    html: &str,
) -> (Option<String>, Option<String>, Vec<SynoGroup>) {
    let mut phones: Vec<String> = Vec::new();
    let mut cur = 0usize;
    while let Some(rel) = html[cur..].find("class=\"Phonitic\"") {
        let start = cur + rel;
        let Some(gt) = html[start..].find('>') else {
            break;
        };
        let after = start + gt + 1;
        let Some(end) = html[after..].find("</span>") else {
            break;
        };
        let raw = strip_html_tags(&html[after..after + end]);
        let clean = raw.trim().trim_matches('/').trim().to_string();
        if !clean.is_empty() {
            phones.push(clean);
        }
        cur = after + end + 7;
        if phones.len() >= 2 {
            break;
        }
    }
    let uk = phones.first().cloned();
    let us = phones.get(1).cloned().or_else(|| uk.clone());

    let mut synos = Vec::new();
    if let Some(syn_start) = html.find("id=\"ExpSYNchild\"") {
        let mut slice_end = syn_start.saturating_add(3000).min(html.len());
        while slice_end > syn_start && !html.is_char_boundary(slice_end) {
            slice_end -= 1;
        }
        let slice = &html[syn_start..slice_end];
        // 只取「近义词」区块（到反义词/联想词之前）
        let end = slice
            .find("<h5>反义词")
            .or_else(|| slice.find("<h5>联想词"))
            .unwrap_or(slice.len());
        let syn_sec = &slice[..end];
        if syn_sec.contains("近义词") {
            let mut words = Vec::new();
            let mut sc = 0usize;
            while let Some(r) = syn_sec[sc..].find("href=\"/dicts/en/") {
                let s = sc + r;
                let Some(gt) = syn_sec[s..].find('>') else {
                    break;
                };
                let a = s + gt + 1;
                let Some(e) = syn_sec[a..].find("</a>") else {
                    break;
                };
                let w = strip_html_tags(&syn_sec[a..a + e]).trim().to_string();
                if !w.is_empty() && !words.contains(&w) {
                    words.push(w);
                }
                sc = a + e + 4;
                if words.len() >= 8 {
                    break;
                }
            }
            if !words.is_empty() {
                synos.push(SynoGroup {
                    pos: String::new(),
                    tran: String::new(),
                    words,
                });
            }
        }
    }

    (uk, us, synos)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_eudic_prefix_and_page_extras() {
        let json: serde_json::Value = serde_json::json!([
            {"label": "adj. 适应力强的；有弹力的", "value": "resilient"},
            {"label": "", "value": "Resilient asphalt"}
        ]);
        let info = parse_eudic_prefix_json("Resilient", &json).expect("应命中精确词条");
        assert_eq!(info.word, "resilient");
        assert_eq!(info.source, "eudic");
        assert_eq!(info.senses, vec!["adj. 适应力强的；有弹力的"]);

        let html = r#"
            <span class="Phonitic">/rɪ'zɪliənt/</span>
            <span class="Phonitic">/rɪ'zɪljənt/</span>
            <div id="ExpSYNchild"><h5>近义词</h5><a href="/dicts/en/spirited">spirited</a>, <a href="/dicts/en/elastic">elastic</a><h5>反义词</h5><a href="/dicts/en/inelastic">inelastic</a></div>
        "#;
        let (uk, us, synos) = parse_eudic_page_extras(html);
        assert_eq!(uk.as_deref(), Some("rɪ'zɪliənt"));
        assert_eq!(us.as_deref(), Some("rɪ'zɪljənt"));
        assert_eq!(synos.len(), 1);
        assert_eq!(synos[0].words, vec!["spirited", "elastic"]);
    }

    // 真网络请求：默认忽略，跑法 cargo test -- --ignored eudic --nocapture
    #[tokio::test]
    #[ignore]
    async fn eudic_live_lookup_returns_entry() {
        let info = translate_eudic("resilient")
            .await
            .expect("欧路在线词典应返回词条");
        println!("eudic live: {info:?}");
        assert_eq!(info.source, "eudic");
        assert!(!info.senses.is_empty());
    }
}
