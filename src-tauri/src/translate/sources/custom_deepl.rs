//! 自定义自建 DeepL / DeepLX 端点：
//! - 兼容标准 DeepLX：`POST /translate`，JSON `{"text":"...","source_lang":"auto","target_lang":"ZH"|"EN"}`，可选 `Authorization: Bearer <token>`；
//! - 兼容官方 DeepL API 及 DeepLX v2 路由（路径以 `/v2/translate` 结尾）：JSON `{"text":["..."],"target_lang":"ZH"|"EN-US"}`，可选 `Authorization: DeepL-Auth-Key <token>`；
//! - 指向 `localhost / 127.0.0.1 / [::1]` 的本地服务自动绕过系统代理，避免开着 Clash/VPN 时本地 DeepLX 连不上。

use std::net::IpAddr;
use std::sync::OnceLock;
use std::time::Duration;

use super::http;
use crate::translate::WordInfo;

fn direct_http() -> &'static reqwest::Client {
    static DIRECT: OnceLock<reqwest::Client> = OnceLock::new();
    DIRECT.get_or_init(|| {
        reqwest::Client::builder()
            .timeout(Duration::from_secs(15))
            .no_proxy()
            .build()
            .unwrap_or_else(|_| http())
    })
}

fn is_v2_endpoint(endpoint: &str) -> bool {
    let without_query = endpoint.split('?').next().unwrap_or(endpoint);
    let trimmed = without_query.trim_end_matches('/').to_ascii_lowercase();
    trimmed.ends_with("/v2/translate")
}

/// 本机环回与常见局域网自建（NAS / Docker / `.local`）自动绕过系统代理直连
fn is_local_or_lan_endpoint(endpoint: &str) -> bool {
    let lower = endpoint.trim().to_ascii_lowercase();
    let rest = lower
        .strip_prefix("http://")
        .or_else(|| lower.strip_prefix("https://"))
        .unwrap_or(&lower);
    let host_port = rest.split('/').next().unwrap_or(rest);
    let host = if let Some(h) = host_port.strip_prefix('[') {
        h.split(']').next().unwrap_or("")
    } else {
        host_port.split(':').next().unwrap_or("")
    };
    if host == "localhost" || host.ends_with(".local") {
        return true;
    }
    match host.parse::<IpAddr>() {
        Ok(IpAddr::V4(ip)) => ip.is_loopback() || ip.is_private() || ip.is_link_local(),
        Ok(IpAddr::V6(ip)) => ip.is_loopback(),
        Err(_) => false,
    }
}

fn build_auth_header(token: &str, v2: bool) -> Option<String> {
    let t = token.trim();
    if t.is_empty() {
        return None;
    }
    let lower = t.to_ascii_lowercase();
    if lower.starts_with("bearer ") || lower.starts_with("deepl-auth-key ") {
        Some(t.to_string())
    } else if v2 {
        Some(format!("DeepL-Auth-Key {t}"))
    } else {
        Some(format!("Bearer {t}"))
    }
}

pub(crate) fn validate_endpoint(endpoint: &str) -> Result<String, String> {
    let url = endpoint.trim();
    if url.is_empty() {
        return Err("请填写接口地址（URL）".into());
    }
    let lower = url.to_ascii_lowercase();
    if !lower.starts_with("http://") && !lower.starts_with("https://") {
        return Err("接口地址需以 http:// 或 https:// 开头".into());
    }
    Ok(url.to_string())
}

/// 统一解析 DeepLX（`{ code, data, alternatives }`）与官方 DeepL v2（`{ translations: [{ text }] }`）响应
pub(crate) fn parse_custom_deepl_response(
    text: &str,
    label: &str,
    status: u16,
    json: &serde_json::Value,
) -> Result<WordInfo, String> {
    // 先检查 DeepLX 显式非 200 code
    if let Some(code) = json["code"].as_i64() {
        if code != 200 {
            let msg = json["message"]
                .as_str()
                .or_else(|| json["msg"].as_str())
                .unwrap_or("接口返回异常");
            return Err(format!("HTTP {status} / code {code}: {msg}"));
        }
    }

    // 1. DeepLX 格式：{ code: 200, data: "译文" }
    let deeplx_data = json["data"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    // 2. 官方 DeepL / DeepLX v2 格式：{ translations: [{ text: "译文" }] }
    let v2_text = json["translations"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|item| item["text"].as_str().map(str::trim))
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
                .join("\n")
        })
        .filter(|s| !s.is_empty());

    // 3. 备选 alternatives[0]
    let alt_text = json["alternatives"]
        .as_array()
        .and_then(|arr| arr.first())
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let translated = deeplx_data
        .map(str::to_string)
        .or(v2_text)
        .or_else(|| alt_text.map(str::to_string));

    let Some(sense) = translated else {
        let msg = json["message"]
            .as_str()
            .or_else(|| json["msg"].as_str())
            .or_else(|| json["error"].as_str())
            .unwrap_or_default();
        if msg.contains("/translate") {
            return Err(format!(
                "端点返回欢迎页（{msg}），请在地址末尾补上 /translate"
            ));
        }
        if !msg.is_empty() {
            return Err(format!("HTTP {status}: {msg}"));
        }
        return Err(format!("接口未返回有效译文（HTTP {status}）"));
    };

    Ok(WordInfo {
        word: text.to_string(),
        source: "custom_deepl".into(),
        source_label: Some(label.to_string()),
        senses: vec![sense],
        ..Default::default()
    })
}

