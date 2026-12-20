import { invoke } from "@tauri-apps/api/core";
import type {
  GlossaryHit,
  GlossaryImportResult,
  GlossaryStore,
  GlossaryTerm,
  WordInfo,
} from "../types";

// ===================== Tauri IPC 封装 =====================

export function getGlossaryStore() {
  return invoke<GlossaryStore>("get_glossary_store");
}

export function setActiveGlossaryProject(projectId: string | null) {
  return invoke<GlossaryStore>("set_active_glossary_project", { projectId });
}

export function createGlossaryProject(name: string, description = "") {
  return invoke<GlossaryStore>("create_glossary_project", { name, description });
}

export function updateGlossaryProject(id: string, name: string, description = "") {
  return invoke<GlossaryStore>("update_glossary_project", { id, name, description });
}

export function deleteGlossaryProject(id: string) {
  return invoke<GlossaryStore>("delete_glossary_project", { id });
}

export function upsertGlossaryTerm(projectId: string, term: GlossaryTerm) {
  return invoke<GlossaryStore>("upsert_glossary_term", { projectId, term });
}

export function deleteGlossaryTerm(projectId: string, termId: string) {
  return invoke<GlossaryStore>("delete_glossary_term", { projectId, termId });
}

export function importGlossaryTerms(projectId: string, rawText: string) {
  return invoke<GlossaryImportResult>("import_glossary_terms", { projectId, rawText });
}

// ===================== 同源纯逻辑（与 Rust glossary.rs 一致） =====================

export interface GlossaryMatch {
  termId: string;
  source: string;
  target: string;
  note: string | null;
  caseSensitive: boolean;
  /** Unicode 字符（code point）起止下标，左闭右开 */
  start: number;
  end: number;
  matchedText: string;
}

export interface TextSegment {
  text: string;
  hit?: GlossaryHit;
}

export interface GlossaryComparison {
  hasHits: boolean;
  projectName: string;
  hits: GlossaryHit[];
  hitCount: number;
  matchedCount: number;
  suggestedCount: number;
  /** 输入原文去首尾空白后恰好与单条命中术语完全一致 */
  isWholeTermMatch: boolean;
  /** 整条精准命中时的术语译文 */
  glossaryTranslation: string | null;
  /** 原始译文行（始终完整保留，供与术语译文比对） */
  rawSenses: string[];
  /** 主译文（senses）与原始译文（raw_senses）存在差异 */
  differsFromMain: boolean;
  /** 原文按命中区间切分的高亮片段 */
  sourceSegments: TextSegment[];
}

export interface ParsedGlossaryTerm {
  source: string;
  target: string;
  note: string | null;
}

export interface ParsedBulkGlossary {
  items: ParsedGlossaryTerm[];
  skipped: number;
}

function foldChar(c: string): string {
  const lower = c.toLowerCase();
  return Array.from(lower).length === 1 ? lower : c;
}

function isAsciiWordChar(c: string): boolean {
  if (c.length !== 1) return false;
  const code = c.charCodeAt(0);
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122)
  );
}

/** 术语匹配：最长优先 + ASCII 词边界保护 + 非重叠扫描，结果按出现位置升序 */
export function matchGlossaryTerms(
  text: string,
  terms: readonly GlossaryTerm[]
): GlossaryMatch[] {
  const chars = Array.from(text);
  if (chars.length === 0 || terms.length === 0) return [];
  const folded = chars.map(foldChar);

  const candidates = terms
    .map((term, index) => ({
      index,
      term,
      source: term.source.trim(),
      target: term.target.trim(),
      pat: Array.from(term.source.trim()),
    }))
    .filter((item) => item.term.enabled && item.pat.length > 0 && item.target.length > 0);

  // JS 排序稳定：按字符长度降序，等长保持术语表原顺序
  candidates.sort((a, b) => b.pat.length - a.pat.length);

  const taken = new Array<boolean>(chars.length).fill(false);
  const matches: GlossaryMatch[] = [];

  for (const item of candidates) {
    const n = item.pat.length;
    if (n > chars.length) continue;
    const cs = Boolean(item.term.case_sensitive);
    const patCmp = cs ? item.pat : item.pat.map(foldChar);
    const hay = cs ? chars : folded;
    const needLeft = isAsciiWordChar(item.pat[0]);
    const needRight = isAsciiWordChar(item.pat[n - 1]);

    let i = 0;
    while (i + n <= chars.length) {
      let ok = true;
      for (let k = 0; k < n; k++) {
        if (hay[i + k] !== patCmp[k]) {
          ok = false;
          break;
        }
      }
      if (ok && needLeft && i > 0 && isAsciiWordChar(chars[i - 1])) ok = false;
      if (ok && needRight && i + n < chars.length && isAsciiWordChar(chars[i + n])) ok = false;
      if (ok) {
        for (let k = 0; k < n; k++) {
          if (taken[i + k]) {
            ok = false;
            break;
          }
        }
      }
      if (ok) {
        for (let k = 0; k < n; k++) taken[i + k] = true;
        const note = item.term.note?.trim() || null;
        matches.push({
          termId: item.term.id,
          source: item.source,
          target: item.target,
          note,
          caseSensitive: cs,
          start: i,
          end: i + n,
          matchedText: chars.slice(i, i + n).join(""),
        });
        i += n;
      } else {
        i += 1;
      }
    }
  }

  matches.sort((a, b) => a.start - b.start);
  return matches;
}

