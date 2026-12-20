//! 选区与 PDF 论文文本整理引擎（纯函数，单测随行）。
//!
//! 负责合并段内断行与排版断词，同时保留段落空行、列表边界、数学公式与原有连字符。
//! 与前端 `src/lib/pdfText.ts` 保持同源规则，便于预览对比、应用整理与还原原文。

const MAX_SELECTION_CHARS: usize = 5000;
const PH_OPEN: char = '\u{E000}';
const PH_CLOSE: char = '\u{E001}';

/// PDF 文本整理统计摘要，供前端展示紧凑提示。
#[derive(serde::Serialize, serde::Deserialize, Clone, Debug, Default, PartialEq, Eq)]
pub struct PdfCleanupStats {
    pub joined_lines: usize,
    pub merged_hyphens: usize,
    pub preserved_hyphens: usize,
    pub preserved_formulas: usize,
    pub preserved_paragraphs: usize,
    pub collapsed_spaces: usize,
}

/// PDF 文本整理完整结果。
#[derive(serde::Serialize, serde::Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct PdfCleanupResult {
    pub raw: String,
    pub cleaned: String,
    pub changed: bool,
    pub stats: PdfCleanupStats,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum LineKind {
    BlockFormula,
    StandaloneFormula,
    ListItem,
    Prose,
}

const MATH_ENVS: &[&str] = &[
    "equation",
    "equation*",
    "align",
    "align*",
    "aligned",
    "gather",
    "gather*",
    "gathered",
    "multline",
    "multline*",
    "eqnarray",
    "eqnarray*",
    "flalign",
    "flalign*",
    "alignat",
    "alignat*",
    "split",
    "cases",
    "matrix",
    "pmatrix",
    "bmatrix",
    "Bmatrix",
    "vmatrix",
    "Vmatrix",
    "math",
    "displaymath",
];

const LATEX_MATH_CMDS: &[&str] = &[
    "sum", "int", "prod", "frac", "sqrt", "partial", "nabla", "leq", "le", "geq", "ge", "neq",
    "ne", "approx", "in", "notin", "to", "rightarrow", "Rightarrow", "leftrightarrow",
    "Leftrightarrow", "leftarrow", "pm", "mp", "cdot", "times", "infty", "forall", "exists",
    "subset", "subseteq", "cup", "cap", "propto", "equiv", "sim", "otimes", "oplus", "alpha",
    "beta", "gamma", "delta", "epsilon", "varepsilon", "theta", "vartheta", "lambda", "mu", "nu",
    "xi", "pi", "rho", "sigma", "tau", "phi", "varphi", "chi", "psi", "omega", "Gamma", "Delta",
    "Theta", "Lambda", "Xi", "Pi", "Sigma", "Phi", "Psi", "Omega", "mathbf", "mathcal", "mathbb",
    "mathrm", "hat", "tilde", "bar", "vec", "arg", "max", "min", "log", "exp", "lim", "sup",
    "inf",
];

const MATH_FUNC_WORDS: &[&str] = &[
    "sin", "cos", "tan", "cot", "sec", "csc", "arcsin", "arccos", "arctan", "sinh", "cosh", "tanh",
    "log", "ln", "exp", "lim", "sup", "inf", "max", "min", "arg", "argmax", "argmin", "det", "dim",
    "ker", "rank", "tr", "diag", "mod", "gcd", "lcm", "sgn", "sign", "softmax", "sigmoid", "relu",
    "gelu", "var", "cov", "std", "grad", "div", "curl", "dx", "dy", "dz", "dt", "du", "dv", "df",
    "dg", "where", "if", "for", "and", "or", "subject", "to", "otherwise", "st",
];

const PROSE_CONNECTORS: &[&str] = &[
    "and", "or", "the", "a", "an", "of", "in", "to", "for", "with", "that", "which", "is", "are",
    "was", "were", "be", "been", "by", "from", "as", "at", "on", "we", "our", "this", "these",
    "those", "where", "when", "if", "then", "such", "into", "over", "under", "between", "through",
];

const BARE_SUFFIXES: &[&str] = &[
    "ing", "ed", "es", "er", "est", "ly", "ty", "ity", "tion", "sion", "ation", "ition", "ment",
    "ness", "ous", "ious", "eous", "ive", "ative", "al", "ial", "ical", "ic", "able", "ible",
    "ize", "ise", "ized", "ised", "izing", "ising", "ization", "isation", "istic", "ary", "ory",
    "ent", "ant", "ence", "ance", "ism", "ist", "ish", "dom", "ship", "ful", "less",
];

const HYPHEN_PREFIXES: &[&str] = &[
    "self", "well", "ill", "non", "cross", "zero", "few", "pseudo", "quasi", "semi",
];

const SOLID_PREFIX_STOPS: &[&str] = &[
    "a", "ab", "ad", "ar", "at", "be", "co", "con", "cor", "de", "dis", "e", "en", "ex", "fore",
    "im", "in", "inter", "intra", "ir", "mis", "ob", "out", "over", "per", "post", "pre", "pro",
    "pur", "re", "sub", "super", "trans", "un", "under",
];

const HYPHEN_SUFFIXES: &[&str] = &[
    "based", "driven", "free", "aware", "specific", "oriented", "level", "scale", "known",
    "grained", "tuned", "tuning", "trained", "training", "supervised", "efficient", "invariant",
    "equivariant", "preserving", "guided", "conditioned", "aligned", "defined", "formed", "term",
    "range", "time", "world", "order", "dimensional", "resolution", "resource", "source", "modal",
    "lingual", "norm", "policy", "context", "domain", "distribution", "attention", "friendly",
    "prone", "consuming", "intensive", "agnostic", "independent", "dependent", "related",
    "crafted", "valued", "weighted", "bounded", "centric", "like", "only", "first", "wise", "shot",
    "head", "step", "stage", "layer", "class", "label", "task", "rank", "style", "end", "hoc",
    "made", "built",
];

const SOLID_COMPOUND_PAIRS: &[(&str, &str)] = &[
    ("other", "wise"),
    ("like", "wise"),
    ("clock", "wise"),
    ("side", "wise"),
    ("length", "wise"),
    ("some", "time"),
    ("mean", "time"),
    ("any", "time"),
    ("life", "time"),
    ("day", "time"),
    ("night", "time"),
    ("care", "free"),
    ("up", "scale"),
    ("down", "scale"),
    ("snap", "shot"),
    ("screen", "shot"),
    ("up", "shot"),
    ("foot", "step"),
    ("door", "step"),
    ("back", "stage"),
    ("up", "stage"),
    ("down", "stage"),
    ("life", "style"),
    ("hair", "style"),
    ("home", "made"),
    ("war", "like"),
    ("life", "like"),
    ("child", "like"),
    ("god", "like"),
    ("non", "sense"),
];

