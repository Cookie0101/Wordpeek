//! 本地离线 MDX 词典引擎：基于 mdictlib 惰性读取 .mdx 文件，内存占用低、查词 < 1ms。
//! 支持：读取头部标题、多本词典句柄缓存、@@@LINK= 词形跳转（防环）、基础词形回退、安全 HTML 清洗。

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::Arc;

use mdictlib::MdxFile;
use parking_lot::Mutex;

/// 已打开的 .mdx 文件句柄缓存（按路径复用，避免每次查词重新解析块索引）
static MDX_CACHE: std::sync::OnceLock<Mutex<HashMap<String, Arc<Mutex<MdxFile>>>>> =
    std::sync::OnceLock::new();

fn cache() -> &'static Mutex<HashMap<String, Arc<Mutex<MdxFile>>>> {
    MDX_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn open_cached(path: &str) -> Result<Arc<Mutex<MdxFile>>, String> {
    if let Some(existing) = cache().lock().get(path).cloned() {
        return Ok(existing);
    }
    let mdx = MdxFile::open(path).map_err(|e| format!("无法打开 MDX 词典（{path}）: {e}"))?;
    let arc = Arc::new(Mutex::new(mdx));
    cache().lock().insert(path.to_string(), arc.clone());
    Ok(arc)
}

/// 清理已移除词典的缓存句柄，释放文件句柄与索引内存
pub(crate) fn evict_unused(active_paths: &[String]) {
    let keep: HashSet<&str> = active_paths.iter().map(String::as_str).collect();
    cache().lock().retain(|k, _| keep.contains(k.as_str()));
}

/// 检查并读取 .mdx 头部信息：返回（推荐显示名, 词条总数）
pub(crate) fn inspect_mdx(path: &Path) -> Result<(String, u64), String> {
    let mdx = MdxFile::open(path).map_err(|e| format!("无法解析 MDX 词典: {e}"))?;
    let count = mdx.len();
    let raw_title = mdx
        .header()
        .title()
        .map(strip_html_tags)
        .unwrap_or_default();
    let title = raw_title.trim();
    let usable_title = !title.is_empty()
        && !title.eq_ignore_ascii_case("title (no html code allowed)")
        && !title.eq_ignore_ascii_case("untitled");
    let name = if usable_title {
        title.to_string()
    } else {
        path.file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("本地词典")
            .to_string()
    };
    Ok((name, count))
}

/// MDX 单次命中结果
pub(crate) struct MdxHit {
    pub matched_word: String,
    pub html: String,
    pub plain_text: String,
}

/// 在单本 .mdx 词典中查找词条：支持大小写/常见词形回退，自动跟踪最多 5 层 `@@@LINK=` 跳转
pub(crate) fn lookup_mdx(path: &str, query: &str) -> Result<Option<MdxHit>, String> {
    let q = query.trim();
    if q.is_empty() {
        return Ok(None);
    }
    let handle = open_cached(path)?;
    let mdx = handle.lock();

    let candidates = query_candidates(q);
    let mut found: Option<(String, String)> = None;
    for cand in &candidates {
        if let Some(entry) = mdx.lookup(cand).map_err(|e| format!("MDX 查询失败: {e}"))? {
            found = Some((entry.key().to_string(), entry.text().to_string()));
            break;
        }
    }
    let Some((mut matched, mut raw)) = found else {
        return Ok(None);
    };

    // 跟踪 @@@LINK= 跳转（例如 better -> good / 复数 -> 原形），最多 5 跳并防环
    let mut visited = HashSet::new();
    visited.insert(matched.to_lowercase());
    for _ in 0..5 {
        let Some(target) = parse_mdx_link(&raw) else {
            break;
        };
        let key_lower = target.to_lowercase();
        if !visited.insert(key_lower) {
            break;
        }
        match mdx.lookup(target).map_err(|e| format!("MDX 跳转查询失败: {e}"))? {
            Some(next) => {
                matched = next.key().to_string();
                raw = next.text().to_string();
            }
            None => break,
        }
    }

    let html = sanitize_mdx_html(&raw);
    let plain = html_to_plain_text(&html);
    if plain.is_empty() {
        return Ok(None);
    }
    Ok(Some(MdxHit {
        matched_word: matched,
        html,
        plain_text: plain,
    }))
}

