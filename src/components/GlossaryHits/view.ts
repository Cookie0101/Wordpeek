import { createElement, useState, type ReactNode } from "react";
import type { GlossaryComparison } from "../../lib/glossary";

export interface GlossaryHitsClasses {
  box?: string;
  head?: string;
  badge?: string;
  badgeDot?: string;
  summary?: string;
  sourceStrip?: string;
  sourceLabel?: string;
  sourceText?: string;
  mark?: string;
  markMatched?: string;
  markSuggest?: string;
  chips?: string;
  chip?: string;
  chipMain?: string;
  chipSource?: string;
  chipArrow?: string;
  chipTarget?: string;
  chipCount?: string;
  chipTag?: string;
  chipTagMatched?: string;
  chipTagSuggest?: string;
  chipNote?: string;
  compare?: string;
  compareHead?: string;
  compareTitle?: string;
  compareHint?: string;
  compareActions?: string;
  toggleBtn?: string;
  copyBtn?: string;
  compareBody?: string;
  compareLine?: string;
}

export interface GlossaryHitsViewProps {
  comparison: GlossaryComparison;
  copied?: boolean;
  onCopy?: (rawTranslation: string) => void;
  /** 默认展开原始译文比对区，绝不掩盖原始译文 */
  defaultExpanded?: boolean;
  classes?: GlossaryHitsClasses;
  copyIcon?: ReactNode;
  checkIcon?: ReactNode;
}

function cx(...names: Array<string | undefined | false>): string | undefined {
  const joined = names.filter(Boolean).join(" ");
  return joined || undefined;
}

/** 纯展示视图（无 CSS Module / Tauri 依赖），便于生产复用与 Node SSR 单测直测 */
export function GlossaryHitsView({
  comparison,
  copied = false,
  onCopy,
  defaultExpanded = true,
  classes: c = {},
  copyIcon,
  checkIcon,
}: GlossaryHitsViewProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);

  if (!comparison.hasHits) return null;

  const hasHighlight = comparison.sourceSegments.some((seg) => Boolean(seg.hit));
  const rawJoined = comparison.rawSenses.join("\n");

  return createElement(
    "section",
    {
      className: c.box,
      "data-glossary-hits": "true",
      "aria-label": `术语表命中：${comparison.projectName}`,
    },
    // 顶部项目徽章与统计
    createElement(
      "div",
      { className: c.head },
      createElement(
        "span",
        { className: c.badge, "data-glossary-badge": "true" },
        createElement("span", { className: c.badgeDot, "aria-hidden": "true" }),
        `术语表 · ${comparison.projectName}（命中 ${comparison.hitCount} 项）`
      ),
      comparison.isWholeTermMatch && comparison.glossaryTranslation
        ? createElement(
            "span",
            { className: c.summary, "data-glossary-whole": "true" },
            "整条术语精准命中"
          )
        : null
    ),
    // 原文高亮条
    hasHighlight
      ? createElement(
          "div",
          { className: c.sourceStrip, "data-glossary-source": "true" },
          createElement("span", { className: c.sourceLabel }, "原文标注"),
          createElement(
            "div",
            { className: c.sourceText },
            ...comparison.sourceSegments.map((seg, idx) =>
              seg.hit
                ? createElement(
                    "mark",
                    {
                      key: idx,
                      className: cx(
                        c.mark,
                        seg.hit.matched_in_translation ? c.markMatched : c.markSuggest
                      ),
                      "data-glossary-mark": "true",
                      "data-matched": seg.hit.matched_in_translation ? "true" : "false",
                      title: `${seg.hit.source} → ${seg.hit.target}`,
                    },
                    seg.text
                  )
                : createElement("span", { key: idx }, seg.text)
            )
          )
        )
      : null,
    // 命中术语芯片列表
    createElement(
      "ul",
      { className: c.chips, "data-glossary-chips": "true" },
      ...comparison.hits.map((hit, idx) =>
        createElement(
          "li",
          {
            key: hit.term_id || `${hit.source}-${idx}`,
            className: c.chip,
            "data-glossary-chip": hit.source,
          },
          createElement(
            "div",
            { className: c.chipMain },
            createElement(
              "span",
              { className: c.chipSource, title: hit.source },
              hit.matched_text || hit.source
            ),
            createElement("span", { className: c.chipArrow, "aria-hidden": "true" }, "→"),
            createElement("span", { className: c.chipTarget }, hit.target),
            (hit.count ?? 1) > 1
              ? createElement("span", { className: c.chipCount }, `×${hit.count}`)
              : null,
            createElement(
              "span",
              {
                className: cx(
                  c.chipTag,
                  hit.matched_in_translation ? c.chipTagMatched : c.chipTagSuggest
                ),
                "data-glossary-status": hit.matched_in_translation ? "matched" : "suggested",
              },
              hit.matched_in_translation ? "已吻合" : "术语参考"
            )
          ),
          hit.note
            ? createElement(
                "div",
                { className: c.chipNote, "data-glossary-note": "true" },
                hit.note
              )
            : null
        )
      )
    ),
    // 原始译文比对区（默认展开，绝不掩盖原始译文）
    comparison.rawSenses.length > 0
      ? createElement(
          "div",
          { className: c.compare, "data-glossary-compare": "true" },
          createElement(
            "div",
            { className: c.compareHead },
            createElement("span", { className: c.compareTitle }, "原始译文"),
            createElement(
              "span",
              { className: c.compareHint },
              comparison.differsFromMain ? "已优先展示术语译文，保留原译供比对" : "保留原译供比对"
            ),
            createElement(
              "div",
              { className: c.compareActions },
              createElement(
                "button",
                {
                  type: "button",
                  className: c.toggleBtn,
                  "aria-expanded": expanded,
                  onClick: () => setExpanded((v) => !v),
                },
                expanded ? "收起" : "展开"
              ),
              onCopy
                ? createElement(
                    "button",
                    {
                      type: "button",
                      className: cx("icon-btn", c.copyBtn, copied && "ok"),
                      title: copied ? "已复制原始译文" : "复制原始译文",
                      "aria-label": "复制原始译文",
                      onClick: () => onCopy(rawJoined),
                    },
                    copied ? (checkIcon ?? "已复制") : (copyIcon ?? "复制")
                  )
                : null
            )
          ),
          expanded
            ? createElement(
                "div",
                { className: c.compareBody, "data-glossary-raw": "true" },
                ...comparison.rawSenses.map((line, idx) =>
                  createElement(
                    "div",
                    { key: idx, className: c.compareLine },
                    line
                  )
                )
              )
            : null
        )
      : null
  );
}
