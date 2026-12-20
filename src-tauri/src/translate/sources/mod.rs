//! 翻译源集合：trait 能力声明 + 静态注册表 + 各源实现。
//! 加一个翻译源 = 新建一个文件 + 在下面 SOURCES 登记一行（分发、降级链、对比区自动跟上）。

use std::time::Duration;

use parking_lot::Mutex;

use crate::translate::{AppConfig, WordInfo};

/// 网页端免 Key 接口都按浏览器 UA 放行
pub(crate) const WEB_UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15";

/// 解析 Windows 注册表 `ProxyServer` 字符串（如 `127.0.0.1:7890` 或 `http=127.0.0.1:7890;https=127.0.0.1:7890`），
/// 返回适合传给 `reqwest::Proxy::all` 的 URL（默认补 `http://` 协议头）
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn parse_windows_proxy_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    // 分协议格式：优先 https=，其次 http=，最后 socks=
    let chosen = if trimmed.contains('=') {
        let mut https_val = None;
        let mut http_val = None;
        let mut socks_val = None;
        for seg in trimmed.split(';') {
            let Some((k, v)) = seg.split_once('=') else {
                continue;
            };
            let v = v.trim();
            if v.is_empty() {
                continue;
            }
            match k.trim().to_ascii_lowercase().as_str() {
                "https" => https_val = Some(v),
                "http" => http_val = Some(v),
                "socks" | "socks5" => socks_val = Some(v),
                _ => {}
            }
        }
        if let Some(v) = https_val.or(http_val) {
            if v.contains("://") {
                v.to_string()
            } else {
                format!("http://{v}")
            }
        } else if let Some(v) = socks_val {
            if v.contains("://") {
                v.to_string()
            } else {
                format!("socks5://{v}")
            }
        } else {
            return None;
        }
    } else if trimmed.contains("://") {
        trimmed.to_string()
    } else {
        format!("http://{trimmed}")
    };
    Some(chosen)
}

/// 读取当前系统代理配置：Some(url) = 显式代理，None = 直连。
/// Windows 从 HKCU\...\Internet Settings 现读（耗时 <0.05ms），开关 Clash/VPN 后自动感知、无需重启
#[cfg(windows)]
fn current_system_proxy() -> Option<String> {
    use windows::core::PCWSTR;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_CURRENT_USER, KEY_READ,
        REG_DWORD, REG_SZ,
    };

    for var in ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"] {
        if let Ok(v) = std::env::var(var) {
            if let Some(url) = parse_windows_proxy_url(&v) {
                return Some(url);
            }
        }
    }

    let to_wide = |s: &str| -> Vec<u16> { s.encode_utf16().chain(std::iter::once(0)).collect() };
    let subkey = to_wide("Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings");
    let mut hkey = HKEY::default();
    unsafe {
        if RegOpenKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(subkey.as_ptr()),
            0,
            KEY_READ,
            &mut hkey,
        )
        .is_err()
        {
            return None;
        }
        let enable_name = to_wide("ProxyEnable");
        let mut enabled: u32 = 0;
        let mut enabled_len = std::mem::size_of::<u32>() as u32;
        let mut reg_type = REG_DWORD;
        let ok_enable = RegQueryValueExW(
            hkey,
            PCWSTR(enable_name.as_ptr()),
            None,
            Some(&mut reg_type),
            Some(&mut enabled as *mut u32 as *mut u8),
            Some(&mut enabled_len),
        )
        .is_ok();
        if !ok_enable || enabled == 0 {
            let _ = RegCloseKey(hkey);
            return None;
        }
        let server_name = to_wide("ProxyServer");
        let mut buf = [0u16; 512];
        let mut buf_bytes = (buf.len() * std::mem::size_of::<u16>()) as u32;
        let mut srv_type = REG_SZ;
        let ok_srv = RegQueryValueExW(
            hkey,
            PCWSTR(server_name.as_ptr()),
            None,
            Some(&mut srv_type),
            Some(buf.as_mut_ptr() as *mut u8),
            Some(&mut buf_bytes),
        )
        .is_ok();
        let _ = RegCloseKey(hkey);
        if !ok_srv || buf_bytes < 2 {
            return None;
        }
        let units = &buf[..(buf_bytes as usize / 2)];
        let end = units.iter().position(|&u| u == 0).unwrap_or(units.len());
        let raw = String::from_utf16_lossy(&units[..end]);
        parse_windows_proxy_url(&raw)
    }
}

#[cfg(not(windows))]
fn current_system_proxy() -> Option<String> {
    for var in ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"] {
        if let Ok(v) = std::env::var(var) {
            if let Some(url) = parse_windows_proxy_url(&v) {
                return Some(url);
            }
        }
    }
    None
}

