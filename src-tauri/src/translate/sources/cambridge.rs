//! 剑桥英汉双解词典（在线免 Key）：解析 dictionary.cambridge.org 英汉双解页面，
//! 提取英/美音标、词性、CEFR 等级（A1–C2）、英文释义 + 中文对译以及双语例句。

use super::{TranslateFut, TranslateSource, WEB_UA, http};
use crate::translate::mdx::{decode_basic_entities, strip_html_tags};
use crate::translate::{AppConfig, ExampleItem, WordInfo};

pub(crate) struct CambridgeDict;

impl TranslateSource for CambridgeDict {
    /// 剑桥英汉双解仅用于英→中单词/短语查询
    fn supports(&self, _from: &str, to: &str) -> bool {
        to == "zh"
    }

    fn translate<'a>(
        &'a self,
        text: &'a str,
        _to: &'a str,
        _cfg: &'a AppConfig,
    ) -> TranslateFut<'a> {
        Box::pin(translate_cambridge(text))
    }
}

fn to_slug(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut prev_dash = true;
    for ch in text.trim().chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if matches!(ch, ' ' | '\t' | '-' | '\'' | '’') {
            if !prev_dash {
                out.push('-');
                prev_dash = true;
            }
        }
    }
    while out.ends_with('-') {
        out.pop();
    }
    out
}

async fn translate_cambridge(text: &str) -> Result<WordInfo, String> {
    let slug = to_slug(text);
    if slug.is_empty() {
        return Err("查询词为空".into());
    }
    let url = format!(
        "https://dictionary.cambridge.org/dictionary/english-chinese-simplified/{slug}"
    );
    let resp = http()
        .get(&url)
        .header("user-agent", WEB_UA)
        .header("accept-language", "zh-CN,zh;q=0.9,en;q=0.8")
        .send()
        .await
        .map_err(|e| format!("请求失败: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("剑桥返回 HTTP {}", resp.status().as_u16()));
    }
    let html = resp
        .text()
        .await
        .map_err(|e| format!("读取响应失败: {e}"))?;
    parse_cambridge_html(text, &html)
}

/// 英文完整词性名 → 紧凑中文词典习惯缩写（对齐 SenseList 的 pos 拆分）
fn short_pos(pos: &str) -> String {
    let trimmed = pos.trim();
    match trimmed.to_ascii_lowercase().as_str() {
        "noun" => "n.".into(),
        "verb" => "v.".into(),
        "adjective" => "adj.".into(),
        "adverb" => "adv.".into(),
        "preposition" => "prep.".into(),
        "conjunction" => "conj.".into(),
        "pronoun" => "pron.".into(),
        "interjection" => "int.".into(),
        "determiner" => "det.".into(),
        "phrasal verb" => "phr.v.".into(),
        _ => trimmed.to_string(),
    }
}

/// 提取某标记后直到匹配闭合标签的 innerHTML（按同标签嵌套计数）
fn extract_element_inner<'a>(html: &'a str, tag: &str, start_after_marker: usize) -> Option<(&'a str, usize)> {
    let open_end = html[start_after_marker..].find('>')? + start_after_marker;
    let content_start = open_end + 1;
    let open_pat = format!("<{tag}");
    let close_pat = format!("</{tag}>");
    let mut depth = 1usize;
    let mut pos = content_start;
    while pos < html.len() {
        let next_open = html[pos..].find(&open_pat).map(|i| pos + i);
        let next_close = html[pos..].find(&close_pat).map(|i| pos + i);
        match (next_open, next_close) {
            (_, None) => return None,
            (Some(o), Some(c)) if o < c => {
                // 确认是完整标签名（后接空白或 '>'）
                let ch = html[o + open_pat.len()..].chars().next();
                if matches!(ch, Some(' ' | '\t' | '\r' | '\n' | '>')) {
                    depth += 1;
                }
                pos = o + open_pat.len();
            }
            (_, Some(c)) => {
                depth -= 1;
                if depth == 0 {
                    return Some((&html[content_start..c], c + close_pat.len()));
                }
                pos = c + close_pat.len();
            }
        }
    }
    None
}

