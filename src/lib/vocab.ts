import { invoke } from "@tauri-apps/api/core";
import type {
  HistoryEntry,
  StudyEntryInput,
  StudyOrigin,
  ToggleVocabResult,
  VocabEntry,
  WordInfo,
} from "../types";

/** Anki UTF-8 TSV 识别头（固定 5 列：word\ttranslation\tphonetic\tnote\ttags） */
export const ANKI_TSV_HEADER = "#separator:tab\n#html:false\n#tags column:5";

const MAX_RAW_FIELD_LENGTH = 65_536;
const MAX_WORD_LENGTH = 4_000;
const MAX_TRANSLATION_LENGTH = 8_000;
const MAX_SENSE_LENGTH = 2_000;
const MAX_SENSES_COUNT = 32;

const BASE64_TOKEN_RE = /^[A-Za-z0-9+/=_-]+$/;
const DATA_IMAGE_URI_RE =
  /data:(?:image\/|application\/octet-stream;base64,)[^\s"'()<>]+/gi;
const HTML_IMG_TAG_RE = /<img(?:\s[^>]*)?\/?>/gi;

/** 词条归一化键：折叠空白 + 小写（与 Rust 侧 vocab::normalize_word_key 一致） */
export function normalizeWordKey(word: string): string {
  return word.trim().split(/\s+/).filter(Boolean).join(" ").toLowerCase();
}

function isImageBase64Token(rawToken: string): boolean {
  const clean = rawToken.replace(/^["'()<>\[\],;]+|["'()<>\[\],;]+$/g, "");
  if (clean.length < 48 || !BASE64_TOKEN_RE.test(clean)) {
    return false;
  }
  if (
    clean.startsWith("iVBORw0KGgo") ||
    clean.startsWith("/9j/") ||
    clean.startsWith("R0lGODlh") ||
    clean.startsWith("R0lGODdh") ||
    clean.startsWith("UklGR") ||
    (clean.length >= 128 && clean.startsWith("Qk"))
  ) {
    return true;
  }
  return clean.length >= 2048;
}

/** 检测文本是否包含 data:image/ 或疑似图片 Base64 载荷（截图无原图守卫） */
export function containsImagePayload(text: string): boolean {
  if (!text) return false;
  const lower = text.toLowerCase();
  if (
    lower.includes("data:image/") ||
    lower.includes("data:application/octet-stream;base64,")
  ) {
    return true;
  }
  return text.split(/\s+/).some(isImageBase64Token);
}

/** 剥离文本中的 data:image/...、<img> 标签与裸 Base64 图片载荷，保留纯文本 */
export function stripImagePayloads(text: string): string {
  if (!text) return "";
  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const outLines: string[] = [];
  for (const rawLine of normalized.split("\n")) {
    const withoutUri = rawLine.replace(DATA_IMAGE_URI_RE, "").replace(HTML_IMG_TAG_RE, "");
    const kept = withoutUri
      .split(/\s+/)
      .filter((tok) => tok.length > 0 && !isImageBase64Token(tok))
      .join(" ");
    if (kept) outLines.push(kept);
  }
  return outLines.join("\n").trim();
}

/**
 * 从翻译结果构造历史/生词本入参：
 * - 只保留纯文本与译文/音标/来源，绝不携带 `html` 富文本或任何截图原图/Base64；
 * - 遇到纯图片载荷或超长异常载荷返回 `null`。
 */
export function buildStudyPayloadFromWordInfo(
  info: WordInfo,
  origin: StudyOrigin,
  overrideWord?: string
): StudyEntryInput | null {
  const rawWord = (overrideWord ?? info.word ?? "").trim();
  if (!rawWord || rawWord.length > MAX_RAW_FIELD_LENGTH) return null;

  const cleanWord = stripImagePayloads(rawWord).slice(0, MAX_WORD_LENGTH).trim();
  if (!cleanWord) return null;

  const rawSenses = Array.isArray(info.senses) ? info.senses : [];
  if (rawSenses.some((s) => s.length > MAX_RAW_FIELD_LENGTH)) return null;

  const sensesHadImage = rawSenses.some((s) => containsImagePayload(s));
  const cleanSenses = rawSenses
    .map((s) => stripImagePayloads(s).slice(0, MAX_SENSE_LENGTH).trim())
    .filter(Boolean)
    .slice(0, MAX_SENSES_COUNT);

  const translation = cleanSenses.join("；").slice(0, MAX_TRANSLATION_LENGTH).trim();
  if (!translation && sensesHadImage) {
    return null;
  }

  const cleanOpt = (v: string | null | undefined, maxLen = 128): string | null => {
    if (!v || v.length > MAX_RAW_FIELD_LENGTH) return null;
    const c = stripImagePayloads(v).slice(0, maxLen).trim();
    return c || null;
  };

  const payload: StudyEntryInput = {
    word: cleanWord,
    translation,
    senses: cleanSenses,
    usphone: cleanOpt(info.usphone),
    ukphone: cleanOpt(info.ukphone),
    source: stripImagePayloads(info.source ?? "").slice(0, 128).trim(),
    source_label: cleanOpt(info.source_label),
    origin,
  };

  // 最终守卫：尤其针对截图来源，绝不允许任何字段携带图像载荷
  if (
    containsImagePayload(payload.word) ||
    containsImagePayload(payload.translation) ||
    payload.senses.some(containsImagePayload) ||
    (payload.usphone ? containsImagePayload(payload.usphone) : false) ||
    (payload.ukphone ? containsImagePayload(payload.ukphone) : false) ||
    containsImagePayload(payload.source) ||
    (payload.source_label ? containsImagePayload(payload.source_label) : false)
  ) {
    return null;
  }

  return payload;
}

/** 大小写不敏感多字段搜索（空格分隔多关键词 AND 匹配） */
export function filterStudyEntries<T extends HistoryEntry | VocabEntry>(
  entries: readonly T[],
  query: string
): T[] {
  const tokens = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length === 0) {
    return [...entries];
  }
  return entries.filter((entry) => {
    const fields: string[] = [
      entry.word,
      entry.translation,
      entry.source,
      entry.origin,
      ...(entry.source_label ? [entry.source_label] : []),
      ...(Array.isArray(entry.senses) ? entry.senses : []),
    ];
    if ("note" in entry && typeof entry.note === "string") {
      fields.push(entry.note);
    }
    if ("tags" in entry && Array.isArray(entry.tags)) {
      fields.push(...entry.tags);
    }
    const lowered = fields.map((f) => f.toLowerCase());
    return tokens.every((tok) => lowered.some((f) => f.includes(tok)));
  });
}

/** 解析用户输入的标签串（支持空格、中英文逗号、分号分隔，自动去重） */
export function parseTagsInput(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[,，;；\s]+/)) {
    const cleaned = part
      .trim()
      .replace(/[\x00-\x1f\x7f]/g, "")
      .slice(0, 48);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(cleaned);
      if (out.length >= 20) break;
    }
  }
  return out;
}