/// 执行自定义 DeepL / DeepLX 翻译（管线与设置页「测试连接」共用）
pub(crate) async fn translate_with_endpoint(
    text: &str,
    to: &str,
    endpoint: &str,
    token: &str,
    label: &str,
) -> Result<WordInfo, String> {
    let url = validate_endpoint(endpoint)?;
    let v2 = is_v2_endpoint(&url);

    let payload = if v2 {
        let target = if to == "en" { "EN-US" } else { "ZH" };
        serde_json::json!({
            "text": [text],
            "target_lang": target,
        })
    } else {
        let target = if to == "en" { "EN" } else { "ZH" };
        serde_json::json!({
            "text": text,
            "source_lang": "auto",
            "target_lang": target,
        })
    };

    let client = if is_local_or_lan_endpoint(&url) {
        direct_http().clone()
    } else {
        http()
    };

    let mut req = client
        .post(&url)
        .header("content-type", "application/json")
        .json(&payload);
    if let Some(auth) = build_auth_header(token, v2) {
        req = req.header("authorization", auth);
    }

    let resp = req.send().await.map_err(|e| format!("请求失败: {e}"))?;
    let status = resp.status().as_u16();
    let raw = resp
        .text()
        .await
        .map_err(|e| format!("读取响应失败: {e}"))?;
    let json: serde_json::Value = serde_json::from_str(&raw).map_err(|e| {
        let preview: String = raw.chars().take(120).collect();
        format!("响应非有效 JSON（HTTP {status}）: {e}（{preview}）")
    })?;
    if status >= 400 {
        let msg = json["message"]
            .as_str()
            .or_else(|| json["msg"].as_str())
            .or_else(|| json["error"].as_str())
            .unwrap_or("请求被拒绝");
        return Err(format!("HTTP {status}: {msg}"));
    }
    parse_custom_deepl_response(text, label, status, &json)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_v2_and_loopback_and_auth_headers() {
        assert!(is_v2_endpoint("https://api-free.deepl.com/v2/translate"));
        assert!(is_v2_endpoint("http://127.0.0.1:1188/v2/translate?foo=1"));
        assert!(!is_v2_endpoint("http://127.0.0.1:1188/translate"));

        assert!(is_local_or_lan_endpoint("http://127.0.0.1:1188/translate"));
        assert!(is_local_or_lan_endpoint("http://localhost:1188/translate"));
        assert!(is_local_or_lan_endpoint("http://[::1]:1188/translate"));
        assert!(is_local_or_lan_endpoint("http://192.168.1.50:1188/translate"));
        assert!(is_local_or_lan_endpoint("http://10.0.0.8:1188/translate"));
        assert!(is_local_or_lan_endpoint("http://nas.local:1188/translate"));
        assert!(!is_local_or_lan_endpoint("https://deeplx.example.com/translate"));

        assert_eq!(
            build_auth_header("secret", false).as_deref(),
            Some("Bearer secret")
        );
        assert_eq!(
            build_auth_header("secret", true).as_deref(),
            Some("DeepL-Auth-Key secret")
        );
        assert_eq!(
            build_auth_header("Bearer custom", true).as_deref(),
            Some("Bearer custom")
        );
        assert_eq!(build_auth_header("  ", false), None);
    }

    #[test]
    fn parses_deeplx_and_official_v2_payloads() {
        let deeplx = serde_json::json!({
            "code": 200,
            "data": "你好世界",
            "source_lang": "EN",
            "target_lang": "ZH"
        });
        let r1 = parse_custom_deepl_response("Hello world", "我的 DeepLX", 200, &deeplx)
            .expect("应解析 DeepLX 响应");
        assert_eq!(r1.source, "custom_deepl");
        assert_eq!(r1.source_label.as_deref(), Some("我的 DeepLX"));
        assert_eq!(r1.senses, vec!["你好世界"]);

        let v2 = serde_json::json!({
            "translations": [
                { "detected_source_language": "EN", "text": "Hello in v2" }
            ]
        });
        let r2 = parse_custom_deepl_response("你好", "DeepL API", 200, &v2)
            .expect("应解析 v2 响应");
        assert_eq!(r2.senses, vec!["Hello in v2"]);

        let welcome = serde_json::json!({
            "code": 200,
            "message": "DeepL Free API, Go to /translate with POST."
        });
        let err = parse_custom_deepl_response("Hi", "Test", 200, &welcome)
            .expect_err("欢迎页应提示补 /translate");
        assert!(err.contains("/translate"));
    }

    #[tokio::test]
    async fn loopback_deeplx_end_to_end_sends_bearer_and_parses_data() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut buf = vec![0u8; 4096];
            let n = sock.read(&mut buf).await.unwrap();
            let req_text = String::from_utf8_lossy(&buf[..n]).to_string();
            assert!(req_text.contains("POST /translate "));
            assert!(
                req_text
                    .to_ascii_lowercase()
                    .contains("authorization: bearer my-secret")
            );
            assert!(req_text.contains("\"target_lang\":\"ZH\""));
            let body = r#"{"code":200,"data":"你好，自建 DeepLX"}"#;
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            sock.write_all(resp.as_bytes()).await.unwrap();
        });

        let url = format!("http://{addr}/translate");
        let info = translate_with_endpoint("Hello DeepLX", "zh", &url, "my-secret", "本机 DeepLX")
            .await
            .expect("本机环回 DeepLX 应直连成功");
        server.await.unwrap();
        assert_eq!(info.source, "custom_deepl");
        assert_eq!(info.source_label.as_deref(), Some("本机 DeepLX"));
        assert_eq!(info.senses, vec!["你好，自建 DeepLX"]);
    }
}
