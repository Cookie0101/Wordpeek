//! 小牛翻译（NiuTrans）：支持英↔中及多语种自动检测，适合整句、长段落与中译英。
//! 官方接口：POST https://api.niutrans.com/NiuTransServer/translation（form-urlencoded 自动转码，无 URL 长度限制）。

use super::{TranslateFut, TranslateSource, http};
use crate::translate::{AppConfig, WordInfo};

const ENDPOINT: &str = "https://api.niutrans.com/NiuTransServer/translation";

pub(crate) struct Niutrans;

impl TranslateSource for Niutrans {
    fn ready(&self, cfg: &AppConfig) -> bool {
        cfg.niutrans.enabled && !cfg.niutrans.api_key.trim().is_empty()
    }

    fn translate<'a>(
        &'a self,
        text: &'a str,
        to: &'a str,
        cfg: &'a AppConfig,
    ) -> TranslateFut<'a> {
        let key = cfg.niutrans.api_key.trim().to_string();
        Box::pin(async move { translate_with_key(text, to, &key).await })
    }
}

pub(crate) fn niutrans_target(to: &str) -> &'static str {
    if to == "en" { "en" } else { "zh" }
}

fn friendly_error_hint(code: &str, msg: &str) -> String {
    let hint = match code {
        "10001" => "输入文本为空",
        "10003" | "13008" => "请求过于频繁，请稍后再试",
        "13001" => "字符额度或余额不足",
        "13002" => "API Key 无效或未填写",
        "13003" => "内容触发平台安全过滤",
        "13007" => "不支持该语言方向",
        _ => "",
    };
    if hint.is_empty() {
        if msg.is_empty() {
            format!("小牛翻译返回错误码 {code}")
        } else {
            format!("小牛翻译错误({code}): {msg}")
        }
    } else if msg.is_empty() {
        format!("小牛翻译：{hint}（{code}）")
    } else {
        format!("小牛翻译：{hint}（{code}: {msg}）")
    }
}

pub(crate) fn parse_niutrans_response(
    text: &str,
    resp: &serde_json::Value,
) -> Result<WordInfo, String> {
    if let Some(code) = resp["error_code"]
        .as_str()
        .map(str::trim)
        .filter(|c| !c.is_empty())
    {
        let msg = resp["error_msg"].as_str().unwrap_or_default().trim();
        return Err(friendly_error_hint(code, msg));
    }
    if let Some(code_num) = resp["error_code"].as_i64() {
        let msg = resp["error_msg"].as_str().unwrap_or_default().trim();
        return Err(friendly_error_hint(&code_num.to_string(), msg));
    }

    let tgt = resp["tgt_text"]
        .as_str()
        .unwrap_or_default()
        .trim()
        .to_string();
    if tgt.is_empty() {
        return Err("小牛翻译未返回译文".into());
    }

    Ok(WordInfo {
        word: text.to_string(),
        source: "niutrans".into(),
        source_label: Some("小牛翻译".into()),
        senses: vec![tgt],
        ..Default::default()
    })
}

/// 供管线与设置页「测试连接」共用
pub(crate) async fn translate_with_key(
    text: &str,
    to: &str,
    api_key: &str,
) -> Result<WordInfo, String> {
    let key = api_key.trim();
    if key.is_empty() {
        return Err("未填写小牛翻译 API Key".into());
    }
    let resp = http()
        .post(ENDPOINT)
        .form(&[
            ("from", "auto"),
            ("to", niutrans_target(to)),
            ("apikey", key),
            ("src_text", text),
        ])
        .send()
        .await
        .map_err(|e| format!("请求失败: {e}"))?;

    let status = resp.status();
    let raw = resp
        .text()
        .await
        .map_err(|e| format!("读取响应失败: {e}"))?;
    let json: serde_json::Value = serde_json::from_str(&raw)
        .map_err(|e| format!("响应解析失败(HTTP {}): {e}", status.as_u16()))?;
    parse_niutrans_response(text, &json)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_target_lang() {
        assert_eq!(niutrans_target("zh"), "zh");
        assert_eq!(niutrans_target("en"), "en");
        assert_eq!(niutrans_target("other"), "zh");
    }

    #[test]
    fn parses_success_and_error_json() {
        let ok = serde_json::json!({
            "from": "en",
            "to": "zh",
            "tgt_text": "你好，小牛翻译"
        });
        let info = parse_niutrans_response("Hello, Niutrans", &ok).expect("应解析成功");
        assert_eq!(info.source, "niutrans");
        assert_eq!(info.source_label.as_deref(), Some("小牛翻译"));
        assert_eq!(info.senses, vec!["你好，小牛翻译"]);

        let err = serde_json::json!({
            "error_code": "13002",
            "error_msg": "apikey is invalid"
        });
        let msg = parse_niutrans_response("Hello", &err).expect_err("应返回友好错误");
        assert!(msg.contains("API Key"));
        assert!(msg.contains("13002"));
    }
}
