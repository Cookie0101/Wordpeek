//! 外观配色与窗口背景配置：持久化校验、安全图片缩放编码、事件广播。
//! 仅作用于常规有内容窗口（main / input / settings），透明浮层窗（icon / screenshot / hud）严格忽略。

use base64::Engine;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_dialog::DialogExt;

use crate::translate::{self, SharedConfig};

/// 允许的配色预设与自定义标识
pub(crate) const KNOWN_PALETTES: &[&str] = &[
    "default", "vscode", "emerald", "amber", "rose", "violet", "custom",
];
/// 允许的背景风格
pub(crate) const KNOWN_BG_STYLES: &[&str] = &["solid", "paper", "mist", "tint", "image"];

/// 背景图不透明度安全区间：确保前景文字在浅/深主题下始终保持高对比可读性
pub(crate) const MIN_BG_OPACITY: f32 = 0.05;
pub(crate) const MAX_BG_OPACITY: f32 = 0.45;
pub(crate) const DEFAULT_BG_OPACITY: f32 = 0.16;

/// 持久化 data URL 最大字节数（约 4 MiB），防止异常大文件撑爆 config.json / WebView 内存
pub(crate) const MAX_BG_IMAGE_LEN: usize = 4 * 1024 * 1024;
/// 本地图片读取上限（20 MiB），缩放前先拦住极端大图
const MAX_BG_IMAGE_RAW_BYTES: usize = 20 * 1024 * 1024;
/// 本地选图自动等比缩放的最大边长（像素）
const MAX_BG_IMAGE_EDGE: u32 = 1280;

const ALLOWED_IMAGE_PREFIXES: &[&str] = &[
    "data:image/png;base64,",
    "data:image/jpeg;base64,",
    "data:image/webp;base64,",
];

fn default_palette() -> String {
    "default".into()
}

fn default_bg_style() -> String {
    "solid".into()
}

fn default_bg_opacity() -> f32 {
    DEFAULT_BG_OPACITY
}

/// 外观配色与背景配置（挂入 AppConfig，`#[serde(default)]` 保证向下兼容旧 config.json）
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct AppearanceConfig {
    /// 配色预设："default" | "vscode" | "emerald" | "amber" | "rose" | "violet" | "custom"
    #[serde(default = "default_palette")]
    pub palette: String,
    /// 自定义强调色，严格 #RRGGBB 十六进制
    #[serde(default)]
    pub custom_accent: Option<String>,
    /// 背景风格："solid" | "paper" | "mist" | "tint" | "image"
    #[serde(default = "default_bg_style")]
    pub bg_style: String,
    /// 自定义背景图 data URL（仅允许安全 data:image/(png|jpeg|webp);base64,...）
    #[serde(default)]
    pub bg_image: Option<String>,
    /// 背景图层不透明度（钳位在 0.05..=0.45，默认 0.16）
    #[serde(default = "default_bg_opacity")]
    pub bg_opacity: f32,
}

impl Default for AppearanceConfig {
    fn default() -> Self {
        Self {
            palette: default_palette(),
            custom_accent: None,
            bg_style: default_bg_style(),
            bg_image: None,
            bg_opacity: DEFAULT_BG_OPACITY,
        }
    }
}

/// 将背景图不透明度钳位到安全区间；非有限浮点回退到默认值
pub(crate) fn clamp_bg_opacity(v: f32) -> f32 {
    if !v.is_finite() {
        return DEFAULT_BG_OPACITY;
    }
    v.clamp(MIN_BG_OPACITY, MAX_BG_OPACITY)
}

/// 严格校验 `#RRGGBB` 六位十六进制颜色，返回规范大写形式
pub(crate) fn validate_hex_color(raw: &str) -> Result<String, String> {
    let bytes = raw.as_bytes();
    if bytes.len() != 7 || bytes[0] != b'#' || !bytes[1..].iter().all(|b| b.is_ascii_hexdigit()) {
        return Err(format!(
            "自定义强调色格式无效，请使用 #RRGGBB 六位十六进制色值（如 #2B5CFF）: {raw}"
        ));
    }
    Ok(raw.to_ascii_uppercase())
}