const HYPHEN_COMPOUND_PAIRS: &[(&str, &str)] = &[
    ("in", "context"),
    ("in", "domain"),
    ("in", "distribution"),
    ("in", "place"),
    ("in", "house"),
    ("in", "memory"),
    ("in", "depth"),
    ("ad", "hoc"),
    ("on", "policy"),
    ("off", "policy"),
    ("co", "attention"),
    ("co", "training"),
    ("co", "occurrence"),
    ("co", "author"),
    ("re", "ranking"),
    ("re", "weighting"),
    ("inter", "class"),
    ("intra", "class"),
    ("inter", "layer"),
    ("intra", "layer"),
    ("pre", "trained"),
    ("pre", "training"),
    ("pre", "built"),
    ("pre", "defined"),
    ("pre", "existing"),
    ("post", "hoc"),
    ("post", "training"),
    ("post", "processing"),
    ("out", "group"),
    ("in", "group"),
];

const HYPHEN_CHAIN_CONNECTORS: &[&str] = &[
    "of", "to", "by", "the", "and", "or", "in", "for", "at", "on", "a", "an", "per", "as",
];

/// PDF 论文文本整理入口（纯函数，不截断长度）。
pub(crate) fn clean_pdf_text(raw: &str) -> PdfCleanupResult {
    let lf_raw = normalize_line_endings(raw);
    let baseline = lf_raw.trim();

    let mut preprocessed = String::with_capacity(lf_raw.len());
    for c in lf_raw.chars() {
        match c {
            '\u{200b}' | '\u{200c}' | '\u{200d}' | '\u{feff}' => {}
            '\u{3000}' | '\u{00a0}' => preprocessed.push(' '),
            _ => preprocessed.push(c),
        }
    }

    if preprocessed.trim().is_empty() {
        return PdfCleanupResult {
            raw: raw.to_string(),
            cleaned: String::new(),
            changed: false,
            stats: PdfCleanupStats::default(),
        };
    }

    let mut stats = PdfCleanupStats::default();
    let (with_placeholders, formulas) = extract_formulas(&preprocessed);
    stats.preserved_formulas += formulas.len();

    let paragraphs = split_paragraphs(&with_placeholders);
    if paragraphs.is_empty() {
        return PdfCleanupResult {
            raw: raw.to_string(),
            cleaned: String::new(),
            changed: false,
            stats: PdfCleanupStats::default(),
        };
    }
    if paragraphs.len() > 1 {
        stats.preserved_paragraphs = paragraphs.len() - 1;
    }

    let mut cleaned_paragraphs = Vec::with_capacity(paragraphs.len());
    for para_lines in paragraphs {
        cleaned_paragraphs.push(process_paragraph(&para_lines, &formulas, &mut stats));
    }

    let joined = cleaned_paragraphs.join("\n\n");
    let cleaned = restore_formulas(&joined, &formulas);
    let changed = !cleaned.is_empty() && cleaned != baseline;

    PdfCleanupResult {
        raw: raw.to_string(),
        cleaned,
        changed,
        stats,
    }
}

/// 划词文本清洗便捷入口：复用 PDF 整理引擎，空壳返回 `None`，保留 5000 字符截断上限。
/// （`show_card` 与 `screenshot_finish` 直接复用 `clean_pdf_text` 结果以同时生成 `raw_text`，避免重复整理）
#[allow(dead_code)]
pub(crate) fn normalize_selection(raw: &str) -> Option<String> {
    let res = clean_pdf_text(raw);
    finalize_selection(&res)
}

/// 将 `PdfCleanupResult` 转为划词/截图可用的最终文本（空壳拦截 + 5000 字符截断）。
pub(crate) fn finalize_selection(res: &PdfCleanupResult) -> Option<String> {
    if res.cleaned.is_empty() {
        return None;
    }
    Some(cap_length(&res.cleaned))
}

/// 仅当整理结果与 trim 原文不同时返回供前端预览/还原的原文（统一 LF 并限制长度）。
pub(crate) fn raw_text_for_restore(
    raw: &str,
    res: &PdfCleanupResult,
    final_text: &str,
) -> Option<String> {
    if !res.changed {
        return None;
    }
    let lf = normalize_line_endings(raw);
    let trimmed = lf.trim();
    if trimmed.is_empty() {
        return None;
    }
    let capped = cap_length(trimmed);
    if capped == final_text {
        return None;
    }
    Some(capped)
}

fn normalize_line_endings(s: &str) -> String {
    if !s.contains('\r') {
        return s.to_string();
    }
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\r' {
            if chars.peek() == Some(&'\n') {
                chars.next();
            }
            out.push('\n');
        } else {
            out.push(c);
        }
    }
    out
}

fn is_escaped(chars: &[char], idx: usize) -> bool {
    let mut backslashes = 0usize;
    let mut j = idx;
    while j > 0 && chars[j - 1] == '\\' {
        backslashes += 1;
        j -= 1;
    }
    backslashes % 2 == 1
}

fn matches_slice(chars: &[char], idx: usize, pat: &[char]) -> bool {
    idx + pat.len() <= chars.len() && &chars[idx..idx + pat.len()] == pat
}

fn has_blank_line_between(chars: &[char], start: usize, end: usize) -> bool {
    let mut i = start;
    while i < end {
        if chars[i] == '\n' {
            let mut j = i + 1;
            while j < end && (chars[j] == ' ' || chars[j] == '\t') {
                j += 1;
            }
            if j < end && chars[j] == '\n' {
                return true;
            }
        }
        i += 1;
    }
    false
}

