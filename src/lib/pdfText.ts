/**
 * 前端同源 PDF 论文文本整理引擎与预览/应用/还原状态机（纯函数，无 Tauri/DOM 依赖）。
 *
 * 与 Rust 端 `src-tauri/src/selection/normalize.rs` 保持一致的清洗规则：
 * - 统一换行、清理零宽字符、处理软连字符与全角空格；
 * - 合并段内单换行（CJK 宽字符间不补空格，其余补单空格）与排版断词（如 `integri-\nty` → `integrity`）；
 * - 保留段落空行、列表项边界、块级/行内/独立数学公式与原有连字符（如 `state-of-the-art`）；
 * - 折叠非公式区 3+ 连续对齐空格。
 */

const PH_OPEN = "\uE000";
const PH_CLOSE = "\uE001";

export interface PdfCleanupStats {
  joined_lines: number;
  merged_hyphens: number;
  preserved_hyphens: number;
  preserved_formulas: number;
  preserved_paragraphs: number;
  collapsed_spaces: number;
}

export interface PdfCleanupResult {
  raw: string;
  cleaned: string;
  changed: boolean;
  stats: PdfCleanupStats;
}

export type PdfCleanupMode = "idle" | "available" | "applied" | "restored";

export interface PdfCleanupState {
  mode: PdfCleanupMode;
  rawText: string;
  cleanedText: string;
  stats: PdfCleanupStats;
  previewOpen: boolean;
}

type LineKind = "blockFormula" | "standaloneFormula" | "listItem" | "prose";

const MATH_ENVS = new Set([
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
]);

const LATEX_MATH_CMDS = new Set([
  "sum",
  "int",
  "prod",
  "frac",
  "sqrt",
  "partial",
  "nabla",
  "leq",
  "le",
  "geq",
  "ge",
  "neq",
  "ne",
  "approx",
  "in",
  "notin",
  "to",
  "rightarrow",
  "Rightarrow",
  "leftrightarrow",
  "Leftrightarrow",
  "leftarrow",
  "pm",
  "mp",
  "cdot",
  "times",
  "infty",
  "forall",
  "exists",
  "subset",
  "subseteq",
  "cup",
  "cap",
  "propto",
  "equiv",
  "sim",
  "otimes",
  "oplus",
  "alpha",
  "beta",
  "gamma",
  "delta",
  "epsilon",
  "varepsilon",
  "theta",
  "vartheta",
  "lambda",
  "mu",
  "nu",
  "xi",
  "pi",
  "rho",
  "sigma",
  "tau",
  "phi",
  "varphi",
  "chi",
  "psi",
  "omega",
  "Gamma",
  "Delta",
  "Theta",
  "Lambda",
  "Xi",
  "Pi",
  "Sigma",
  "Phi",
  "Psi",
  "Omega",
  "mathbf",
  "mathcal",
  "mathbb",
  "mathrm",
  "hat",
  "tilde",
  "bar",
  "vec",
  "arg",
  "max",
  "min",
  "log",
  "exp",
  "lim",
  "sup",
  "inf",
]);

const MATH_FUNC_WORDS = new Set([
  "sin",
  "cos",
  "tan",
  "cot",
  "sec",
  "csc",
  "arcsin",
  "arccos",
  "arctan",
  "sinh",
  "cosh",
  "tanh",
  "log",
  "ln",
  "exp",
  "lim",
  "sup",
  "inf",
  "max",
  "min",
  "arg",
  "argmax",
  "argmin",
  "det",
  "dim",
  "ker",
  "rank",
  "tr",
  "diag",
  "mod",
  "gcd",
  "lcm",
  "sgn",
  "sign",
  "softmax",
  "sigmoid",
  "relu",
  "gelu",
  "var",
  "cov",
  "std",
  "grad",
  "div",
  "curl",
  "dx",
  "dy",
  "dz",
  "dt",
  "du",
  "dv",
  "df",
  "dg",
  "where",
  "if",
  "for",
  "and",
  "or",
  "subject",
  "to",
  "otherwise",
  "st",
]);

const PROSE_CONNECTORS = new Set([
  "and",
  "or",
  "the",
  "a",
  "an",
  "of",
  "in",
  "to",
  "for",
  "with",
  "that",
  "which",
  "is",
  "are",
  "was",
  "were",
  "be",
  "been",
  "by",
  "from",
  "as",
  "at",
  "on",
  "we",
  "our",
  "this",
  "these",
  "those",
  "where",
  "when",
  "if",
  "then",
  "such",
  "into",
  "over",
  "under",
  "between",
  "through",
]);

const BARE_SUFFIXES = new Set([
  "ing",
  "ed",
  "es",
  "er",
  "est",
  "ly",
  "ty",
  "ity",
  "tion",
  "sion",
  "ation",
  "ition",
  "ment",
  "ness",
  "ous",
  "ious",
  "eous",
  "ive",
  "ative",
  "al",
  "ial",
  "ical",
  "ic",
  "able",
  "ible",
  "ize",
  "ise",
  "ized",
  "ised",
  "izing",
  "ising",
  "ization",
  "isation",
  "istic",
  "ary",
  "ory",
  "ent",
  "ant",
  "ence",
  "ance",
  "ism",
  "ist",
  "ish",
  "dom",
  "ship",
  "ful",
  "less",
]);