/// 严格校验背景图 data URL：仅放行 png/jpeg/webp 的标准 base64 编码，
/// 限制总长度并彻底拦截 `;` `(` `)` `"` `'` `\` `\n` 等任何 CSS 注入字符
pub(crate) fn validate_bg_image(raw: &str) -> Result<String, String> {
    if raw.is_empty() {
        return Err("背景图片数据为空".into());
    }
    if raw.len() > MAX_BG_IMAGE_LEN {
        return Err("背景图片体积过大，请选择更小或更简洁的图片".into());
    }
    // 显式拦截常见 CSS 注入与控制字符（下方逐字节白名单也会二次兜底）
    if raw.bytes().any(|b| {
        matches!(
            b,
            b'(' | b')' | b'"' | b'\'' | b'\\' | b'\n' | b'\r' | b'\t' | b' ' | b'<' | b'>' | b'{' | b'}'
        )
    }) {
        return Err("背景图片数据包含非法字符".into());
    }
    let Some(payload) = ALLOWED_IMAGE_PREFIXES
        .iter()
        .find_map(|prefix| raw.strip_prefix(prefix))
    else {
        return Err("仅支持 PNG / JPEG / WebP 格式的 base64 图片数据".into());
    };
    if payload.is_empty() {
        return Err("背景图片 base64 内容为空".into());
    }
    // payload 内禁止出现分号或任何非标准 base64 字符（A-Z, a-z, 0-9, +, /, =）
    if !payload
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'='))
    {
        return Err("背景图片 base64 编码包含非法字符".into());
    }
    base64::engine::general_purpose::STANDARD
        .decode(payload)
        .map_err(|_| "背景图片 base64 解码校验失败".to_string())?;
    Ok(raw.to_string())
}

/// 保存前严格校验并规范化外观配置；非法字段直接报错拒绝写盘
pub(crate) fn validate_and_normalize(cfg: AppearanceConfig) -> Result<AppearanceConfig, String> {
    let palette = cfg.palette.trim().to_string();
    if !KNOWN_PALETTES.contains(&palette.as_str()) {
        return Err(format!("不支持的配色方案: {palette}"));
    }

    let custom_accent = match cfg.custom_accent {
        Some(ref raw) if raw.is_empty() => None,
        Some(raw) => Some(validate_hex_color(&raw)?),
        None => None,
    };
    if palette == "custom" && custom_accent.is_none() {
        return Err("选择自定义配色时请提供有效的 #RRGGBB 强调色".into());
    }

    let bg_style = cfg.bg_style.trim().to_string();
    if !KNOWN_BG_STYLES.contains(&bg_style.as_str()) {
        return Err(format!("不支持的背景风格: {bg_style}"));
    }

    let bg_image = match cfg.bg_image {
        Some(ref raw) if raw.is_empty() => None,
        Some(raw) => Some(validate_bg_image(&raw)?),
        None => None,
    };

    Ok(AppearanceConfig {
        palette,
        custom_accent,
        bg_style,
        bg_image,
        bg_opacity: clamp_bg_opacity(cfg.bg_opacity),
    })
}

/// 从磁盘加载 config.json 后的宽容清洗：用户手改损坏字段或旧配置异常值时安全回落，绝不阻断启动
pub(crate) fn sanitize_loaded(cfg: &mut AppearanceConfig) {
    if !KNOWN_PALETTES.contains(&cfg.palette.as_str()) {
        cfg.palette = default_palette();
    }
    cfg.custom_accent = cfg
        .custom_accent
        .as_deref()
        .and_then(|s| validate_hex_color(s).ok());
    if cfg.palette == "custom" && cfg.custom_accent.is_none() {
        cfg.palette = default_palette();
    }
    if !KNOWN_BG_STYLES.contains(&cfg.bg_style.as_str()) {
        cfg.bg_style = default_bg_style();
    }
    cfg.bg_image = cfg
        .bg_image
        .as_deref()
        .and_then(|s| validate_bg_image(s).ok());
    cfg.bg_opacity = clamp_bg_opacity(cfg.bg_opacity);
}