fn clean_text(raw: &str) -> String {
    let stripped = strip_html_tags(raw);
    decode_basic_entities(&stripped)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn slice_up_to(s: &str, start: usize, max_bytes: usize) -> &str {
    let mut end = start.saturating_add(max_bytes).min(s.len());
    while end > start && !s.is_char_boundary(end) {
        end -= 1;
    }
    &s[start..end]
}

fn extract_ipa_after(html: &str, region_marker: &str) -> Option<String> {
    let start = html.find(region_marker)?;
    let slice = slice_up_to(html, start, 2500);
    let ipa_pos = slice.find("class=\"ipa")?;
    let (inner, _) = extract_element_inner(slice, "span", ipa_pos)?;
    let ipa = clean_text(inner);
    (!ipa.is_empty()).then_some(ipa)
}

fn find_entry_block(html: &str, from: usize) -> Option<usize> {
    let mut pos = from;
    while let Some(rel) = html[pos..].find("entry-body__el") {
        let idx = pos + rel;
        // 向前看 40 字节内是否处于 class="..." 属性中（兼容 class="pr entry-body__el" 与 class="entry-body__el ..."）
        let back = idx.saturating_sub(40);
        let mut start = back;
        while start < idx && !html.is_char_boundary(start) {
            start += 1;
        }
        if html[start..idx].contains("class=\"") {
            return Some(idx);
        }
        pos = idx + "entry-body__el".len();
    }
    None
}

fn parse_def_blocks(
    block: &str,
    pos: &str,
    senses: &mut Vec<String>,
    en_defs: &mut Vec<String>,
    examples: &mut Vec<ExampleItem>,
    exam_types: &mut Vec<String>,
) {
    let mut dcur = 0usize;
    while let Some(drel) = block[dcur..].find("class=\"def-block ddef_block") {
        let dstart = dcur + drel;
        let Some((def_block, next_d)) = extract_element_inner(block, "div", dstart) else {
            break;
        };
        dcur = next_d;

        // CEFR 等级（A1/A2/B1/B2/C1/C2）
        if let Some(ep) = def_block.find("class=\"epp-xref") {
            if let Some((lvl, _)) = extract_element_inner(def_block, "span", ep) {
                let badge = clean_text(lvl);
                if !badge.is_empty() && !exam_types.contains(&badge) {
                    exam_types.push(badge);
                }
            }
        }

        // 英文释义
        let en_def = def_block
            .find("class=\"def ddef_d")
            .and_then(|i| extract_element_inner(def_block, "div", i))
            .map(|(s, _)| clean_text(s))
            .filter(|s| !s.is_empty());

        // 义项中文对译（排除例句内部的 trans）
        let def_body_slice = def_block
            .find("class=\"def-body ddef_b")
            .map(|i| &def_block[i..])
            .unwrap_or(def_block);
        let before_examp = def_body_slice
            .find("class=\"examp dexamp")
            .map(|i| &def_body_slice[..i])
            .unwrap_or(def_body_slice);
        let zh_trans = before_examp
            .find("class=\"trans dtrans")
            .and_then(|i| extract_element_inner(before_examp, "span", i))
            .map(|(s, _)| clean_text(s))
            .filter(|s| !s.is_empty());

        if let Some(zh) = zh_trans {
            let line = if pos.is_empty() {
                zh
            } else {
                format!("{pos} {zh}")
            };
            if !senses.contains(&line) && senses.len() < 8 {
                senses.push(line);
            }
        } else if let Some(ref en) = en_def {
            let line = if pos.is_empty() {
                en.clone()
            } else {
                format!("{pos} {en}")
            };
            if !senses.contains(&line) && senses.len() < 8 {
                senses.push(line);
            }
        }

        if let Some(en) = en_def {
            if en_defs.len() < 3 && !en_defs.contains(&en) {
                en_defs.push(en);
            }
        }

        // 抽取首条双语例句（最多留 3 条，保持弹窗简洁）
        if examples.len() < 3 {
            if let Some(ex_pos) = def_body_slice.find("class=\"examp dexamp") {
                if let Some((ex_html, _)) = extract_element_inner(def_body_slice, "div", ex_pos) {
                    let eg_en = ex_html
                        .find("class=\"eg deg")
                        .and_then(|i| extract_element_inner(ex_html, "span", i))
                        .map(|(s, _)| clean_text(s))
                        .unwrap_or_default();
                    let eg_zh = ex_html
                        .find("class=\"trans dtrans")
                        .and_then(|i| extract_element_inner(ex_html, "span", i))
                        .map(|(s, _)| clean_text(s))
                        .unwrap_or_default();
                    if !eg_en.is_empty() {
                        examples.push(ExampleItem {
                            en: eg_en,
                            zh: eg_zh,
                        });
                    }
                }
            }
        }
    }
}

/// 纯函数解析剑桥英汉双解 HTML（单测直接覆盖）
pub(crate) fn parse_cambridge_html(query: &str, html: &str) -> Result<WordInfo, String> {
    let q_trimmed = query.trim();
    let is_phrase = q_trimmed.contains(' ');

    // 词头：单词取首个 <span class="hw dhw">；多词短语页（如 look forward to）的 hw dhw 往往只是基词 look，保留用户短语更准确
    let hw_from_html = html
        .find("class=\"hw dhw\"")
        .and_then(|i| extract_element_inner(html, "span", i))
        .map(|(s, _)| clean_text(s))
        .filter(|s| !s.is_empty());
    let headword = match hw_from_html {
        Some(hw) if !is_phrase || hw.contains(' ') => hw,
        _ => q_trimmed.to_string(),
    };

    // 短语页上的音标多为首词（如 look 的 /lʊk/），不误贴给整个短语
    let (ukphone, usphone) = if is_phrase {
        (None, None)
    } else {
        (
            extract_ipa_after(html, "class=\"uk dpron-i"),
            extract_ipa_after(html, "class=\"us dpron-i"),
        )
    };

    // 按 entry-body__el 分块（兼容单词 pr entry-body__el 与短语动词 entry-body__el clrd）
    let mut senses: Vec<String> = Vec::new();
    let mut en_defs: Vec<String> = Vec::new();
    let mut examples: Vec<ExampleItem> = Vec::new();
    let mut exam_types: Vec<String> = Vec::new();

    let mut cursor = 0usize;
    let mut blocks_parsed = 0usize;
    while let Some(block_start) = find_entry_block(html, cursor) {
        let next_block = find_entry_block(html, block_start + "entry-body__el".len())
            .unwrap_or(html.len());
        let block = &html[block_start..next_block];
        cursor = next_block;

        let pos = block
            .find("class=\"pos dpos")
            .and_then(|i| extract_element_inner(block, "span", i))
            .map(|(s, _)| short_pos(&clean_text(s)))
            .unwrap_or_default();

        parse_def_blocks(
            block,
            &pos,
            &mut senses,
            &mut en_defs,
            &mut examples,
            &mut exam_types,
        );

        blocks_parsed += 1;
        if blocks_parsed >= 3 {
            break;
        }
    }

    // 兜底：部分习语/短语页不含 entry-body__el，直接扫描 def-block
    if senses.is_empty() && html.contains("class=\"def-block ddef_block") {
        parse_def_blocks(
            html,
            "",
            &mut senses,
            &mut en_defs,
            &mut examples,
            &mut exam_types,
        );
    }

    if senses.is_empty() {
        return Err("剑桥词典未找到该词条".into());
    }

    Ok(WordInfo {
        word: headword,
        source: "cambridge".into(),
        source_label: Some("剑桥双解".into()),
        usphone,
        ukphone,
        senses,
        en_defs,
        examples,
        exam_types,
        ..Default::default()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_cambridge_bilingual_entry_html() {
        let sample = r#"
        <div class="pr entry-body__el">
          <div class="pos-header dpos-h">
            <span class="hw dhw">resilient</span>
            <span class="pos dpos">adjective</span>
            <span class="uk dpron-i "><span class="pron dpron">/<span class="ipa dipa">rɪˈzɪl.i.ənt</span>/</span></span>
            <span class="us dpron-i "><span class="pron dpron">/<span class="ipa dipa">rɪˈzɪl.jənt</span>/</span></span>
          </div>
          <div class="def-block ddef_block ">
            <div class="ddef_h">
              <span class="epp-xref dxref C2">C2</span>
              <div class="def ddef_d db">able to <a>quickly</a> return to its usual shape</div>
            </div>
            <div class="def-body ddef_b">
              <span class="trans dtrans dtrans-se break-cj" lang="zh-Hans">有弹性的；适应性强的</span>
              <div class="examp dexamp">
                <span class="eg deg">This rubber ball is very resilient.</span>
                <span class="trans dtrans dtrans-se hdb" lang="zh-Hans">这种橡胶球很有弹性。</span>
              </div>
            </div>
          </div>
        </div>
        "#;

        let info = parse_cambridge_html("resilient", sample).expect("应解析剑桥词条");
        assert_eq!(info.word, "resilient");
        assert_eq!(info.source, "cambridge");
        assert_eq!(info.ukphone.as_deref(), Some("rɪˈzɪl.i.ənt"));
        assert_eq!(info.usphone.as_deref(), Some("rɪˈzɪl.jənt"));
        assert_eq!(info.exam_types, vec!["C2"]);
        assert_eq!(info.senses, vec!["adj. 有弹性的；适应性强的"]);
        assert_eq!(
            info.en_defs,
            vec!["able to quickly return to its usual shape"]
        );
        assert_eq!(info.examples.len(), 1);
        assert_eq!(info.examples[0].zh, "这种橡胶球很有弹性。");

        // 短语动词页：class="entry-body__el clrd"（不带 pr 前缀）与 slug 清洗
        assert_eq!(to_slug("don't"), "don-t");
        assert_eq!(to_slug("look forward to"), "look-forward-to");
        assert_eq!(to_slug("a/b"), "ab");
        let phrase_html = r#"
        <div class="entry-body__el clrd js-share-holder">
          <div class="pv-block">
            <span class="hw dhw">look forward to</span>
            <span class="pos dpos">phrasal verb</span>
            <div class="def-block ddef_block">
              <div class="def ddef_d">to feel pleased and excited about something</div>
              <div class="def-body ddef_b">
                <span class="trans dtrans">期待，盼望</span>
              </div>
            </div>
          </div>
        </div>
        "#;
        let pv = parse_cambridge_html("look forward to", phrase_html).expect("短语动词页应解析成功");
        assert_eq!(pv.senses, vec!["phr.v. 期待，盼望"]);
    }

    // 真网络请求：默认忽略，跑法 cargo test -- --ignored cambridge --nocapture
    #[tokio::test]
    #[ignore]
    async fn cambridge_live_lookup_returns_bilingual_entry() {
        let info = translate_cambridge("resilient")
            .await
            .expect("剑桥在线词典应返回词条");
        println!("cambridge live (word): {info:?}");
        assert_eq!(info.source, "cambridge");
        assert!(!info.senses.is_empty());
        assert!(!info.en_defs.is_empty());

        let phrase = translate_cambridge("look forward to")
            .await
            .expect("剑桥在线词典应返回短语动词词条");
        println!("cambridge live (phrase): {phrase:?}");
        assert!(!phrase.senses.is_empty());
    }
}