/** 按命中术语将原文切分为普通文本与高亮片段，复现最长优先与词边界保护 */
export function segmentTextWithHits(
  text: string,
  hits: readonly GlossaryHit[]
): TextSegment[] {
  if (!text) return [];
  if (!hits || hits.length === 0) return [{ text }];

  const hitByIndex: GlossaryHit[] = [];
  const terms: GlossaryTerm[] = hits.map((hit, idx) => {
    hitByIndex[idx] = hit;
    return {
      id: `${idx}:${hit.term_id}`,
      source: hit.source,
      target: hit.target,
      note: hit.note ?? null,
      case_sensitive: Boolean(hit.case_sensitive),
      enabled: true,
    };
  });

  const matches = matchGlossaryTerms(text, terms);
  if (matches.length === 0) return [{ text }];

  const chars = Array.from(text);
  const segments: TextSegment[] = [];
  let cursor = 0;

  for (const m of matches) {
    if (m.start > cursor) {
      segments.push({ text: chars.slice(cursor, m.start).join("") });
    }
    const colon = m.termId.indexOf(":");
    const idx = colon >= 0 ? Number(m.termId.slice(0, colon)) : -1;
    segments.push({
      text: m.matchedText,
      hit: hitByIndex[idx],
    });
    cursor = m.end;
  }

  if (cursor < chars.length) {
    segments.push({ text: chars.slice(cursor).join("") });
  }
  return segments;
}

/** 构建术语命中汇总与「术语译文 vs 原始译文」比对视图模型 */
export function buildGlossaryComparison(
  sourceText: string,
  info:
    | Pick<WordInfo, "senses" | "glossary_project" | "glossary_hits" | "raw_senses">
    | null
    | undefined
): GlossaryComparison {
  const hits = info?.glossary_hits ?? [];
  if (!info || hits.length === 0) {
    return {
      hasHits: false,
      projectName: "",
      hits: [],
      hitCount: 0,
      matchedCount: 0,
      suggestedCount: 0,
      isWholeTermMatch: false,
      glossaryTranslation: null,
      rawSenses: [],
      differsFromMain: false,
      sourceSegments: sourceText ? [{ text: sourceText }] : [],
    };
  }

  const rawSenses = (info.raw_senses ?? info.senses ?? []).filter(
    (line) => typeof line === "string" && line.length > 0
  );
  const mainSenses = info.senses ?? [];
  const differsFromMain =
    rawSenses.length !== mainSenses.length ||
    rawSenses.some((line, i) => line !== mainSenses[i]);

  const matchedCount = hits.filter((h) => h.matched_in_translation).length;
  const suggestedCount = hits.length - matchedCount;

  const sourceSegments = segmentTextWithHits(sourceText, hits);
  const trimmed = sourceText.trim();
  const trimmedSegments = trimmed ? segmentTextWithHits(trimmed, hits) : [];
  const isWholeTermMatch =
    hits.length === 1 &&
    trimmedSegments.length === 1 &&
    Boolean(trimmedSegments[0].hit);

  return {
    hasHits: true,
    projectName: info.glossary_project?.trim() || "当前术语表",
    hits,
    hitCount: hits.length,
    matchedCount,
    suggestedCount,
    isWholeTermMatch,
    glossaryTranslation: isWholeTermMatch ? hits[0].target : null,
    rawSenses,
    differsFromMain,
    sourceSegments,
  };
}

/** 解析批量导入文本：支持 `source\ttarget[\tnote]` 或 `source=target`，忽略空行与 `#` 注释 */
export function parseBulkGlossaryText(rawText: string): ParsedBulkGlossary {
  const items: ParsedGlossaryTerm[] = [];
  let skipped = 0;

  for (const rawLine of rawText.split(/\r?\n/)) {
    const line = rawLine.replace(/^\uFEFF/, "").trim();
    if (!line || line.startsWith("#")) continue;

    let source = "";
    let target = "";
    let note: string | null = null;

    if (line.includes("\t")) {
      const parts = line.split("\t");
      source = (parts[0] ?? "").trim();
      target = (parts[1] ?? "").trim();
      if (parts.length >= 3) {
        const rest = parts.slice(2).join("\t").trim();
        note = rest || null;
      }
    } else {
      const eq = line.indexOf("=");
      if (eq >= 0) {
        source = line.slice(0, eq).trim();
        target = line.slice(eq + 1).trim();
      }
    }

    if (!source || !target) {
      skipped += 1;
      continue;
    }
    items.push({ source, target, note });
  }

  return { items, skipped };
}