const HYPHEN_PREFIXES = new Set([
  "self",
  "well",
  "ill",
  "non",
  "cross",
  "zero",
  "few",
  "pseudo",
  "quasi",
  "semi",
]);

const SOLID_PREFIX_STOPS = new Set([
  "a",
  "ab",
  "ad",
  "ar",
  "at",
  "be",
  "co",
  "con",
  "cor",
  "de",
  "dis",
  "e",
  "en",
  "ex",
  "fore",
  "im",
  "in",
  "inter",
  "intra",
  "ir",
  "mis",
  "ob",
  "out",
  "over",
  "per",
  "post",
  "pre",
  "pro",
  "pur",
  "re",
  "sub",
  "super",
  "trans",
  "un",
  "under",
]);

const HYPHEN_SUFFIXES = new Set([
  "based",
  "driven",
  "free",
  "aware",
  "specific",
  "oriented",
  "level",
  "scale",
  "known",
  "grained",
  "tuned",
  "tuning",
  "trained",
  "training",
  "supervised",
  "efficient",
  "invariant",
  "equivariant",
  "preserving",
  "guided",
  "conditioned",
  "aligned",
  "defined",
  "formed",
  "term",
  "range",
  "time",
  "world",
  "order",
  "dimensional",
  "resolution",
  "resource",
  "source",
  "modal",
  "lingual",
  "norm",
  "policy",
  "context",
  "domain",
  "distribution",
  "attention",
  "friendly",
  "prone",
  "consuming",
  "intensive",
  "agnostic",
  "independent",
  "dependent",
  "related",
  "crafted",
  "valued",
  "weighted",
  "bounded",
  "centric",
  "like",
  "only",
  "first",
  "wise",
  "shot",
  "head",
  "step",
  "stage",
  "layer",
  "class",
  "label",
  "task",
  "rank",
  "style",
  "end",
  "hoc",
  "made",
  "built",
]);

const SOLID_COMPOUND_PAIRS = new Set([
  "other|wise",
  "like|wise",
  "clock|wise",
  "side|wise",
  "length|wise",
  "some|time",
  "mean|time",
  "any|time",
  "life|time",
  "day|time",
  "night|time",
  "care|free",
  "up|scale",
  "down|scale",
  "snap|shot",
  "screen|shot",
  "up|shot",
  "foot|step",
  "door|step",
  "back|stage",
  "up|stage",
  "down|stage",
  "life|style",
  "hair|style",
  "home|made",
  "war|like",
  "life|like",
  "child|like",
  "god|like",
  "non|sense",
]);

const HYPHEN_COMPOUND_PAIRS = new Set([
  "in|context",
  "in|domain",
  "in|distribution",
  "in|place",
  "in|house",
  "in|memory",
  "in|depth",
  "ad|hoc",
  "on|policy",
  "off|policy",
  "co|attention",
  "co|training",
  "co|occurrence",
  "co|author",
  "re|ranking",
  "re|weighting",
  "inter|class",
  "intra|class",
  "inter|layer",
  "intra|layer",
  "pre|trained",
  "pre|training",
  "pre|built",
  "pre|defined",
  "pre|existing",
  "post|hoc",
  "post|training",
  "post|processing",
  "out|group",
  "in|group",
]);

const HYPHEN_CHAIN_CONNECTORS = new Set([
  "of",
  "to",
  "by",
  "the",
  "and",
  "or",
  "in",
  "for",
  "at",
  "on",
  "a",
  "an",
  "per",
  "as",
]);

const STRONG_MATH_CHARS = new Set([
  "=",
  "∑",
  "∫",
  "∏",
  "≤",
  "≥",
  "≠",
  "≈",
  "∈",
  "∉",
  "→",
  "⇒",
  "⇔",
  "↔",
  "←",
  "±",
  "∓",
  "∂",
  "∇",
  "√",
  "∞",
  "∀",
  "∃",
  "∝",
  "≡",
  "⊗",
  "⊕",
  "⊂",
  "⊆",
  "∪",
  "∩",
  "−",
]);

const BASIC_MATH_CHARS = new Set([
  "+",
  "-",
  "*",
  "/",
  "^",
  "_",
  "<",
  ">",
  "|",
  "×",
  "·",
  "∼",
]);

const LIST_BULLET_PREFIXES = ["- ", "• ", "· ", "▪ ", "◦ ", "– ", "* "];

export function createEmptyStats(): PdfCleanupStats {
  return {
    joined_lines: 0,
    merged_hyphens: 0,
    preserved_hyphens: 0,
    preserved_formulas: 0,
    preserved_paragraphs: 0,
    collapsed_spaces: 0,
  };
}