/// 解析 MDX `@@@LINK=target` 重定向指令（兼容大小写与前后空白/换行）
pub(crate) fn parse_mdx_link(raw: &str) -> Option<&str> {
    let trimmed = raw.trim();
    let rest = trimmed
        .strip_prefix("@@@LINK=")
        .or_else(|| trimmed.strip_prefix("@@@link="))?;
    let target = rest.lines().next()?.trim();
    (!target.is_empty()).then_some(target)
}

/// 生成查词候选列表：原词 → 小写 → 首字母大写 → 常见英文词尾还原
fn query_candidates(q: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut push = |s: String| {
        if !s.is_empty() && !out.contains(&s) {
            out.push(s);
        }
    };
    push(q.to_string());
    // 仅去掉单个句末句号（如划词时多带了句尾 '.' -> "hello."），保留 "U.S.A." / "e.g." 等内部含点缩写
    if let Some(stripped) = q.strip_suffix('.') {
        if !stripped.contains('.') && !stripped.is_empty() {
            push(stripped.to_string());
        }
    }
    let lower = q.to_lowercase();
    push(lower.clone());
    if let Some(first) = lower.chars().next() {
        let mut cap = first.to_uppercase().to_string();
        cap.push_str(&lower[first.len_utf8()..]);
        push(cap);
    }
    // 简单英文词形回退（仅单词无空格时）
    if !lower.contains(' ') && lower.len() > 3 {
        if let Some(stem) = lower.strip_suffix("ies") {
            push(format!("{stem}y"));
        }
        if let Some(stem) = lower.strip_suffix("es") {
            push(stem.to_string());
        }
        if let Some(stem) = lower.strip_suffix('s') {
            push(stem.to_string());
        }
        if let Some(stem) = lower.strip_suffix("ied") {
            push(format!("{stem}y"));
        }
        if let Some(stem) = lower.strip_suffix("ed") {
            push(stem.to_string());
            push(format!("{stem}e"));
            // 双写辅音还原（stopped -> stop, planned -> plan）
            let bytes = stem.as_bytes();
            if bytes.len() >= 3 && bytes[bytes.len() - 1] == bytes[bytes.len() - 2] {
                push(stem[..stem.len() - 1].to_string());
            }
        }
        if let Some(stem) = lower.strip_suffix("ing") {
            push(stem.to_string());
            push(format!("{stem}e"));
            // 双写辅音还原（running -> run, planning -> plan）
            let bytes = stem.as_bytes();
            if bytes.len() >= 3 && bytes[bytes.len() - 1] == bytes[bytes.len() - 2] {
                push(stem[..stem.len() - 1].to_string());
            }
        }
    }
    out
}