/// 等比缩放目标宽高：长边超过 max_edge 才缩小，绝不放大原图
pub(crate) fn compute_scaled_size(width: u32, height: u32, max_edge: u32) -> (u32, u32) {
    if width == 0 || height == 0 || max_edge == 0 {
        return (width.max(1), height.max(1));
    }
    let long = width.max(height);
    if long <= max_edge {
        return (width, height);
    }
    let scale = max_edge as f64 / long as f64;
    let nw = ((width as f64) * scale).round().max(1.0) as u32;
    let nh = ((height as f64) * scale).round().max(1.0) as u32;
    (nw, nh)
}

/// 将解码后的位图等比缩放到不超过 max_edge 并编码为 PNG data URL；
/// 若复杂大图 PNG 体积仍超限，自动逐档缩小边长保证可落盘
fn encode_image_to_png_data_url(img: &image::DynamicImage) -> Result<String, String> {
    use image::codecs::png::{CompressionType, FilterType, PngEncoder};
    use image::ImageEncoder;

    for max_edge in [MAX_BG_IMAGE_EDGE, 960, 720, 512] {
        let (nw, nh) = compute_scaled_size(img.width(), img.height(), max_edge);
        let scaled = if nw < img.width() || nh < img.height() {
            img.resize_exact(nw, nh, image::imageops::FilterType::Triangle)
        } else {
            img.clone()
        };
        let rgba = scaled.to_rgba8();
        let mut png = Vec::new();
        PngEncoder::new_with_quality(
            std::io::Cursor::new(&mut png),
            CompressionType::Default,
            FilterType::Paeth,
        )
        .write_image(rgba.as_raw(), nw, nh, image::ExtendedColorType::Rgba8)
        .map_err(|e| format!("背景图片 PNG 编码失败: {e}"))?;

        let data_url = format!(
            "data:image/png;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(&png)
        );
        if data_url.len() <= MAX_BG_IMAGE_LEN {
            return validate_bg_image(&data_url);
        }
    }
    Err("缩放后的背景图片仍超过大小上限，请换一张更简洁的图片".into())
}

/// Windows 侧利用已启用的 WinRT Graphics_Imaging 解码 JPEG / WebP，
/// 复用系统 WIC 编解码器实现无新增 Cargo 依赖的全格式缩放转 PNG
#[cfg(windows)]
fn decode_with_winrt(bytes: &[u8]) -> Result<image::DynamicImage, String> {
    use windows::Graphics::Imaging::{
        BitmapAlphaMode, BitmapDecoder, BitmapPixelFormat, ColorManagementMode,
        ExifOrientationMode,
    };
    use windows::Storage::Streams::{DataWriter, InMemoryRandomAccessStream};

    let stream = InMemoryRandomAccessStream::new().map_err(|e| e.to_string())?;
    let writer = DataWriter::CreateDataWriter(&stream).map_err(|e| e.to_string())?;
    writer.WriteBytes(bytes).map_err(|e| e.to_string())?;
    writer
        .StoreAsync()
        .map_err(|e| e.to_string())?
        .get()
        .map_err(|e| e.to_string())?;
    writer
        .FlushAsync()
        .map_err(|e| e.to_string())?
        .get()
        .map_err(|e| e.to_string())?;
    stream.Seek(0).map_err(|e| e.to_string())?;

    let decoder = BitmapDecoder::CreateAsync(&stream)
        .map_err(|e| e.to_string())?
        .get()
        .map_err(|e| e.to_string())?;
    let w = decoder.PixelWidth().map_err(|e| e.to_string())?;
    let h = decoder.PixelHeight().map_err(|e| e.to_string())?;
    if w == 0 || h == 0 {
        return Err("图片尺寸无效".into());
    }
    let provider = decoder
        .GetPixelDataTransformedAsync(
            BitmapPixelFormat::Rgba8,
            BitmapAlphaMode::Straight,
            &windows::Graphics::Imaging::BitmapTransform::new().map_err(|e| e.to_string())?,
            ExifOrientationMode::RespectExifOrientation,
            ColorManagementMode::ColorManageToSRgb,
        )
        .map_err(|e| e.to_string())?
        .get()
        .map_err(|e| e.to_string())?;
    let raw = provider
        .DetachPixelData()
        .map_err(|e| e.to_string())?
        .to_vec();
    let rgba = image::RgbaImage::from_raw(w, h, raw)
        .ok_or_else(|| "图片像素缓冲尺寸不匹配".to_string())?;
    Ok(image::DynamicImage::ImageRgba8(rgba))
}