function normalizeLineEndings(s: string): string {
  return s.replace(/\r\n?/g, "\n");
}

function isAsciiDigit(c: string): boolean {
  const code = c.charCodeAt(0);
  return code >= 48 && code <= 57;
}

function isAsciiUpper(c: string): boolean {
  const code = c.charCodeAt(0);
  return code >= 65 && code <= 90;
}

function isAsciiLower(c: string): boolean {
  const code = c.charCodeAt(0);
  return code >= 97 && code <= 122;
}

function isAsciiAlpha(c: string): boolean {
  return isAsciiUpper(c) || isAsciiLower(c);
}

function isAsciiAlnum(c: string): boolean {
  return isAsciiAlpha(c) || isAsciiDigit(c);
}

function isUnicodeAlnum(c: string): boolean {
  return /[\p{L}\p{N}]/u.test(c);
}

function isGreekLetter(c: string): boolean {
  const cp = c.codePointAt(0) ?? 0;
  return cp >= 0x0391 && cp <= 0x03c9;
}

function isCjkLetter(c: string): boolean {
  const cp = c.codePointAt(0) ?? 0;
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x3040 && cp <= 0x30ff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  );
}

function isWide(c: string): boolean {
  const cp = c.codePointAt(0) ?? 0;
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0x2eff) ||
    (cp >= 0x3000 && cp <= 0x303f) ||
    (cp >= 0x3040 && cp <= 0x33ff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe4f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  );
}

function isEscaped(chars: string[], idx: number): boolean {
  let backslashes = 0;
  let j = idx;
  while (j > 0 && chars[j - 1] === "\\") {
    backslashes += 1;
    j -= 1;
  }
  return backslashes % 2 === 1;
}

function matchesSlice(chars: string[], idx: number, pat: string[]): boolean {
  if (idx + pat.length > chars.length) return false;
  for (let k = 0; k < pat.length; k += 1) {
    if (chars[idx + k] !== pat[k]) return false;
  }
  return true;
}

function hasBlankLineBetween(chars: string[], start: number, end: number): boolean {
  for (let i = start; i < end; i += 1) {
    if (chars[i] === "\n") {
      let j = i + 1;
      while (j < end && (chars[j] === " " || chars[j] === "\t")) {
        j += 1;
      }
      if (j < end && chars[j] === "\n") {
        return true;
      }
    }
  }
  return false;
}