/// 清洗 MDX 词条 HTML：
/// 1. 移除 `<script>/<style>/<iframe>/<object>/<embed>/<audio>/<video>` 整块及 `<link>/<meta>/<img>` 标签
/// 2. 移除内联 `on*=` 事件属性与 `javascript:` URL，防止脚本执行或破坏弹窗主题
/// 3. 保留 `entry://word` 词条内链（标记为 `data-mdx-entry="word"`，前端点击可就地跳转查词）
pub(crate) fn sanitize_mdx_html(raw: &str) -> String {
    let mut s = raw.to_string();
    // 1. 剥离危险/样式/媒体标签整块（大小写无关）
    for tag in [
        "script", "style", "iframe", "object", "embed", "noscript", "head", "svg", "audio", "video",
    ] {
        s = strip_tag_block(&s, tag);
    }
    // 2. 逐个扫描剩余标签，剥离 link/meta/img/input 及 on* / style / javascript: 属性
    let mut out = String::with_capacity(s.len());
    let mut rest = s.as_str();
    while let Some(lt) = rest.find('<') {
        out.push_str(&rest[..lt]);
        let after_lt = &rest[lt + 1..];
        let Some(gt) = after_lt.find('>') else {
            out.push_str(&rest[lt..]);
            rest = "";
            break;
        };
        let tag_inner = &after_lt[..gt];
        rest = &after_lt[gt + 1..];

        let trimmed = tag_inner.trim();
        if trimmed.starts_with('!') || trimmed.starts_with('?') {
            // HTML 注释 / 声明直接丢弃
            continue;
        }
        let is_close = trimmed.starts_with('/');
        let body = if is_close { trimmed[1..].trim() } else { trimmed };
        let tag_name: String = body
            .chars()
            .take_while(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == ':')
            .collect::<String>()
            .to_ascii_lowercase();
        if tag_name.is_empty() {
            continue;
        }
        // 丢弃容易破版或引用离线 MDD 失效资源的自闭合/媒体标签
        if matches!(
            tag_name.as_str(),
            "link" | "meta" | "img" | "audio" | "video" | "source" | "input" | "form" | "button" | "svg"
        ) {
            continue;
        }
        if is_close {
            out.push_str("</");
            out.push_str(&tag_name);
            out.push('>');
            continue;
        }
        // 处理 <a> 里的 entry:// 跳转链接
        if tag_name == "a" {
            if let Some(entry_word) = extract_entry_link(body) {
                out.push_str("<a href=\"#\" data-mdx-entry=\"");
                out.push_str(&escape_attr(&entry_word));
                out.push_str("\">");
            } else {
                out.push_str("<a data-mdx-inert=\"1\">");
            }
            continue;
        }
        // 保留安全结构标签（去掉内联 style/on* 属性，确保与 Wordpeek 浅/深色主题融合）
        let self_close = body.ends_with('/');
        out.push('<');
        out.push_str(&tag_name);
        if let Some(cls) = extract_attr_value(body, "class") {
            let safe_cls: String = cls
                .chars()
                .filter(|c| c.is_ascii_alphanumeric() || matches!(c, ' ' | '-' | '_'))
                .collect();
            if !safe_cls.trim().is_empty() {
                out.push_str(" class=\"");
                out.push_str(safe_cls.trim());
                out.push('"');
            }
        }
        if self_close {
            out.push_str(" />");
        } else {
            out.push('>');
        }
    }
    out.push_str(rest);
    out.trim().to_string()
}

fn strip_tag_block(input: &str, tag: &str) -> String {
    let lower = input.to_ascii_lowercase();
    let open_pat = format!("<{tag}");
    let close_pat = format!("</{tag}");
    let mut out = String::with_capacity(input.len());
    let mut idx = 0;
    while idx < input.len() {
        let Some(rel_start) = lower[idx..].find(&open_pat) else {
            out.push_str(&input[idx..]);
            break;
        };
        let start = idx + rel_start;
        // 确保是完整标签名（后面紧跟空白、'>' 或 '/'）
        let next_ch = lower[start + open_pat.len()..].chars().next();
        if !matches!(next_ch, Some(' ' | '\t' | '\r' | '\n' | '>' | '/')) {
            out.push_str(&input[idx..start + open_pat.len()]);
            idx = start + open_pat.len();
            continue;
        }
        out.push_str(&input[idx..start]);
        if let Some(rel_end) = lower[start..].find(&close_pat) {
            let close_start = start + rel_end + close_pat.len();
            if let Some(gt) = lower[close_start..].find('>') {
                idx = close_start + gt + 1;
            } else {
                break;
            }
        } else if let Some(gt) = lower[start..].find('>') {
            idx = start + gt + 1;
        } else {
            break;
        }
    }
    out
}