/// 检测 JPEG / WebP 魔数，用于无原生解码器时的体积受控直通兜底
fn detect_passthrough_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
        return Some("image/jpeg");
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    None
}

/// 将本地图片字节转换为安全的 data URL（优先解码并等比缩放到 ≤1280px 编码为 PNG）
pub(crate) fn process_background_image_bytes(bytes: &[u8]) -> Result<String, String> {
    if bytes.is_empty() {
        return Err("所选图片文件为空".into());
    }
    if bytes.len() > MAX_BG_IMAGE_RAW_BYTES {
        return Err("图片文件超过 20MB，请选择更小的图片".into());
    }
    if let Ok(img) = image::load_from_memory(bytes) {
        return encode_image_to_png_data_url(&img);
    }
    #[cfg(windows)]
    if let Ok(img) = decode_with_winrt(bytes) {
        return encode_image_to_png_data_url(&img);
    }
    if let Some(mime) = detect_passthrough_mime(bytes) {
        let data_url = format!(
            "data:{mime};base64,{}",
            base64::engine::general_purpose::STANDARD.encode(bytes)
        );
        return validate_bg_image(&data_url);
    }
    Err("无法读取该图片，请选择有效的 PNG / JPEG / WebP 图片文件".into())
}

/// 保存外观配置并广播 `appearance-changed` 事件
#[tauri::command]
pub fn save_appearance(
    app: AppHandle,
    state: State<SharedConfig>,
    appearance: AppearanceConfig,
    theme: Option<String>,
) -> Result<AppearanceConfig, String> {
    let normalized = validate_and_normalize(appearance)?;
    translate::save_appearance_config(&app, &state, normalized.clone(), theme)?;
    let _ = app.emit("appearance-changed", &normalized);
    Ok(normalized)
}

/// 一键恢复默认外观配置并广播 `appearance-changed` 事件
#[tauri::command]
pub fn reset_appearance(
    app: AppHandle,
    state: State<SharedConfig>,
) -> Result<AppearanceConfig, String> {
    let defaults = AppearanceConfig::default();
    translate::save_appearance_config(&app, &state, defaults.clone(), None)?;
    let _ = app.emit("appearance-changed", &defaults);
    Ok(defaults)
}