/// 抽取块级公式（`$$...$$`、`\[...\]`、`\begin{env}...\end{env}`）与行内公式（`$...$`、`\(...\)`）
fn extract_formulas(input: &str) -> (String, Vec<String>) {
    let chars: Vec<char> = input.chars().collect();
    let begin_pat: Vec<char> = "\\begin{".chars().collect();
    let mut out = String::with_capacity(input.len());
    let mut formulas = Vec::new();
    let mut i = 0;

    while i < chars.len() {
        // 1. \begin{env} ... \end{env}
        if chars[i] == '\\' && !is_escaped(&chars, i) && matches_slice(&chars, i, &begin_pat) {
            let name_start = i + begin_pat.len();
            let mut name_end = name_start;
            while name_end < chars.len() && chars[name_end] != '}' && chars[name_end] != '\n' {
                name_end += 1;
            }
            if name_end < chars.len() && chars[name_end] == '}' {
                let env: String = chars[name_start..name_end].iter().collect();
                if MATH_ENVS.contains(&env.as_str()) {
                    let open_tag: Vec<char> = format!("\\begin{{{env}}}").chars().collect();
                    let close_tag: Vec<char> = format!("\\end{{{env}}}").chars().collect();
                    let mut depth = 1usize;
                    let mut j = name_end + 1;
                    let mut found_end = None;
                    while j < chars.len() {
                        if chars[j] == '\\' && !is_escaped(&chars, j) {
                            if matches_slice(&chars, j, &open_tag) {
                                depth += 1;
                                j += open_tag.len();
                                continue;
                            }
                            if matches_slice(&chars, j, &close_tag) {
                                depth -= 1;
                                j += close_tag.len();
                                if depth == 0 {
                                    found_end = Some(j);
                                    break;
                                }
                                continue;
                            }
                        }
                        j += 1;
                    }
                    if let Some(end) = found_end {
                        let content: String = chars[i..end].iter().collect();
                        let id = formulas.len();
                        formulas.push(content);
                        out.push(PH_OPEN);
                        out.push('B');
                        out.push_str(&id.to_string());
                        out.push(PH_CLOSE);
                        i = end;
                        continue;
                    }
                }
            }
        }

        // 2. \[ ... \]
        if chars[i] == '\\'
            && !is_escaped(&chars, i)
            && i + 1 < chars.len()
            && chars[i + 1] == '['
        {
            let mut j = i + 2;
            let mut found_end = None;
            while j + 1 < chars.len() {
                if chars[j] == '\\' && !is_escaped(&chars, j) && chars[j + 1] == ']' {
                    found_end = Some(j + 2);
                    break;
                }
                j += 1;
            }
            if let Some(end) = found_end {
                let content: String = chars[i..end].iter().collect();
                let id = formulas.len();
                formulas.push(content);
                out.push(PH_OPEN);
                out.push('B');
                out.push_str(&id.to_string());
                out.push(PH_CLOSE);
                i = end;
                continue;
            }
        }

        // 3. $$ ... $$
        if chars[i] == '$'
            && !is_escaped(&chars, i)
            && i + 1 < chars.len()
            && chars[i + 1] == '$'
        {
            let mut j = i + 2;
            let mut found_end = None;
            while j + 1 < chars.len() {
                if chars[j] == '$' && !is_escaped(&chars, j) && chars[j + 1] == '$' {
                    if j > i + 2 {
                        found_end = Some(j + 2);
                    }
                    break;
                }
                j += 1;
            }
            if let Some(end) = found_end {
                let content: String = chars[i..end].iter().collect();
                let id = formulas.len();
                formulas.push(content);
                out.push(PH_OPEN);
                out.push('B');
                out.push_str(&id.to_string());
                out.push(PH_CLOSE);
                i = end;
                continue;
            }
        }

        // 4. \( ... \)
        if chars[i] == '\\'
            && !is_escaped(&chars, i)
            && i + 1 < chars.len()
            && chars[i + 1] == '('
        {
            let mut j = i + 2;
            let mut found_end = None;
            while j + 1 < chars.len() {
                if chars[j] == '\\' && !is_escaped(&chars, j) && chars[j + 1] == ')' {
                    if !has_blank_line_between(&chars, i + 2, j) {
                        found_end = Some(j + 2);
                    }
                    break;
                }
                j += 1;
            }
            if let Some(end) = found_end {
                let content: String = chars[i..end].iter().collect();
                let id = formulas.len();
                formulas.push(content);
                out.push(PH_OPEN);
                out.push('I');
                out.push_str(&id.to_string());
                out.push(PH_CLOSE);
                i = end;
                continue;
            }
        }

        // 5. $ ... $（单美元行内公式，避开 $5 / $10 等货币金额）
        if chars[i] == '$'
            && !is_escaped(&chars, i)
            && i + 1 < chars.len()
            && chars[i + 1] != '$'
            && !matches!(chars[i + 1], ' ' | '\t' | '\n')
        {
            let mut j = i + 1;
            let mut found_end = None;
            while j < chars.len() {
                if chars[j] == '\n' {
                    let mut k = j + 1;
                    while k < chars.len() && (chars[k] == ' ' || chars[k] == '\t') {
                        k += 1;
                    }
                    if k < chars.len() && chars[k] == '\n' {
                        break; // 不跨段落空行
                    }
                }
                if chars[j] == '$' && !is_escaped(&chars, j) {
                    let next_is_dollar = j + 1 < chars.len() && chars[j + 1] == '$';
                    let next_is_digit = j + 1 < chars.len() && chars[j + 1].is_ascii_digit();
                    let prev_is_ws = matches!(chars[j - 1], ' ' | '\t' | '\n');
                    if !next_is_dollar && !next_is_digit && !prev_is_ws && j > i + 1 {
                        found_end = Some(j + 1);
                        break;
                    }
                    if next_is_dollar {
                        j += 2;
                        continue;
                    }
                }
                j += 1;
            }
            if let Some(end) = found_end {
                let content: String = chars[i..end].iter().collect();
                let id = formulas.len();
                formulas.push(content);
                out.push(PH_OPEN);
                out.push('I');
                out.push_str(&id.to_string());
                out.push(PH_CLOSE);
                i = end;
                continue;
            }
        }

        out.push(chars[i]);
        i += 1;
    }

    (out, formulas)
}

fn split_paragraphs(s: &str) -> Vec<Vec<&str>> {
    let mut paragraphs = Vec::new();
    let mut current: Vec<&str> = Vec::new();
    for line in s.split('\n') {
        if line.trim().is_empty() {
            if !current.is_empty() {
                paragraphs.push(current);
                current = Vec::new();
            }
        } else {
            current.push(line);
        }
    }
    if !current.is_empty() {
        paragraphs.push(current);
    }
    paragraphs
}

fn parse_single_placeholder(s: &str) -> Option<(bool, usize)> {
    let inner = s.strip_prefix(PH_OPEN)?.strip_suffix(PH_CLOSE)?;
    if inner.contains(PH_OPEN) || inner.contains(PH_CLOSE) {
        return None;
    }
    let mut chars = inner.chars();
    let tag = chars.next()?;
    let is_block = match tag {
        'B' => true,
        'I' => false,
        _ => return None,
    };
    let idx: usize = chars.as_str().parse().ok()?;
    Some((is_block, idx))
}