function extractFormulas(input: string): { text: string; formulas: string[] } {
  const chars = Array.from(input);
  const beginPat = Array.from("\\begin{");
  let out = "";
  const formulas: string[] = [];
  let i = 0;

  while (i < chars.length) {
    // 1. \begin{env} ... \end{env}
    if (chars[i] === "\\" && !isEscaped(chars, i) && matchesSlice(chars, i, beginPat)) {
      const nameStart = i + beginPat.length;
      let nameEnd = nameStart;
      while (nameEnd < chars.length && chars[nameEnd] !== "}" && chars[nameEnd] !== "\n") {
        nameEnd += 1;
      }
      if (nameEnd < chars.length && chars[nameEnd] === "}") {
        const env = chars.slice(nameStart, nameEnd).join("");
        if (MATH_ENVS.has(env)) {
          const openTag = Array.from(`\\begin{${env}}`);
          const closeTag = Array.from(`\\end{${env}}`);
          let depth = 1;
          let j = nameEnd + 1;
          let foundEnd = -1;
          while (j < chars.length) {
            if (chars[j] === "\\" && !isEscaped(chars, j)) {
              if (matchesSlice(chars, j, openTag)) {
                depth += 1;
                j += openTag.length;
                continue;
              }
              if (matchesSlice(chars, j, closeTag)) {
                depth -= 1;
                j += closeTag.length;
                if (depth === 0) {
                  foundEnd = j;
                  break;
                }
                continue;
              }
            }
            j += 1;
          }
          if (foundEnd !== -1) {
            const content = chars.slice(i, foundEnd).join("");
            const id = formulas.length;
            formulas.push(content);
            out += `${PH_OPEN}B${id}${PH_CLOSE}`;
            i = foundEnd;
            continue;
          }
        }
      }
    }

    // 2. \[ ... \]
    if (
      chars[i] === "\\" &&
      !isEscaped(chars, i) &&
      i + 1 < chars.length &&
      chars[i + 1] === "["
    ) {
      let j = i + 2;
      let foundEnd = -1;
      while (j + 1 < chars.length) {
        if (chars[j] === "\\" && !isEscaped(chars, j) && chars[j + 1] === "]") {
          foundEnd = j + 2;
          break;
        }
        j += 1;
      }
      if (foundEnd !== -1) {
        const content = chars.slice(i, foundEnd).join("");
        const id = formulas.length;
        formulas.push(content);
        out += `${PH_OPEN}B${id}${PH_CLOSE}`;
        i = foundEnd;
        continue;
      }
    }

    // 3. $$ ... $$
    if (
      chars[i] === "$" &&
      !isEscaped(chars, i) &&
      i + 1 < chars.length &&
      chars[i + 1] === "$"
    ) {
      let j = i + 2;
      let foundEnd = -1;
      while (j + 1 < chars.length) {
        if (chars[j] === "$" && !isEscaped(chars, j) && chars[j + 1] === "$") {
          if (j > i + 2) {
            foundEnd = j + 2;
          }
          break;
        }
        j += 1;
      }
      if (foundEnd !== -1) {
        const content = chars.slice(i, foundEnd).join("");
        const id = formulas.length;
        formulas.push(content);
        out += `${PH_OPEN}B${id}${PH_CLOSE}`;
        i = foundEnd;
        continue;
      }
    }

    // 4. \( ... \)
    if (
      chars[i] === "\\" &&
      !isEscaped(chars, i) &&
      i + 1 < chars.length &&
      chars[i + 1] === "("
    ) {
      let j = i + 2;
      let foundEnd = -1;
      while (j + 1 < chars.length) {
        if (chars[j] === "\\" && !isEscaped(chars, j) && chars[j + 1] === ")") {
          if (!hasBlankLineBetween(chars, i + 2, j)) {
            foundEnd = j + 2;
          }
          break;
        }
        j += 1;
      }
      if (foundEnd !== -1) {
        const content = chars.slice(i, foundEnd).join("");
        const id = formulas.length;
        formulas.push(content);
        out += `${PH_OPEN}I${id}${PH_CLOSE}`;
        i = foundEnd;
        continue;
      }
    }

    // 5. $ ... $
    if (
      chars[i] === "$" &&
      !isEscaped(chars, i) &&
      i + 1 < chars.length &&
      chars[i + 1] !== "$" &&
      chars[i + 1] !== " " &&
      chars[i + 1] !== "\t" &&
      chars[i + 1] !== "\n"
    ) {
      let j = i + 1;
      let foundEnd = -1;
      while (j < chars.length) {
        if (chars[j] === "\n") {
          let k = j + 1;
          while (k < chars.length && (chars[k] === " " || chars[k] === "\t")) {
            k += 1;
          }
          if (k < chars.length && chars[k] === "\n") {
            break;
          }
        }
        if (chars[j] === "$" && !isEscaped(chars, j)) {
          const nextIsDollar = j + 1 < chars.length && chars[j + 1] === "$";
          const nextIsDigit = j + 1 < chars.length && isAsciiDigit(chars[j + 1]);
          const prevIsWs =
            chars[j - 1] === " " || chars[j - 1] === "\t" || chars[j - 1] === "\n";
          if (!nextIsDollar && !nextIsDigit && !prevIsWs && j > i + 1) {
            foundEnd = j + 1;
            break;
          }
          if (nextIsDollar) {
            j += 2;
            continue;
          }
        }
        j += 1;
      }
      if (foundEnd !== -1) {
        const content = chars.slice(i, foundEnd).join("");
        const id = formulas.length;
        formulas.push(content);
        out += `${PH_OPEN}I${id}${PH_CLOSE}`;
        i = foundEnd;
        continue;
      }
    }

    out += chars[i];
    i += 1;
  }

  return { text: out, formulas };
}

function splitParagraphs(s: string): string[][] {
  const paragraphs: string[][] = [];
  let current: string[] = [];
  for (const line of s.split("\n")) {
    if (line.trim().length === 0) {
      if (current.length > 0) {
        paragraphs.push(current);
        current = [];
      }
    } else {
      current.push(line);
    }
  }
  if (current.length > 0) {
    paragraphs.push(current);
  }
  return paragraphs;
}

function parseSinglePlaceholder(s: string): { isBlock: boolean; idx: number } | null {
  if (!s.startsWith(PH_OPEN) || !s.endsWith(PH_CLOSE)) return null;
  const inner = s.slice(1, -1);
  if (inner.includes(PH_OPEN) || inner.includes(PH_CLOSE) || inner.length < 2) {
    return null;
  }
  const tag = inner[0];
  if (tag !== "B" && tag !== "I") return null;
  const numStr = inner.slice(1);
  if (!/^\d+$/.test(numStr)) return null;
  return { isBlock: tag === "B", idx: Number(numStr) };
}

function splitTrailingEqNumber(s: string): { body: string; hasEqNum: boolean } {
  const t = s.trim();
  if (!t.endsWith(")")) return { body: t, hasEqNum: false };
  const beforeClose = t.slice(0, -1);
  const openPos = beforeClose.lastIndexOf("(");
  if (openPos <= 0) return { body: t, hasEqNum: false };
  const prefix = beforeClose.slice(0, openPos);
  if (!prefix.endsWith(" ") && !prefix.endsWith("\t")) {
    return { body: t, hasEqNum: false };
  }
  const tag = beforeClose.slice(openPos + 1);
  if (tag.length === 0 || tag.length > 10) return { body: t, hasEqNum: false };

  const validNumeric =
    !tag.startsWith(".") &&
    !tag.endsWith(".") &&
    !tag.includes("..") &&
    /^[0-9.]+$/.test(tag);
  const validAppendix = /^[A-Z]\.[0-9]+$/.test(tag);
  if (!validNumeric && !validAppendix) return { body: t, hasEqNum: false };

  const body = prefix.trimEnd();
  if (body.length === 0) return { body: t, hasEqNum: false };
  return { body, hasEqNum: true };
}