fn extract_attr_value(tag_body: &str, attr: &str) -> Option<String> {
    let lower = tag_body.to_ascii_lowercase();
    let pat = format!("{attr}=");
    let mut search_from = 0usize;
    while let Some(rel) = lower[search_from..].find(&pat) {
        let pos = search_from + rel;
        // 必须由空白分隔（避免把 data-class= / data-href= 误当成 class= / href=）
        let prev_ok = pos > 0
            && tag_body[..pos]
                .chars()
                .next_back()
                .is_some_and(char::is_whitespace);
        if !prev_ok {
            search_from = pos + pat.len();
            continue;
        }
        let after = tag_body[pos + pat.len()..].trim_start();
        return if let Some(rest) = after.strip_prefix('"') {
            let end = rest.find('"')?;
            Some(rest[..end].to_string())
        } else if let Some(rest) = after.strip_prefix('\'') {
            let end = rest.find('\'')?;
            Some(rest[..end].to_string())
        } else {
            let end = after.find(char::is_whitespace).unwrap_or(after.len());
            Some(after[..end].to_string())
        };
    }
    None
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| s.to_string())
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn extract_entry_link(tag_body: &str) -> Option<String> {
    let href = extract_attr_value(tag_body, "href")?;
    let decoded_href = decode_basic_entities(href.trim());
    let target = decoded_href
        .strip_prefix("entry://")
        .or_else(|| decoded_href.strip_prefix("ENTRY://"))?;
    let clean = percent_decode(target.split('#').next()?).trim().to_string();
    (!clean.is_empty()).then_some(clean)
}

fn escape_attr(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('"', "&quot;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

/// 剥离全部 HTML 标签并解码基础实体，生成适合「一键复制」的纯文本摘要
pub(crate) fn html_to_plain_text(html: &str) -> String {
    let with_breaks = html
        .replace("<br>", "\n")
        .replace("<br/>", "\n")
        .replace("<br />", "\n")
        .replace("</p>", "\n")
        .replace("</div>", "\n")
        .replace("</li>", "\n");
    let stripped = strip_html_tags(&with_breaks);
    stripped
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

pub(crate) fn strip_html_tags(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut in_tag = false;
    for c in s.chars() {
        match c {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(c),
            _ => {}
        }
    }
    decode_basic_entities(&out)
}

pub(crate) fn decode_basic_entities(s: &str) -> String {
    s.replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&#x27;", "'")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_mdx_link_and_sanitizes_scripts() {
        assert_eq!(parse_mdx_link("@@@LINK=good\r\n"), Some("good"));
        assert_eq!(parse_mdx_link("normal html"), None);

        let dirty = r#"<script>alert(1)</script ><svg>icon</svg><style>body{color:red}</style><div data-class="bad" class="def" onclick="evil()">hello <a data-href="entry://wrong" href="entry://look%20forward%20to#top">phrase</a></div>"#;
        let clean = sanitize_mdx_html(dirty);
        assert!(!clean.contains("script"));
        assert!(!clean.contains("icon"));
        assert!(!clean.contains("onclick"));
        assert!(!clean.contains("color:red"));
        assert!(!clean.contains("bad"));
        assert!(clean.contains(r#"class="def""#));
        assert!(clean.contains(r#"data-mdx-entry="look forward to""#));
        assert!(html_to_plain_text(&clean).contains("hello phrase"));

        // 双写辅音词形还原
        assert!(query_candidates("running").contains(&"run".to_string()));
        assert!(query_candidates("stopped").contains(&"stop".to_string()));
    }

    #[test]
    fn real_mdx_file_roundtrip_with_link_redirect() {
        use mdictlib::MdxBuilder;

        let dir = std::env::temp_dir().join(format!("wp-mdx-test-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let path = dir.join("sample.mdx");
        let mut builder = MdxBuilder::new();
        builder.header_attribute("Title", "剑桥测试词典").unwrap();
        builder
            .add_entry("good", "<div class=\"pos\">adj.</div><div class=\"def\">好的；优秀的</div>")
            .unwrap();
        builder.add_entry("better", "@@@LINK=good").unwrap();
        builder.finish(std::fs::File::create(&path).unwrap()).unwrap();

        let (title, count) = inspect_mdx(&path).expect("应读取标题");
        assert_eq!(title, "剑桥测试词典");
        assert_eq!(count, 2);

        let hit = lookup_mdx(&path.to_string_lossy(), "BETTER")
            .expect("查询应成功")
            .expect("应命中跳转词条");
        assert_eq!(hit.matched_word, "good");
        assert!(hit.plain_text.contains("好的"));

        evict_unused(&[]);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