/// 判断末尾是否存在公式编号，如 ` (1)`、` (2.3)`、` (A.1)`。
fn split_trailing_eq_number(s: &str) -> (&str, bool) {
    let t = s.trim();
    let Some(before_close) = t.strip_suffix(')') else {
        return (t, false);
    };
    let Some(open_pos) = before_close.rfind('(') else {
        return (t, false);
    };
    if open_pos == 0 {
        return (t, false);
    }
    let prefix = &before_close[..open_pos];
    if !prefix.ends_with(' ') && !prefix.ends_with('\t') {
        return (t, false);
    }
    let tag = &before_close[open_pos + 1..];
    if tag.is_empty() || tag.len() > 10 {
        return (t, false);
    }
    let valid_numeric = !tag.starts_with('.')
        && !tag.ends_with('.')
        && !tag.contains("..")
        && tag.chars().all(|c| c.is_ascii_digit() || c == '.');
    let valid_appendix = {
        let mut cs = tag.chars();
        matches!(cs.next(), Some(c) if c.is_ascii_uppercase())
            && cs.next() == Some('.')
            && !cs.as_str().is_empty()
            && cs.as_str().chars().all(|c| c.is_ascii_digit())
    };
    if !(valid_numeric || valid_appendix) {
        return (t, false);
    }
    let body = prefix.trim_end();
    if body.is_empty() {
        return (t, false);
    }
    (body, true)
}

fn is_strong_math_char(c: char) -> bool {
    matches!(
        c,
        '=' | '∑'
            | '∫'
            | '∏'
            | '≤'
            | '≥'
            | '≠'
            | '≈'
            | '∈'
            | '∉'
            | '→'
            | '⇒'
            | '⇔'
            | '↔'
            | '←'
            | '±'
            | '∓'
            | '∂'
            | '∇'
            | '√'
            | '∞'
            | '∀'
            | '∃'
            | '∝'
            | '≡'
            | '⊗'
            | '⊕'
            | '⊂'
            | '⊆'
            | '∪'
            | '∩'
            | '−'
    )
}

fn is_greek_letter(c: char) -> bool {
    matches!(c as u32, 0x0391..=0x03C9)
}

fn has_latex_math_cmd(s: &str) -> bool {
    let chars: Vec<char> = s.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '\\' {
            let start = i + 1;
            let mut end = start;
            while end < chars.len() && chars[end].is_ascii_alphabetic() {
                end += 1;
            }
            if end > start {
                let cmd: String = chars[start..end].iter().collect();
                if LATEX_MATH_CMDS.contains(&cmd.as_str()) {
                    return true;
                }
            }
            i = end;
        } else {
            i += 1;
        }
    }
    false
}

fn contains_math_operator(s: &str) -> bool {
    s.chars().any(is_strong_math_char) || has_latex_math_cmd(s)
}

fn has_basic_math_syntax(s: &str) -> bool {
    contains_math_operator(s)
        || s.contains(PH_OPEN)
        || s.chars().any(|c| {
            matches!(c, '+' | '-' | '*' | '/' | '^' | '_' | '<' | '>' | '|' | '×' | '·' | '∼')
                || is_greek_letter(c)
        })
}

fn is_cjk_letter(c: char) -> bool {
    matches!(
        c as u32,
        0x1100..=0x115F
            | 0x3040..=0x30FF
            | 0x3400..=0x4DBF
            | 0x4E00..=0x9FFF
            | 0xAC00..=0xD7A3
            | 0xF900..=0xFAFF
            | 0x20000..=0x3FFFD
    )
}

fn analyze_formula_body(body: &str) -> (usize, usize, bool) {
    let chars: Vec<char> = body.chars().collect();
    let mut prose_words = 0usize;
    let mut cjk_chars = 0usize;
    let mut i = 0;

    while i < chars.len() {
        if chars[i] == PH_OPEN {
            while i < chars.len() && chars[i] != PH_CLOSE {
                i += 1;
            }
            if i < chars.len() {
                i += 1;
            }
            continue;
        }
        if chars[i] == '\\' {
            i += 1;
            while i < chars.len() && chars[i].is_ascii_alphabetic() {
                i += 1;
            }
            continue;
        }
        if is_cjk_letter(chars[i]) {
            cjk_chars += 1;
            i += 1;
            continue;
        }
        if chars[i].is_ascii_alphanumeric() || chars[i] == '_' {
            let start = i;
            while i < chars.len() && (chars[i].is_ascii_alphanumeric() || chars[i] == '_') {
                i += 1;
            }
            let prev_char = if start > 0 { Some(chars[start - 1]) } else { None };
            let next_char = if i < chars.len() { Some(chars[i]) } else { None };
            let token: String = chars[start..i].iter().collect();
            let pure_alpha = token.chars().all(|c| c.is_ascii_alphabetic());
            let all_upper = token.chars().all(|c| c.is_ascii_uppercase());
            let is_script = matches!(prev_char, Some('^' | '_')) || matches!(next_char, Some('^' | '_'));
            let is_fn_call = next_char == Some('(');
            if pure_alpha && token.len() >= 2 && !all_upper && !is_script && !is_fn_call {
                let lower = token.to_ascii_lowercase();
                if !MATH_FUNC_WORDS.contains(&lower.as_str()) {
                    prose_words += 1;
                }
            }
            continue;
        }
        i += 1;
    }

    // 检查是否以普通英文连接词/介词收尾（典型折行散文特征）
    let mut ends_with_connector = false;
    if let Some(last) = chars.last() {
        if last.is_ascii_alphabetic() {
            let mut start = chars.len();
            while start > 0 && chars[start - 1].is_ascii_alphabetic() {
                start -= 1;
            }
            let word: String = chars[start..].iter().collect();
            if word.chars().all(|c| c.is_ascii_lowercase())
                && PROSE_CONNECTORS.contains(&word.as_str())
            {
                ends_with_connector = true;
            }
        }
    }

    (prose_words, cjk_chars, ends_with_connector)
}