function hasLatexMathCmd(s: string): boolean {
  const chars = Array.from(s);
  let i = 0;
  while (i < chars.length) {
    if (chars[i] === "\\") {
      const start = i + 1;
      let end = start;
      while (end < chars.length && isAsciiAlpha(chars[end])) {
        end += 1;
      }
      if (end > start) {
        const cmd = chars.slice(start, end).join("");
        if (LATEX_MATH_CMDS.has(cmd)) return true;
      }
      i = end;
    } else {
      i += 1;
    }
  }
  return false;
}

function containsMathOperator(s: string): boolean {
  for (const c of s) {
    if (STRONG_MATH_CHARS.has(c)) return true;
  }
  return hasLatexMathCmd(s);
}

function hasBasicMathSyntax(s: string): boolean {
  if (containsMathOperator(s) || s.includes(PH_OPEN)) return true;
  for (const c of s) {
    if (BASIC_MATH_CHARS.has(c) || isGreekLetter(c)) return true;
  }
  return false;
}

function analyzeFormulaBody(body: string): {
  proseWords: number;
  cjkChars: number;
  endsWithConnector: boolean;
} {
  const chars = Array.from(body);
  let proseWords = 0;
  let cjkChars = 0;
  let i = 0;

  while (i < chars.length) {
    if (chars[i] === PH_OPEN) {
      while (i < chars.length && chars[i] !== PH_CLOSE) i += 1;
      if (i < chars.length) i += 1;
      continue;
    }
    if (chars[i] === "\\") {
      i += 1;
      while (i < chars.length && isAsciiAlpha(chars[i])) i += 1;
      continue;
    }
    if (isCjkLetter(chars[i])) {
      cjkChars += 1;
      i += 1;
      continue;
    }
    if (isAsciiAlnum(chars[i]) || chars[i] === "_") {
      const start = i;
      while (i < chars.length && (isAsciiAlnum(chars[i]) || chars[i] === "_")) {
        i += 1;
      }
      const prevChar = start > 0 ? chars[start - 1] : null;
      const nextChar = i < chars.length ? chars[i] : null;
      const tokenChars = chars.slice(start, i);
      const pureAlpha = tokenChars.every(isAsciiAlpha);
      const allUpper = tokenChars.every(isAsciiUpper);
      const isScript =
        prevChar === "^" || prevChar === "_" || nextChar === "^" || nextChar === "_";
      const isFnCall = nextChar === "(";
      if (pureAlpha && tokenChars.length >= 2 && !allUpper && !isScript && !isFnCall) {
        const lower = tokenChars.join("").toLowerCase();
        if (!MATH_FUNC_WORDS.has(lower)) {
          proseWords += 1;
        }
      }
      continue;
    }
    i += 1;
  }

  let endsWithConnector = false;
  if (chars.length > 0 && isAsciiAlpha(chars[chars.length - 1])) {
    let start = chars.length;
    while (start > 0 && isAsciiAlpha(chars[start - 1])) {
      start -= 1;
    }
    const wordChars = chars.slice(start);
    const word = wordChars.join("");
    if (wordChars.every(isAsciiLower) && PROSE_CONNECTORS.has(word)) {
      endsWithConnector = true;
    }
  }

  return { proseWords, cjkChars, endsWithConnector };
}

function isListItemLine(t: string): boolean {
  for (const prefix of LIST_BULLET_PREFIXES) {
    if (t.startsWith(prefix) && t.slice(prefix.length).trim().length > 0) {
      return true;
    }
  }
  if (/^\d{1,3}[.)] \S/.test(t)) return true;
  if (/^\((?:\d{1,3}|[a-zA-Z])\) \S/.test(t)) return true;
  return false;
}