/// 弹出原生文件选择器选择背景图片，后台等比缩放到 max 1280px 并编码为安全 PNG data URL
#[tauri::command]
pub async fn pick_background_image(app: AppHandle) -> Result<Option<String>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_title("选择窗口背景图片")
        .add_filter("图片文件 (*.png, *.jpg, *.jpeg, *.webp)", &["png", "jpg", "jpeg", "webp"])
        .pick_file(move |file_path| {
            let _ = tx.send(file_path);
        });
    let Some(fp) = rx.await.map_err(|_| "文件选择已取消".to_string())? else {
        return Ok(None);
    };
    let path = fp
        .into_path()
        .map_err(|e| format!("无法解析所选图片路径: {e}"))?;
    let data_url = tokio::task::spawn_blocking(move || {
        let meta = std::fs::metadata(&path).map_err(|e| format!("读取图片信息失败: {e}"))?;
        if meta.len() as usize > MAX_BG_IMAGE_RAW_BYTES {
            return Err("图片文件超过 20MB，请选择更小的图片".to_string());
        }
        let bytes = std::fs::read(&path).map_err(|e| format!("读取图片文件失败: {e}"))?;
        process_background_image_bytes(&bytes)
    })
    .await
    .map_err(|e| format!("处理背景图片任务异常: {e}"))??;
    Ok(Some(data_url))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::translate::AppConfig;

    #[test]
    fn defaults_and_legacy_config_compat() {
        let d = AppearanceConfig::default();
        assert_eq!(d.palette, "default");
        assert_eq!(d.custom_accent, None);
        assert_eq!(d.bg_style, "solid");
        assert_eq!(d.bg_image, None);
        assert!((d.bg_opacity - 0.16).abs() < 1e-6);

        // 旧 config.json 无 appearance 字段时必须无缝回落默认值
        let legacy: AppConfig = serde_json::from_str(
            r#"{"source":"youdao","sources":["bing"],"hotkey":"Alt+Z","theme":"dark"}"#,
        )
        .unwrap();
        assert_eq!(legacy.appearance, AppearanceConfig::default());

        // 部分字段缺失也应补齐默认
        let partial: AppearanceConfig =
            serde_json::from_str(r#"{"palette":"emerald"}"#).unwrap();
        assert_eq!(partial.palette, "emerald");
        assert_eq!(partial.bg_style, "solid");
        assert!((partial.bg_opacity - 0.16).abs() < 1e-6);
    }

    #[test]
    fn validates_strict_hex_colors() {
        assert_eq!(validate_hex_color("#2b5cff").unwrap(), "#2B5CFF");
        assert_eq!(validate_hex_color("#000000").unwrap(), "#000000");
        assert_eq!(validate_hex_color("#FFFFFF").unwrap(), "#FFFFFF");

        for bad in [
            "",
            "#fff",
            "2b5cff",
            "#2b5cff00",
            "#GGGGGG",
            " #2b5cff",
            "#2b5cff ",
            "#2b5cff;background:red",
            "rgb(0,0,0)",
        ] {
            assert!(
                validate_hex_color(bad).is_err(),
                "非法色值应当被拒绝: {bad:?}"
            );
        }
    }

    #[test]
    fn blocks_css_injection_and_invalid_bg_images() {
        let valid_payload = base64::engine::general_purpose::STANDARD.encode([1u8, 2, 3, 4]);
        for prefix in [
            "data:image/png;base64,",
            "data:image/jpeg;base64,",
            "data:image/webp;base64,",
        ] {
            let ok = format!("{prefix}{valid_payload}");
            assert_eq!(validate_bg_image(&ok).unwrap(), ok);
        }

        let attacks = [
            format!("data:image/png;base64,{valid_payload});background:url(evil)"),
            format!("data:image/png;base64,{valid_payload}\";color:red"),
            format!("data:image/png;base64,{valid_payload}';color:red"),
            format!("data:image/png;base64,{valid_payload}\\29"),
            format!("data:image/png;base64,{valid_payload}\nbody{{background:red}}"),
            format!("data:image/png;base64,{valid_payload};extra"),
            format!("data:image/svg+xml;base64,{valid_payload}"),
            format!("data:image/gif;base64,{valid_payload}"),
            "https://evil.example/bg.png".to_string(),
            "javascript:alert(1)".to_string(),
            "data:image/png;base64,".to_string(),
            "data:image/png;base64,not-valid-base64!!!".to_string(),
        ];
        for attack in &attacks {
            assert!(
                validate_bg_image(attack).is_err(),
                "CSS 注入或非法图片 URL 必须被拦截: {attack:?}"
            );
        }

        // 超长数据 URL 必须拒绝
        let huge = format!(
            "data:image/png;base64,{}",
            "A".repeat(MAX_BG_IMAGE_LEN + 4)
        );
        assert!(validate_bg_image(&huge).is_err());
    }

    #[test]
    fn clamps_bg_opacity_within_safe_bounds() {
        assert!((clamp_bg_opacity(-1.0) - MIN_BG_OPACITY).abs() < 1e-6);
        assert!((clamp_bg_opacity(0.0) - MIN_BG_OPACITY).abs() < 1e-6);
        assert!((clamp_bg_opacity(0.049) - MIN_BG_OPACITY).abs() < 1e-6);
        assert!((clamp_bg_opacity(0.16) - 0.16).abs() < 1e-6);
        assert!((clamp_bg_opacity(0.45) - MAX_BG_OPACITY).abs() < 1e-6);
        assert!((clamp_bg_opacity(0.99) - MAX_BG_OPACITY).abs() < 1e-6);
        assert!((clamp_bg_opacity(f32::NAN) - DEFAULT_BG_OPACITY).abs() < 1e-6);
        assert!((clamp_bg_opacity(f32::INFINITY) - DEFAULT_BG_OPACITY).abs() < 1e-6);
    }

    #[test]
    fn validate_and_normalize_enforces_rules_and_reset_restores_defaults() {
        let ok = validate_and_normalize(AppearanceConfig {
            palette: "custom".into(),
            custom_accent: Some("#10b981".into()),
            bg_style: "tint".into(),
            bg_image: None,
            bg_opacity: 0.9,
        })
        .unwrap();
        assert_eq!(ok.palette, "custom");
        assert_eq!(ok.custom_accent.as_deref(), Some("#10B981"));
        assert!((ok.bg_opacity - MAX_BG_OPACITY).abs() < 1e-6);

        // custom 缺强调色拒绝
        assert!(validate_and_normalize(AppearanceConfig {
            palette: "custom".into(),
            custom_accent: None,
            ..Default::default()
        })
        .is_err());

        // 未知 palette / bg_style 拒绝
        assert!(validate_and_normalize(AppearanceConfig {
            palette: "neon".into(),
            ..Default::default()
        })
        .is_err());
        assert!(validate_and_normalize(AppearanceConfig {
            bg_style: "glass".into(),
            ..Default::default()
        })
        .is_err());

        // 磁盘加载清洗：损坏配置全部安全回落默认
        let mut dirty = AppearanceConfig {
            palette: "hacked".into(),
            custom_accent: Some("red;".into()),
            bg_style: "bad".into(),
            bg_image: Some("data:image/png;base64,AAAA);evil".into()),
            bg_opacity: 9.0,
        };
        sanitize_loaded(&mut dirty);
        assert_eq!(dirty.palette, "default");
        assert_eq!(dirty.custom_accent, None);
        assert_eq!(dirty.bg_style, "solid");
        assert_eq!(dirty.bg_image, None);
        assert!((dirty.bg_opacity - MAX_BG_OPACITY).abs() < 1e-6);

        // 恢复默认等于 AppearanceConfig::default()
        let reset = validate_and_normalize(AppearanceConfig::default()).unwrap();
        assert_eq!(reset, AppearanceConfig::default());
    }

    #[test]
    fn scales_oversized_png_proportionally_to_max_1280px() {
        assert_eq!(compute_scaled_size(2560, 1280, 1280), (1280, 640));
        assert_eq!(compute_scaled_size(800, 1600, 1280), (640, 1280));
        assert_eq!(compute_scaled_size(640, 480, 1280), (640, 480));

        // 构造 1600×800 纯色 PNG，验证输出被等比缩放到 1280×640 且编码为有效 PNG data URL
        let rgba = vec![120u8; 1600 * 800 * 4];
        let src_png = crate::capture::encode_png(&rgba, 1600, 800).unwrap();
        let data_url = process_background_image_bytes(&src_png).unwrap();
        assert!(data_url.starts_with("data:image/png;base64,"));
        let decoded_bytes = base64::engine::general_purpose::STANDARD
            .decode(data_url.strip_prefix("data:image/png;base64,").unwrap())
            .unwrap();
        let out_img = image::load_from_memory(&decoded_bytes).unwrap();
        assert_eq!((out_img.width(), out_img.height()), (1280, 640));

        // 非法字节被拒绝
        assert!(process_background_image_bytes(b"not an image").is_err());
    }
}