fn classify_line(line: &str, formulas: &[String]) -> (LineKind, bool) {
    let t = line.trim();
    if t.is_empty() {
        return (LineKind::Prose, false);
    }

    let (body, has_eq_num) = split_trailing_eq_number(t);
    let body = body.trim();

    if let Some((is_block, idx)) = parse_single_placeholder(body) {
        if is_block {
            return (LineKind::BlockFormula, false);
        }
        if let Some(content) = formulas.get(idx) {
            if has_eq_num || contains_math_operator(content) {
                return (LineKind::StandaloneFormula, false);
            }
        }
        return (LineKind::Prose, false);
    }

    let has_strong = contains_math_operator(body);
    let has_basic = has_basic_math_syntax(body);
    let (prose_words, cjk_chars, ends_with_connector) = analyze_formula_body(body);
    let already_has_placeholder = body.contains(PH_OPEN);

    if has_eq_num && has_basic && prose_words <= 3 && cjk_chars <= 2 {
        return (LineKind::StandaloneFormula, !already_has_placeholder);
    }

    if has_strong && prose_words <= 2 && cjk_chars == 0 && !ends_with_connector {
        return (LineKind::StandaloneFormula, !already_has_placeholder);
    }

    // 多行公式续行（例如 `+ a_3 - a_4` 或 `a_1 + a_2 -`）
    if prose_words == 0 && cjk_chars == 0 && !body.is_empty() {
        let starts_op = body.starts_with('+') || body.starts_with('-') || body.starts_with('−');
        let ends_op = body.ends_with('+') || body.ends_with('-') || body.ends_with('−');
        let has_var = body.chars().any(|c| c.is_ascii_alphanumeric() || is_greek_letter(c));
        let has_inner_op = body
            .chars()
            .any(|c| matches!(c, '+' | '-' | '−' | '*' | '/' | '^' | '_' | '×' | '·'));
        let op_count = body
            .chars()
            .filter(|c| matches!(c, '+' | '-' | '−' | '*' | '/' | '^' | '_' | '×' | '·'))
            .count();
        if (starts_op || ends_op) && has_var && has_inner_op && (op_count >= 2 || body.contains(' ')) {
            return (LineKind::StandaloneFormula, !already_has_placeholder);
        }
    }

    if is_list_item_line(t) {
        return (LineKind::ListItem, false);
    }

    (LineKind::Prose, false)
}

fn is_list_item_line(t: &str) -> bool {
    for prefix in ["- ", "• ", "· ", "▪ ", "◦ ", "– ", "* "] {
        if let Some(rest) = t.strip_prefix(prefix) {
            if !rest.trim().is_empty() {
                return true;
            }
        }
    }

    let chars: Vec<char> = t.chars().collect();
    // 1. / 12. / 1)
    let mut d = 0;
    while d < chars.len() && d < 3 && chars[d].is_ascii_digit() {
        d += 1;
    }
    if d > 0
        && d + 1 < chars.len()
        && (chars[d] == '.' || chars[d] == ')')
        && chars[d + 1] == ' '
        && chars[d + 2..].iter().any(|c| !c.is_whitespace())
    {
        return true;
    }

    // (1) / (12) / (a) / (A)
    if chars.first() == Some(&'(') {
        let mut j = 1;
        let mut digits = 0;
        let mut letters = 0;
        while j < chars.len() && chars[j] != ')' && j <= 4 {
            if chars[j].is_ascii_digit() {
                digits += 1;
            } else if chars[j].is_ascii_alphabetic() {
                letters += 1;
            } else {
                break;
            }
            j += 1;
        }
        let valid_marker = (digits >= 1 && digits <= 3 && letters == 0)
            || (letters == 1 && digits == 0);
        if valid_marker
            && j + 1 < chars.len()
            && chars[j] == ')'
            && chars[j + 1] == ' '
            && chars[j + 2..].iter().any(|c| !c.is_whitespace())
        {
            return true;
        }
    }

    false
}

fn process_paragraph(
    lines: &[&str],
    formulas: &[String],
    stats: &mut PdfCleanupStats,
) -> String {
    let mut kinds = Vec::with_capacity(lines.len());
    for &line in lines {
        let (kind, is_new_formula) = classify_line(line, formulas);
        if is_new_formula {
            stats.preserved_formulas += 1;
        }
        kinds.push(kind);
    }

    let mut out_lines: Vec<(LineKind, String)> = Vec::new();
    for (idx, &raw_line) in lines.iter().enumerate() {
        let trimmed = raw_line.trim();
        let kind = kinds[idx];
        let has_more_lines = idx + 1 < lines.len();

        let Some((prev_kind, prev_buf)) = out_lines.last_mut() else {
            out_lines.push((kind, trimmed.to_string()));
            continue;
        };

        let prev_is_formula = matches!(*prev_kind, LineKind::BlockFormula | LineKind::StandaloneFormula);
        let curr_is_formula = matches!(kind, LineKind::BlockFormula | LineKind::StandaloneFormula);

        if prev_is_formula || curr_is_formula || kind == LineKind::ListItem {
            out_lines.push((kind, trimmed.to_string()));
            continue;
        }

        join_prose_line(prev_buf, trimmed, has_more_lines, stats);
    }

    let mut finalized = Vec::with_capacity(out_lines.len());
    for (kind, text) in out_lines {
        if matches!(kind, LineKind::BlockFormula | LineKind::StandaloneFormula) {
            finalized.push(text);
        } else {
            finalized.push(finalize_prose_line(&text, stats));
        }
    }

    finalized.join("\n")
}

fn join_prose_line(
    prev: &mut String,
    next: &str,
    next_has_following_line: bool,
    stats: &mut PdfCleanupStats,
) {
    if next.is_empty() {
        return;
    }

    // 1. 软连字符断词（U+00AD）：始终丢弃软连字符并无缝拼接
    if prev.ends_with('\u{00ad}') {
        let without_shy = &prev[..prev.len() - '\u{00ad}'.len_utf8()];
        let prev_char = without_shy.chars().next_back();
        let next_char = next.chars().next();
        if matches!((prev_char, next_char), (Some(a), Some(b)) if a.is_alphanumeric() && b.is_alphanumeric())
        {
            prev.pop();
            prev.push_str(next);
            stats.merged_hyphens += 1;
            stats.joined_lines += 1;
            return;
        }
    }

    // 2. 连字符断行（`-` 或 Unicode 连字符 `\u{2010}`）
    let trailing_hyphen = prev
        .chars()
        .next_back()
        .filter(|&c| c == '-' || c == '\u{2010}');
    if let Some(hyph) = trailing_hyphen {
        let before_hyph = &prev[..prev.len() - hyph.len_utf8()];
        let char_before = before_hyph.chars().next_back();
        let char_after = next.chars().next();

        // `$x$-` + `axis` 这类紧跟行内公式的连字符始终保留
        if char_before == Some(PH_CLOSE)
            && matches!(char_after, Some(c) if c.is_ascii_alphanumeric())
        {
            prev.push_str(next);
            stats.preserved_hyphens += 1;
            stats.joined_lines += 1;
            return;
        }

        if matches!((char_before, char_after), (Some(a), Some(b)) if a.is_ascii_alphanumeric() && b.is_ascii_alphanumeric())
        {
            let left_token = extract_left_token(before_hyph);
            let right_token = extract_right_token(next, next_has_following_line);
            if should_preserve_hyphen(left_token, right_token) {
                prev.push_str(next);
                stats.preserved_hyphens += 1;
            } else {
                prev.pop();
                prev.push_str(next);
                stats.merged_hyphens += 1;
            }
            stats.joined_lines += 1;
            return;
        }
    }

    // 3. 普通段内断行合并：双侧宽字符（CJK/假名/谚文/全角标点）不补空格，其余补单空格
    let wide_pair = matches!(
        (prev.chars().next_back(), next.chars().next()),
        (Some(a), Some(b)) if is_wide(a) && is_wide(b)
    );
    if !wide_pair {
        prev.push(' ');
    }
    prev.push_str(next);
    stats.joined_lines += 1;
}