function classifyLine(
  line: string,
  formulas: string[]
): { kind: LineKind; isNewFormula: boolean } {
  const t = line.trim();
  if (t.length === 0) return { kind: "prose", isNewFormula: false };

  const { body: rawBody, hasEqNum } = splitTrailingEqNumber(t);
  const body = rawBody.trim();

  const singlePh = parseSinglePlaceholder(body);
  if (singlePh) {
    if (singlePh.isBlock) {
      return { kind: "blockFormula", isNewFormula: false };
    }
    const content = formulas[singlePh.idx];
    if (content && (hasEqNum || containsMathOperator(content))) {
      return { kind: "standaloneFormula", isNewFormula: false };
    }
    return { kind: "prose", isNewFormula: false };
  }

  const hasStrong = containsMathOperator(body);
  const hasBasic = hasBasicMathSyntax(body);
  const { proseWords, cjkChars, endsWithConnector } = analyzeFormulaBody(body);
  const alreadyHasPlaceholder = body.includes(PH_OPEN);

  if (hasEqNum && hasBasic && proseWords <= 3 && cjkChars <= 2) {
    return { kind: "standaloneFormula", isNewFormula: !alreadyHasPlaceholder };
  }

  if (hasStrong && proseWords <= 2 && cjkChars === 0 && !endsWithConnector) {
    return { kind: "standaloneFormula", isNewFormula: !alreadyHasPlaceholder };
  }

  if (proseWords === 0 && cjkChars === 0 && body.length > 0) {
    const startsOp = body.startsWith("+") || body.startsWith("-") || body.startsWith("−");
    const endsOp = body.endsWith("+") || body.endsWith("-") || body.endsWith("−");
    let hasVar = false;
    let opCount = 0;
    for (const c of body) {
      if (isAsciiAlnum(c) || isGreekLetter(c)) hasVar = true;
      if (
        c === "+" ||
        c === "-" ||
        c === "−" ||
        c === "*" ||
        c === "/" ||
        c === "^" ||
        c === "_" ||
        c === "×" ||
        c === "·"
      ) {
        opCount += 1;
      }
    }
    if ((startsOp || endsOp) && hasVar && opCount >= 1 && (opCount >= 2 || body.includes(" "))) {
      return { kind: "standaloneFormula", isNewFormula: !alreadyHasPlaceholder };
    }
  }

  if (isListItemLine(t)) {
    return { kind: "listItem", isNewFormula: false };
  }

  return { kind: "prose", isNewFormula: false };
}

function extractLeftToken(beforeHyph: string): string {
  const parts = beforeHyph.split(/\s+/);
  const rawTok = parts[parts.length - 1] ?? "";
  return rawTok.replace(/^[^A-Za-z0-9]+/, "");
}

function extractRightToken(next: string, hasFollowingLine: boolean): string {
  const rawTok = next.split(/\s+/)[0] ?? "";
  const trimmedPunct = rawTok.replace(/[^A-Za-z0-9\-\u2010]+$/, "");
  if (trimmedPunct.endsWith("-") || trimmedPunct.endsWith("\u2010")) {
    const stem = trimmedPunct.slice(0, -1);
    if (hasFollowingLine && HYPHEN_CHAIN_CONNECTORS.has(stem.toLowerCase())) {
      return trimmedPunct;
    }
    return stem;
  }
  return trimmedPunct;
}

function shouldPreserveHyphen(left: string, right: string): boolean {
  if (!left || !right) return false;

  if (
    left.includes("-") ||
    left.includes("\u2010") ||
    right.includes("-") ||
    right.includes("\u2010")
  ) {
    return true;
  }

  if (/[0-9]/.test(left) || /[0-9]/.test(right)) {
    return true;
  }

  if (Array.from(left).length === 1 || Array.from(right).length === 1) {
    return true;
  }

  const leftAllUpper = /^[A-Z]+$/.test(left);
  const rightAllUpper = /^[A-Z]+$/.test(right);
  const rightStartsUpper = isAsciiUpper(right[0]);
  const rightHasLower = /[a-z]/.test(right);

  if (rightStartsUpper && !(leftAllUpper && rightAllUpper)) {
    return true;
  }
  if (leftAllUpper && rightHasLower) {
    return true;
  }

  const leftLower = left.toLowerCase();
  const rightLower = right.toLowerCase();
  const pairKey = `${leftLower}|${rightLower}`;

  if (SOLID_COMPOUND_PAIRS.has(pairKey)) {
    return false;
  }
  if (HYPHEN_COMPOUND_PAIRS.has(pairKey)) {
    return true;
  }
  if (
    HYPHEN_PREFIXES.has(leftLower) &&
    rightLower.length >= 3 &&
    !BARE_SUFFIXES.has(rightLower)
  ) {
    return true;
  }
  if (
    HYPHEN_SUFFIXES.has(rightLower) &&
    leftLower.length >= 2 &&
    !SOLID_PREFIX_STOPS.has(leftLower)
  ) {
    return true;
  }

  return false;
}

function lastChar(s: string): string | null {
  const arr = Array.from(s);
  return arr.length > 0 ? arr[arr.length - 1] : null;
}

function firstChar(s: string): string | null {
  for (const c of s) return c;
  return null;
}