function wrapIpa(phone: string): string {
  const t = phone.trim();
  if (!t) return "";
  if ((t.startsWith("/") && t.endsWith("/")) || (t.startsWith("[") && t.endsWith("]"))) {
    return t;
  }
  return `/${t}/`;
}

/** 格式化美/英音标（与 Rust 侧 vocab::format_phonetic 一致） */
export function formatPhonetic(
  usphone?: string | null,
  ukphone?: string | null
): string {
  const us = usphone?.trim() || "";
  const uk = ukphone?.trim() || "";
  if (us && uk) return `US ${wrapIpa(us)} · UK ${wrapIpa(uk)}`;
  if (us) return `US ${wrapIpa(us)}`;
  if (uk) return `UK ${wrapIpa(uk)}`;
  return "";
}

/** 清洗单个 TSV 单元格（与 Rust 侧 vocab::sanitize_tsv_cell 一致） */
export function sanitizeTsvCell(raw: string): string {
  const normalized = raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized
    .split("\n")
    .map((line) => line.replace(/[\t\x00-\x1f\x7f]/g, " ").trim())
    .filter(Boolean);
  const joined = lines.join("；");
  if (joined.includes('"')) {
    return `"${joined.replace(/"/g, '""')}"`;
  }
  return joined;
}

function formatAnkiTags(tags: readonly string[]): string {
  const cleaned = tags
    .map((t) =>
      t
        .replace(/\r\n/g, " ")
        .replace(/[\r\n\t\x00-\x1f\x7f]/g, " ")
        .trim()
        .split(/\s+/)
        .filter(Boolean)
        .join("_")
    )
    .filter(Boolean);
  return sanitizeTsvCell(cleaned.join(" "));
}

/** 生成 UTF-8 Anki 兼容 TSV（固定 5 列，每条严格单行，与 Rust 侧 format_vocab_tsv 一致） */
export function formatVocabTsv(entries: readonly VocabEntry[]): string {
  const lines: string[] = [ANKI_TSV_HEADER];
  for (const entry of entries) {
    let word = sanitizeTsvCell(entry.word);
    if (word.startsWith("#")) {
      word = `"${word.replace(/"/g, '""')}"`;
    }
    const rawTranslation = entry.translation.trim()
      ? entry.translation
      : (entry.senses ?? []).join("\n");
    const translation = sanitizeTsvCell(rawTranslation);
    const phonetic = sanitizeTsvCell(formatPhonetic(entry.usphone, entry.ukphone));
    const note = sanitizeTsvCell(entry.note ?? "");
    const tags = formatAnkiTags(entry.tags ?? []);
    lines.push(`${word}\t${translation}\t${phonetic}\t${note}\t${tags}`);
  }
  return `${lines.join("\n")}\n`;
}

// ===== Tauri IPC 命令封装 =====

export function recordHistory(entry: StudyEntryInput) {
  return invoke<HistoryEntry | null>("record_history", { entry });
}

export function listHistory(query?: string, limit?: number) {
  return invoke<HistoryEntry[]>("list_history", {
    query: query ?? null,
    limit: limit ?? null,
  });
}

export function deleteHistoryItem(id: string) {
  return invoke<boolean>("delete_history_item", { id });
}

export function clearHistory() {
  return invoke<void>("clear_history");
}

export function listVocab(query?: string) {
  return invoke<VocabEntry[]>("list_vocab", { query: query ?? null });
}

export function isVocabSaved(word: string) {
  return invoke<boolean>("is_vocab_saved", { word });
}

export function toggleVocab(entry: StudyEntryInput) {
  return invoke<ToggleVocabResult>("toggle_vocab", { entry });
}

export function updateVocabNote(id: string, note: string, tags: string[]) {
  return invoke<VocabEntry>("update_vocab_note", { id, note, tags });
}

export function removeVocabItem(id: string) {
  return invoke<boolean>("remove_vocab_item", { id });
}

export function buildVocabTsv(ids?: string[]) {
  return invoke<string>("build_vocab_tsv", { ids: ids ?? null });
}

export function exportVocabTsvFile(ids?: string[]) {
  return invoke<string | null>("export_vocab_tsv_file", { ids: ids ?? null });
}