fn extract_left_token(before_hyph: &str) -> &str {
    let raw_tok = before_hyph
        .rsplit(|c: char| c.is_whitespace())
        .next()
        .unwrap_or("");
    raw_tok.trim_start_matches(|c: char| !c.is_ascii_alphanumeric())
}

fn extract_right_token(next: &str, has_following_line: bool) -> &str {
    let raw_tok = next
        .split(|c: char| c.is_whitespace())
        .next()
        .unwrap_or("");
    let trimmed_punct = raw_tok.trim_end_matches(|c: char| {
        !c.is_ascii_alphanumeric() && c != '-' && c != '\u{2010}'
    });
    if let Some(stem) = trimmed_punct
        .strip_suffix('-')
        .or_else(|| trimmed_punct.strip_suffix('\u{2010}'))
    {
        if has_following_line {
            let lower = stem.to_ascii_lowercase();
            if HYPHEN_CHAIN_CONNECTORS.contains(&lower.as_str()) {
                return trimmed_punct; // 保留末尾连字符标记（如 `state-\nof-\nthe-art`）
            }
        }
        return stem;
    }
    trimmed_punct
}

fn should_preserve_hyphen(left: &str, right: &str) -> bool {
    if left.is_empty() || right.is_empty() {
        return false;
    }

    // 规则 1：多连字符复合词（state-of-the-\nart / state-\nof-the-art / state-of-\nthe-art / end-to-\nend）
    if left.contains('-')
        || left.contains('\u{2010}')
        || right.contains('-')
        || right.contains('\u{2010}')
    {
        return true;
    }

    // 规则 2：含数字（GPT-\n4、3-\nD、2-\nlayer、L1-\nnorm）
    if left.chars().any(|c| c.is_ascii_digit()) || right.chars().any(|c| c.is_ascii_digit()) {
        return true;
    }

    // 规则 3：单字母前缀/后缀（k-means、n-gram、U-Net、x-axis、type-A）
    if left.chars().count() == 1 || right.chars().count() == 1 {
        return true;
    }

    let left_all_upper = left.chars().all(|c| c.is_ascii_uppercase());
    let right_all_upper = right.chars().all(|c| c.is_ascii_uppercase());
    let right_starts_upper = right.chars().next().is_some_and(|c| c.is_ascii_uppercase());
    let right_has_lower = right.chars().any(|c| c.is_ascii_lowercase());

    // 规则 4：大小写组合（non-\nEuclidean、Self-\nAttention、GPT-\nNeo、BERT-\nbased）
    if right_starts_upper && !(left_all_upper && right_all_upper) {
        return true;
    }
    if left_all_upper && right_has_lower {
        return true;
    }

    let left_lower = left.to_ascii_lowercase();
    let right_lower = right.to_ascii_lowercase();

    // 规则 5：显式实词碰撞排除（otherwise、sometime、nonsense 等）
    if SOLID_COMPOUND_PAIRS.contains(&(left_lower.as_str(), right_lower.as_str())) {
        return false;
    }

    // 规则 6：显式复合连字符词对（in-context、pre-trained、post-hoc、co-attention 等）
    if HYPHEN_COMPOUND_PAIRS.contains(&(left_lower.as_str(), right_lower.as_str())) {
        return true;
    }

    // 规则 7：高置信连字符前缀（self-\nattention、well-\nknown、non-\nlinear、cross-\nentropy）
    if HYPHEN_PREFIXES.contains(&left_lower.as_str())
        && right_lower.len() >= 3
        && !BARE_SUFFIXES.contains(&right_lower.as_str())
    {
        return true;
    }

    // 规则 8：高置信连字符后缀（attention-\nbased、data-\ndriven、real-\ntime、high-\nlevel）
    if HYPHEN_SUFFIXES.contains(&right_lower.as_str())
        && left_lower.len() >= 2
        && !SOLID_PREFIX_STOPS.contains(&left_lower.as_str())
    {
        return true;
    }

    false
}

/// 清理非公式散文行内的残留软连字符并折叠 3+ 连续对齐空格（保留公式占位符与 1-2 空格原样）。
fn finalize_prose_line(s: &str, stats: &mut PdfCleanupStats) -> String {
    let mut out = String::with_capacity(s.len());
    let mut in_placeholder = false;
    let mut space_run = 0usize;

    let flush_spaces = |out: &mut String, run: &mut usize, stats: &mut PdfCleanupStats| {
        if *run == 0 {
            return;
        }
        if *run >= 3 {
            out.push(' ');
            stats.collapsed_spaces += 1;
        } else {
            for _ in 0..*run {
                out.push(' ');
            }
        }
        *run = 0;
    };

    for c in s.chars() {
        if c == PH_OPEN {
            flush_spaces(&mut out, &mut space_run, stats);
            in_placeholder = true;
            out.push(c);
            continue;
        }
        if in_placeholder {
            out.push(c);
            if c == PH_CLOSE {
                in_placeholder = false;
            }
            continue;
        }
        if c == '\u{00ad}' {
            stats.merged_hyphens += 1;
            continue;
        }
        if c == ' ' {
            space_run += 1;
        } else {
            flush_spaces(&mut out, &mut space_run, stats);
            out.push(c);
        }
    }
    flush_spaces(&mut out, &mut space_run, stats);
    out
}