function joinProseLine(
  prev: string,
  next: string,
  nextHasFollowingLine: boolean,
  stats: PdfCleanupStats
): string {
  if (next.length === 0) return prev;

  // 1. 软连字符断词
  if (prev.endsWith("\u00ad")) {
    const withoutShy = prev.slice(0, -1);
    const a = lastChar(withoutShy);
    const b = firstChar(next);
    if (a && b && isUnicodeAlnum(a) && isUnicodeAlnum(b)) {
      stats.merged_hyphens += 1;
      stats.joined_lines += 1;
      return withoutShy + next;
    }
  }

  // 2. 连字符断行
  if (prev.endsWith("-") || prev.endsWith("\u2010")) {
    const beforeHyph = prev.slice(0, -1);
    const charBefore = lastChar(beforeHyph);
    const charAfter = firstChar(next);

    if (charBefore === PH_CLOSE && charAfter && isAsciiAlnum(charAfter)) {
      stats.preserved_hyphens += 1;
      stats.joined_lines += 1;
      return prev + next;
    }

    if (charBefore && charAfter && isAsciiAlnum(charBefore) && isAsciiAlnum(charAfter)) {
      const leftToken = extractLeftToken(beforeHyph);
      const rightToken = extractRightToken(next, nextHasFollowingLine);
      stats.joined_lines += 1;
      if (shouldPreserveHyphen(leftToken, rightToken)) {
        stats.preserved_hyphens += 1;
        return prev + next;
      }
      stats.merged_hyphens += 1;
      return beforeHyph + next;
    }
  }

  // 3. 普通段内断行合并
  const a = lastChar(prev);
  const b = firstChar(next);
  const widePair = Boolean(a && b && isWide(a) && isWide(b));
  stats.joined_lines += 1;
  return widePair ? prev + next : `${prev} ${next}`;
}

function finalizeProseLine(s: string, stats: PdfCleanupStats): string {
  let out = "";
  let inPlaceholder = false;
  let spaceRun = 0;

  const flushSpaces = () => {
    if (spaceRun === 0) return;
    if (spaceRun >= 3) {
      out += " ";
      stats.collapsed_spaces += 1;
    } else {
      out += " ".repeat(spaceRun);
    }
    spaceRun = 0;
  };

  for (const c of s) {
    if (c === PH_OPEN) {
      flushSpaces();
      inPlaceholder = true;
      out += c;
      continue;
    }
    if (inPlaceholder) {
      out += c;
      if (c === PH_CLOSE) {
        inPlaceholder = false;
      }
      continue;
    }
    if (c === "\u00ad") {
      stats.merged_hyphens += 1;
      continue;
    }
    if (c === " ") {
      spaceRun += 1;
    } else {
      flushSpaces();
      out += c;
    }
  }
  flushSpaces();
  return out;
}

function processParagraph(
  lines: string[],
  formulas: string[],
  stats: PdfCleanupStats
): string {
  const kinds: LineKind[] = lines.map((line) => {
    const { kind, isNewFormula } = classifyLine(line, formulas);
    if (isNewFormula) {
      stats.preserved_formulas += 1;
    }
    return kind;
  });

  const outLines: { kind: LineKind; text: string }[] = [];
  for (let idx = 0; idx < lines.length; idx += 1) {
    const trimmed = lines[idx].trim();
    const kind = kinds[idx];
    const hasMoreLines = idx + 1 < lines.length;

    if (outLines.length === 0) {
      outLines.push({ kind, text: trimmed });
      continue;
    }

    const prev = outLines[outLines.length - 1];
    const prevIsFormula =
      prev.kind === "blockFormula" || prev.kind === "standaloneFormula";
    const currIsFormula = kind === "blockFormula" || kind === "standaloneFormula";

    if (prevIsFormula || currIsFormula || kind === "listItem") {
      outLines.push({ kind, text: trimmed });
      continue;
    }

    prev.text = joinProseLine(prev.text, trimmed, hasMoreLines, stats);
  }

  return outLines
    .map(({ kind, text }) =>
      kind === "blockFormula" || kind === "standaloneFormula"
        ? text
        : finalizeProseLine(text, stats)
    )
    .join("\n");
}

function restoreFormulas(s: string, formulas: string[]): string {
  if (formulas.length === 0 || !s.includes(PH_OPEN)) return s;
  const chars = Array.from(s);
  let out = "";
  let i = 0;
  while (i < chars.length) {
    if (chars[i] === PH_OPEN) {
      let j = i + 1;
      while (j < chars.length && chars[j] !== PH_CLOSE) {
        j += 1;
      }
      if (j < chars.length && j > i + 2) {
        const idStr = chars.slice(i + 2, j).join("");
        if (/^\d+$/.test(idStr)) {
          const content = formulas[Number(idStr)];
          if (content !== undefined) {
            out += content;
            i = j + 1;
            continue;
          }
        }
      }
    }
    out += chars[i];
    i += 1;
  }
  return out;
}

/** PDF 论文文本整理入口（纯函数，与 Rust 端 `clean_pdf_text` 规则一致） */
export function cleanPdfText(raw: string): PdfCleanupResult {
  const lfRaw = normalizeLineEndings(raw);
  const baseline = lfRaw.trim();
  const preprocessed = lfRaw
    .replace(/[\u200b\u200c\u200d\ufeff]/g, "")
    .replace(/[\u3000\u00a0]/g, " ");

  if (preprocessed.trim().length === 0) {
    return {
      raw,
      cleaned: "",
      changed: false,
      stats: createEmptyStats(),
    };
  }

  const stats = createEmptyStats();
  const { text: withPlaceholders, formulas } = extractFormulas(preprocessed);
  stats.preserved_formulas += formulas.length;

  const paragraphs = splitParagraphs(withPlaceholders);
  if (paragraphs.length === 0) {
    return {
      raw,
      cleaned: "",
      changed: false,
      stats: createEmptyStats(),
    };
  }
  if (paragraphs.length > 1) {
    stats.preserved_paragraphs = paragraphs.length - 1;
  }

  const cleanedParagraphs = paragraphs.map((lines) =>
    processParagraph(lines, formulas, stats)
  );
  const cleaned = restoreFormulas(cleanedParagraphs.join("\n\n"), formulas);
  const changed = cleaned.length > 0 && cleaned !== baseline;

  return {
    raw,
    cleaned,
    changed,
    stats,
  };
}