fn build_client(proxy_url: Option<&str>) -> reqwest::Client {
    let mut builder = reqwest::Client::builder().timeout(Duration::from_secs(15));
    match proxy_url {
        Some(url) => {
            if let Ok(p) = reqwest::Proxy::all(url) {
                builder = builder.proxy(p);
            }
        }
        None => {
            // Windows 明确关闭系统代理时走 no_proxy，避免沿用 reqwest 内部缓存的旧代理
            #[cfg(windows)]
            {
                builder = builder.no_proxy();
            }
        }
    }
    builder
        .build()
        .unwrap_or_else(|_| reqwest::Client::new())
}

/// 全局共享 HTTP 客户端（按系统代理指纹缓存）：平时复用连接池，代理一开关自动重建，
/// 彻底解决「开机自启早于代理软件 / 中途开关 VPN 后翻译全失败」的问题
pub(crate) fn http() -> reqwest::Client {
    static HTTP: Mutex<Option<(Option<String>, reqwest::Client)>> = Mutex::new(None);
    let proxy = current_system_proxy();
    let mut guard = HTTP.lock();
    if let Some((cached_proxy, client)) = guard.as_ref() {
        if *cached_proxy == proxy {
            return client.clone();
        }
    }
    let client = build_client(proxy.as_deref());
    *guard = Some((proxy, client.clone()));
    client
}

/// trait 方法返回的 boxed future：async fn 进 trait 会带来无法对象化的 opaque future，
/// 手动 Box 保持注册表用 trait 对象（&dyn）遍历分发
pub(crate) type TranslateFut<'a> =
    std::pin::Pin<Box<dyn std::future::Future<Output = Result<WordInfo, String>> + Send + 'a>>;

/// 翻译源能力接口。cfg 按引用传入（API key 不塞构造器，避免配置生命周期问题）
pub(crate) trait TranslateSource: Sync {
    /// 能力声明：是否支持「from → to」（语言代码 "zh" | "en"）。
    /// pipeline 据此统一过滤，方向限制只在源内声明一处（如有道 jsonapi 仅英→中）
    fn supports(&self, from: &str, to: &str) -> bool {
        let _ = (from, to);
        true
    }

    /// 前置条件（密钥等）是否就绪：未就绪的源在逐源尝试时被跳过（自动降级到下一个源）
    fn ready(&self, cfg: &AppConfig) -> bool {
        let _ = cfg;
        true
    }

    /// 执行翻译。返回 boxed future 以保持 trait 对象安全
    fn translate<'a>(
        &'a self,
        text: &'a str,
        to: &'a str,
        cfg: &'a AppConfig,
    ) -> TranslateFut<'a>;
}

/// 静态注册表：编译期已知，数组遍历即实现分发与降级。
/// ID 放元组而非 trait 关联常量：关联常量无法经 trait 对象访问
static SOURCES: &[(&str, &dyn TranslateSource)] = &[
    ("youdao", &youdao_dict::YoudaoDict),
    ("cambridge", &cambridge::CambridgeDict),
    ("eudic", &eudic::EudicDict),
    ("niutrans", &niutrans::Niutrans),
    ("bing", &bing::Bing),
    ("deepl", &deepl::Deepl),
];

/// 按 id 取源实现；未知 id（老配置残留等）返回 None
pub(crate) fn find_source(id: &str) -> Option<&'static dyn TranslateSource> {
    SOURCES.iter().find(|(s, _)| *s == id).map(|(_, v)| *v)
}

pub(crate) mod bing;
pub(crate) mod cambridge;
pub(crate) mod custom_deepl;
pub(crate) mod deepl;
pub(crate) mod eudic;
pub(crate) mod niutrans;
pub(crate) mod youdao_dict;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn registry_contains_all_declared_sources() {
        for id in ["youdao", "cambridge", "eudic", "niutrans", "bing", "deepl"] {
            assert!(find_source(id).is_some(), "注册表缺源: {id}");
        }
        assert!(find_source("nope").is_none());
    }

    #[test]
    fn parses_common_windows_proxy_formats() {
        assert_eq!(
            parse_windows_proxy_url("127.0.0.1:7890"),
            Some("http://127.0.0.1:7890".into())
        );
        assert_eq!(
            parse_windows_proxy_url("http=127.0.0.1:7890;https=127.0.0.1:7891"),
            Some("http://127.0.0.1:7891".into())
        );
        assert_eq!(
            parse_windows_proxy_url("socks=127.0.0.1:1080"),
            Some("socks5://127.0.0.1:1080".into())
        );
        assert_eq!(parse_windows_proxy_url("   "), None);
    }
}