fn restore_formulas(s: &str, formulas: &[String]) -> String {
    if formulas.is_empty() || !s.contains(PH_OPEN) {
        return s.to_string();
    }
    let chars: Vec<char> = s.chars().collect();
    let mut out = String::with_capacity(s.len());
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == PH_OPEN {
            let mut j = i + 1;
            while j < chars.len() && chars[j] != PH_CLOSE {
                j += 1;
            }
            if j < chars.len() && j > i + 2 {
                let id_str: String = chars[i + 2..j].iter().collect();
                if let Ok(idx) = id_str.parse::<usize>() {
                    if let Some(content) = formulas.get(idx) {
                        out.push_str(content);
                        i = j + 1;
                        continue;
                    }
                }
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

/// 宽字符（CJK/假名/谚文/全角）：中文折行两侧补空格会读出「中文 换行」，故不补
fn is_wide(c: char) -> bool {
    matches!(
        c as u32,
        0x1100..=0x115F
            | 0x2E80..=0x2EFF
            | 0x3000..=0x303F
            | 0x3040..=0x33FF
            | 0x3400..=0x4DBF
            | 0x4E00..=0x9FFF
            | 0xAC00..=0xD7A3
            | 0xF900..=0xFAFF
            | 0xFE30..=0xFE4F
            | 0xFF00..=0xFF60
            | 0xFFE0..=0xFFE6
            | 0x20000..=0x3FFFD
    )
}

/// 长度上限：防整页拖选把卡片和翻译链路拖死
fn cap_length(s: &str) -> String {
    if s.chars().count() <= MAX_SELECTION_CHARS {
        return s.to_string();
    }
    s.chars().take(MAX_SELECTION_CHARS).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blank_selections_are_rejected() {
        assert!(normalize_selection("").is_none());
        assert!(normalize_selection("   \n\t \u{3000}").is_none());
        assert!(normalize_selection("\u{200b}\n").is_none());
        let res = clean_pdf_text("  \r\n\u{200b}\u{3000} ");
        assert_eq!(res.cleaned, "");
        assert!(!res.changed);
        assert_eq!(res.stats, PdfCleanupStats::default());
    }

    #[test]
    fn plain_text_passes_through() {
        assert_eq!(
            normalize_selection("hello world").as_deref(),
            Some("hello world")
        );
        // 中英混排与标点不被动过
        assert_eq!(
            normalize_selection("Rust 语言！").as_deref(),
            Some("Rust 语言！")
        );
        let res = clean_pdf_text("  hello world  ");
        assert_eq!(res.cleaned, "hello world");
        assert!(!res.changed);
    }

    #[test]
    fn pdf_hyphenated_line_breaks_merge_back() {
        // 排版断词：丢弃断行连字符并合并词干
        assert_eq!(
            normalize_selection("some-\nthing important").as_deref(),
            Some("something important")
        );
        assert_eq!(
            normalize_selection("integri-\nty").as_deref(),
            Some("integrity")
        );
        // 真实复合词（well-known 等）跨行时保留原有连字符，避免误拼成 wellknown
        assert_eq!(
            normalize_selection("well-\nknown brand").as_deref(),
            Some("well-known brand")
        );
        // 行内连字符完全不受影响
        assert_eq!(
            normalize_selection("well-known brand").as_deref(),
            Some("well-known brand")
        );
    }

    #[test]
    fn integri_ty_variants_and_soft_hyphens_merge() {
        let r1 = clean_pdf_text("data integri-\nty check");
        assert_eq!(r1.cleaned, "data integrity check");
        assert!(r1.changed);
        assert_eq!(r1.stats.merged_hyphens, 1);
        assert_eq!(r1.stats.joined_lines, 1);

        // 含行尾/行首空白与 CRLF
        let r2 = clean_pdf_text("integri-  \r\n  ty.");
        assert_eq!(r2.cleaned, "integrity.");
        assert!(r2.changed);
        assert_eq!(r2.stats.merged_hyphens, 1);

        // 软连字符（跨行与行内）
        let r3 = clean_pdf_text("integri\u{00ad}\nty and some\u{00ad}thing");
        assert_eq!(r3.cleaned, "integrity and something");
        assert!(r3.changed);
        assert_eq!(r3.stats.merged_hyphens, 2);
    }

    #[test]
    fn preserves_real_hyphens_inline_and_across_lines() {
        // 行内 state-of-the-art 保持不变且 changed = false
        let inline = clean_pdf_text("This is a state-of-the-art method.");
        assert_eq!(inline.cleaned, "This is a state-of-the-art method.");
        assert!(!inline.changed);

        // 跨行多连字符变体全部保留原有连字符
        for case in [
            "state-of-the-\nart",
            "state-\nof-the-art",
            "state-of-\nthe-art",
            "state-\nof-\nthe-art",
        ] {
            let r = clean_pdf_text(case);
            assert_eq!(r.cleaned, "state-of-the-art", "case={case:?}");
            assert!(r.changed);
            assert_eq!(r.stats.merged_hyphens, 0);
            assert!(r.stats.preserved_hyphens >= 1);
        }

        // 常见复合词/后缀/大小写数字组合保留原有连字符
        let cases = [
            ("end-to-\nend", "end-to-end"),
            ("attention-\nbased", "attention-based"),
            ("self-\nattention", "self-attention"),
            ("non-\nEuclidean", "non-Euclidean"),
            ("GPT-\n4", "GPT-4"),
            ("3-\nD", "3-D"),
            ("pre-\ntrained", "pre-trained"),
            ("in-\ncontext", "in-context"),
        ];
        for (input, expected) in cases {
            let r = clean_pdf_text(input);
            assert_eq!(r.cleaned, expected, "input={input:?}");
            assert!(r.changed);
            assert_eq!(r.stats.preserved_hyphens, 1, "input={input:?}");
            assert_eq!(r.stats.merged_hyphens, 0, "input={input:?}");
        }

        // 实词碰撞不被误判成复合连字符（unknown / resource / otherwise）
        assert_eq!(clean_pdf_text("un-\nknown").cleaned, "unknown");
        assert_eq!(clean_pdf_text("re-\nsource").cleaned, "resource");
        assert_eq!(clean_pdf_text("other-\nwise").cleaned, "otherwise");
    }

    #[test]
    fn single_newline_becomes_space_double_stays_paragraph() {
        // 终端/PDF 的单换行折叠成空格
        assert_eq!(
            normalize_selection("first line\nsecond line").as_deref(),
            Some("first line second line")
        );
        // 连续两个换行 = 段落分隔，保留
        let r = clean_pdf_text("para one\n\npara two");
        assert_eq!(r.cleaned, "para one\n\npara two");
        assert!(!r.changed);
        assert_eq!(r.stats.preserved_paragraphs, 1);

        // 带空格的空行与多余空行归一为 \n\n
        let r2 = clean_pdf_text("para one\n   \n\npara two\r\n\r\npara three");
        assert_eq!(r2.cleaned, "para one\n\npara two\n\npara three");
        assert!(r2.changed);
        assert_eq!(r2.stats.preserved_paragraphs, 2);
    }

    #[test]
    fn preserves_list_item_boundaries() {
        let input = "Key contributions:\n- First item wraps\nonto second line.\n- Second item.\n1. Step one\ncontinues here.\n(1) Sub item";
        let expected = "Key contributions:\n- First item wraps onto second line.\n- Second item.\n1. Step one continues here.\n(1) Sub item";
        let r = clean_pdf_text(input);
        assert_eq!(r.cleaned, expected);
        assert!(r.changed);
        assert_eq!(r.stats.joined_lines, 2);
    }

    #[test]
    fn preserves_block_inline_and_standalone_formulas() {
        // 块级公式 $$...$$、\[...\]、\begin{equation}...\end{equation}
        let block_input = "Consider the loss\nfunction\n$$\nL(x) = a - b    + c\n$$\nwhere a and\nb are scalars.";
        let block_expected = "Consider the loss function\n$$\nL(x) = a - b    + c\n$$\nwhere a and b are scalars.";
        let r_block = clean_pdf_text(block_input);
        assert_eq!(r_block.cleaned, block_expected);
        assert!(r_block.changed);
        assert_eq!(r_block.stats.preserved_formulas, 1);
        assert_eq!(r_block.stats.joined_lines, 2);

        let env_input = "We optimize\n\\begin{align*}\ny_i &= x_i - \\mu \\\\\nz_i &= y_i / \\sigma\n\\end{align*}\nto stabilize training.";
        let r_env = clean_pdf_text(env_input);
        assert_eq!(r_env.cleaned, env_input);
        assert!(!r_env.changed);
        assert_eq!(r_env.stats.preserved_formulas, 1);

        let bracket_input = "It satisfies\n\\[\na - b = c\n\\]\nfor all inputs.";
        let r_bracket = clean_pdf_text(bracket_input);
        assert_eq!(r_bracket.cleaned, bracket_input);
        assert_eq!(r_bracket.stats.preserved_formulas, 1);

        // 行内公式 $...$ 与 \(...\)：内部空格与负号不动，外围散文照常合并
        let inline_input = "Let $f(x) = x   - 1$ and \\(g(x) = -x\\) be\ndefined on R.";
        let r_inline = clean_pdf_text(inline_input);
        assert_eq!(
            r_inline.cleaned,
            "Let $f(x) = x   - 1$ and \\(g(x) = -x\\) be defined on R."
        );
        assert_eq!(r_inline.stats.preserved_formulas, 2);
        assert_eq!(r_inline.stats.collapsed_spaces, 0);

        // 货币金额不被误判为行内公式
        let currency = clean_pdf_text("It costs $5 and\nsaves $10 per month.");
        assert_eq!(currency.cleaned, "It costs $5 and saves $10 per month.");
        assert_eq!(currency.stats.preserved_formulas, 0);

        // 独立数学公式行（含典型运算符与公式编号 (1)/(2.3)），不误合并、不删负号、不塌对齐空格
        let standalone_input = "The objective is\nL(θ) = ∑ (y_i - ŷ_i)^2    (2.3)\nwhere y_i is the\nground truth.";
        let standalone_expected = "The objective is\nL(θ) = ∑ (y_i - ŷ_i)^2    (2.3)\nwhere y_i is the ground truth.";
        let r_standalone = clean_pdf_text(standalone_input);
        assert_eq!(r_standalone.cleaned, standalone_expected);
        assert_eq!(r_standalone.stats.preserved_formulas, 1);
        assert_eq!(r_standalone.stats.joined_lines, 1);
        assert_eq!(r_standalone.stats.collapsed_spaces, 0);

        // 公式行尾负号不被当成断词连字符删掉
        let minus_end = clean_pdf_text("x_1 = a_1 + a_2 -\na_3 + a_4");
        assert_eq!(minus_end.cleaned, "x_1 = a_1 + a_2 -\na_3 + a_4");
        assert_eq!(minus_end.stats.merged_hyphens, 0);
    }

    #[test]
    fn cjk_line_breaks_join_without_space() {
        assert_eq!(
            normalize_selection("中文\n换行").as_deref(),
            Some("中文换行")
        );
        // 中文与西文之间还是要有空格
        assert_eq!(
            normalize_selection("中文\nEnglish").as_deref(),
            Some("中文 English")
        );
        // 日文假名同样不补空格
        assert_eq!(
            normalize_selection("これは\nテストです").as_deref(),
            Some("これはテストです")
        );
    }

    #[test]
    fn wide_space_runs_collapse_but_indent_kept() {
        // 表格复制的对齐空格（3 个以上）折叠
        let r = clean_pdf_text("name    value");
        assert_eq!(r.cleaned, "name value");
        assert!(r.changed);
        assert_eq!(r.stats.collapsed_spaces, 1);
        // 1-2 个空格可能是缩进语义，保留
        assert_eq!(normalize_selection("a  b").as_deref(), Some("a  b"));
        // 全角空格视同空格参与折叠与 trim
        assert_eq!(normalize_selection("\u{3000}x\u{3000}").as_deref(), Some("x"));
    }

    #[test]
    fn overlong_selection_is_truncated() {
        let raw = "ab".repeat(4000); // 8000 字符
        let out = normalize_selection(&raw).unwrap();
        assert_eq!(out.chars().count(), 5000);
        assert!(out.starts_with("ab"));
        // clean_pdf_text 本身不截断
        assert_eq!(clean_pdf_text(&raw).cleaned.chars().count(), 8000);
    }

    #[test]
    fn cleanup_is_idempotent() {
        let raw = "We present a state-of-the-\nart, self-\nattention method for data integri-\nty.\n\n$$\nL = a - b\n$$\n\nIt improves\naccuracy.";
        let first = clean_pdf_text(raw);
        let second = clean_pdf_text(&first.cleaned);
        assert_eq!(second.cleaned, first.cleaned);
        assert!(!second.changed);
    }

    #[test]
    fn raw_text_for_restore_only_present_when_changed() {
        let unchanged = clean_pdf_text("  hello world  ");
        let final_unchanged = finalize_selection(&unchanged).unwrap();
        assert!(raw_text_for_restore("  hello world  ", &unchanged, &final_unchanged).is_none());

        let changed = clean_pdf_text("  integri-\r\nty  ");
        let final_changed = finalize_selection(&changed).unwrap();
        assert_eq!(final_changed, "integrity");
        assert_eq!(
            raw_text_for_restore("  integri-\r\nty  ", &changed, &final_changed).as_deref(),
            Some("integri-\nty")
        );
    }
}