// ===== 预览 / 应用 / 还原交互状态机（纯函数，Popup 与 InputPage 共用） =====

export function createIdleCleanupState(): PdfCleanupState {
  return {
    mode: "idle",
    rawText: "",
    cleanedText: "",
    stats: createEmptyStats(),
    previewOpen: false,
  };
}

/** 划词/截图在后端已自动整理时，直接构建「已整理态」，保留原文供预览与还原 */
export function createAppliedCleanupState(
  rawText: string,
  cleanedText: string
): PdfCleanupState {
  const normalizedRaw = normalizeLineEndings(rawText);
  if (!normalizedRaw.trim() || !cleanedText.trim() || normalizedRaw.trim() === cleanedText) {
    return createIdleCleanupState();
  }
  const analyzed = cleanPdfText(normalizedRaw);
  return {
    mode: "applied",
    rawText: normalizedRaw,
    cleanedText,
    stats: analyzed.stats,
    previewOpen: false,
  };
}

/** 输入框内容变化时同步待整理检测状态（已整理/已还原的精确内容保持原态，人工编辑则重新检测） */
export function syncCleanupStateForInput(
  prev: PdfCleanupState,
  nextText: string
): PdfCleanupState {
  if (!nextText.trim()) {
    return createIdleCleanupState();
  }
  if (prev.mode === "applied" && nextText === prev.cleanedText) {
    return prev;
  }
  if (prev.mode === "restored" && nextText === prev.rawText) {
    return prev;
  }
  const res = cleanPdfText(nextText);
  if (!res.changed) {
    return createIdleCleanupState();
  }
  return {
    mode: "available",
    rawText: nextText,
    cleanedText: res.cleaned,
    stats: res.stats,
    previewOpen: false,
  };
}

/** 展开或收起整理前后对比预览面板 */
export function toggleCleanupPreview(
  state: PdfCleanupState,
  open?: boolean
): PdfCleanupState {
  if (state.mode === "idle") return state;
  return {
    ...state,
    previewOpen: open ?? !state.previewOpen,
  };
}

/** 应用整理：从待整理态或已还原态切换到已整理态，并返回整理后的文本 */
export function applyCleanup(
  state: PdfCleanupState
): { state: PdfCleanupState; text: string } | null {
  if (state.mode !== "available" && state.mode !== "restored") {
    return null;
  }
  return {
    state: {
      ...state,
      mode: "applied",
      previewOpen: false,
    },
    text: state.cleanedText,
  };
}

/** 还原原文：从已整理态切回未整理原文，仍保留整理结果供一键重新应用 */
export function restoreOriginal(
  state: PdfCleanupState
): { state: PdfCleanupState; text: string } | null {
  if (state.mode !== "applied") {
    return null;
  }
  return {
    state: {
      ...state,
      mode: "restored",
      previewOpen: false,
    },
    text: state.rawText,
  };
}

/** 生成紧凑状态提示文案（供 PdfCleanupBar 展示合并断行/断词/保留项摘要） */
export function formatCleanupSummary(
  stats: PdfCleanupStats,
  mode: PdfCleanupMode
): string {
  if (mode === "idle") return "";
  if (mode === "restored") return "已还原原文，可随时重新应用整理";

  const mergeParts: string[] = [];
  if (stats.joined_lines > 0) mergeParts.push(`${stats.joined_lines} 处断行`);
  if (stats.merged_hyphens > 0) mergeParts.push(`${stats.merged_hyphens} 处断词`);

  const keepParts: string[] = [];
  if (stats.preserved_hyphens > 0) keepParts.push(`${stats.preserved_hyphens} 处连字符`);
  if (stats.preserved_formulas > 0) keepParts.push(`${stats.preserved_formulas} 处公式`);

  const detailParts: string[] = [];
  if (mergeParts.length > 0) detailParts.push(`合并 ${mergeParts.join(" · ")}`);
  if (keepParts.length > 0) detailParts.push(`保留 ${keepParts.join(" · ")}`);
  if (detailParts.length === 0) {
    detailParts.push(
      stats.collapsed_spaces > 0
        ? `折叠 ${stats.collapsed_spaces} 处冗余空格`
        : "规整空白与断行"
    );
  }

  const detail = detailParts.join("，");
  return mode === "available"
    ? `检测到 PDF 断行（${detail}）`
    : `已整理 PDF 文本（${detail}）`;
}
