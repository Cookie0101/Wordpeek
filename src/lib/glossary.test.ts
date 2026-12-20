import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { GlossaryHit, GlossaryTerm, WordInfo } from "../types.ts";
import {
  buildGlossaryComparison,
  matchGlossaryTerms,
  parseBulkGlossaryText,
  segmentTextWithHits,
} from "./glossary.ts";
import { GlossaryHitsView } from "../components/GlossaryHits/view.ts";

function makeTerm(
  id: string,
  source: string,
  target: string,
  extra: Partial<GlossaryTerm> = {}
): GlossaryTerm {
  return {
    id,
    source,
    target,
    note: null,
    case_sensitive: false,
    enabled: true,
    ...extra,
  };
}

test("matchGlossaryTerms prefers longest match and enforces ASCII word boundaries", () => {
  const terms = [
    makeTerm("t1", "attention", "注意力"),
    makeTerm("t2", "multi-head attention", "多头注意力"),
    makeTerm("t3", "head", "头"),
    makeTerm("t4", "map", "映射"),
  ];

  const sentence = "We study multi-head attention, overhead bitmap, and attention map.";
  const matches = matchGlossaryTerms(sentence, terms);
  assert.deepEqual(
    matches.map((m) => [m.termId, m.matchedText]),
    [
      ["t2", "multi-head attention"],
      ["t1", "attention"],
      ["t4", "map"],
    ]
  );
});

test("matchGlossaryTerms supports hyphenated, symbol, CJK terms and case sensitivity", () => {
  const terms = [
    makeTerm("t1", "state-of-the-art", "最先进的"),
    makeTerm("t2", "C++", "C++ 语言"),
    makeTerm("t3", "Apple", "苹果公司", { case_sensitive: true }),
    makeTerm("t4", "注意力机制", "attention mechanism"),
    makeTerm("t5", "disabled", "停用项", { enabled: false }),
  ];

  const text = "Apple builds state-of-the-art C++ and 注意力机制, not apple or ObjC++ or disabled.";
  const matches = matchGlossaryTerms(text, terms);
  assert.deepEqual(
    matches.map((m) => [m.termId, m.matchedText]),
    [
      ["t3", "Apple"],
      ["t1", "state-of-the-art"],
      ["t2", "C++"],
      ["t4", "注意力机制"],
    ]
  );
});

test("segmentTextWithHits splits text into plain and highlighted hit segments", () => {
  const hits: GlossaryHit[] = [
    {
      term_id: "t1",
      source: "self-attention",
      matched_text: "Self-Attention",
      target: "自注意力",
      matched_in_translation: false,
    },
    {
      term_id: "t2",
      source: "attention",
      matched_text: "attention",
      target: "注意力",
      matched_in_translation: true,
    },
  ];

  const segments = segmentTextWithHits(
    "Self-Attention improves attention in overhead models.",
    hits
  );
  assert.deepEqual(
    segments.map((s) => ({ text: s.text, termId: s.hit?.term_id ?? null })),
    [
      { text: "Self-Attention", termId: "t1" },
      { text: " improves ", termId: null },
      { text: "attention", termId: "t2" },
      { text: " in overhead models.", termId: null },
    ]
  );
});

test("buildGlossaryComparison builds whole-term and sentence comparison models while preserving raw senses", () => {
  const wholeInfo: Pick<WordInfo, "senses" | "glossary_project" | "glossary_hits" | "raw_senses"> = {
    senses: ["Transformer 模型"],
    glossary_project: "NLP 论文",
    glossary_hits: [
      {
        term_id: "t1",
        source: "transformer",
        matched_text: "Transformer",
        target: "Transformer 模型",
        note: "专有名词不译作变压器",
        matched_in_translation: false,
      },
    ],
    raw_senses: ["n. 变压器", "n. 变换器"],
  };

  const wholeCmp = buildGlossaryComparison("  Transformer ", wholeInfo);
  assert.equal(wholeCmp.hasHits, true);
  assert.equal(wholeCmp.projectName, "NLP 论文");
  assert.equal(wholeCmp.isWholeTermMatch, true);
  assert.equal(wholeCmp.glossaryTranslation, "Transformer 模型");
  assert.equal(wholeCmp.differsFromMain, true);
  assert.deepEqual(wholeCmp.rawSenses, ["n. 变压器", "n. 变换器"]);
  assert.equal(wholeCmp.matchedCount, 0);
  assert.equal(wholeCmp.suggestedCount, 1);

  const emptyCmp = buildGlossaryComparison("hello", {
    senses: ["你好"],
    glossary_project: null,
    glossary_hits: [],
    raw_senses: null,
  });
  assert.equal(emptyCmp.hasHits, false);
  assert.deepEqual(emptyCmp.rawSenses, []);
});

test("parseBulkGlossaryText parses tab and equals lines, ignores comments, and counts skipped lines", () => {
  const raw = [
    "\uFEFF# 术语清单",
    "multi-head attention\t多头注意力\tTransformer 核心",
    "embedding = 词嵌入",
    "",
    "invalid line without separator",
    "only_source=",
    "self-attention\t自注意力",
  ].join("\n");

  const parsed = parseBulkGlossaryText(raw);
  assert.equal(parsed.skipped, 2);
  assert.deepEqual(parsed.items, [
    { source: "multi-head attention", target: "多头注意力", note: "Transformer 核心" },
    { source: "embedding", target: "词嵌入", note: null },
    { source: "self-attention", target: "自注意力", note: null },
  ]);
});

test("GlossaryHitsView renders badge, highlighted source, matched/suggested tags, note, and raw translation comparison", () => {
  const info: Pick<WordInfo, "senses" | "glossary_project" | "glossary_hits" | "raw_senses"> = {
    senses: ["Transformer 模型依赖自我关注机制。"],
    glossary_project: "大模型论文",
    glossary_hits: [
      {
        term_id: "t1",
        source: "Transformer",
        matched_text: "Transformer",
        target: "Transformer 模型",
        count: 1,
        matched_in_translation: true,
      },
      {
        term_id: "t2",
        source: "self-attention",
        matched_text: "self-attention",
        target: "自注意力",
        note: "请统一译作自注意力",
        count: 2,
        matched_in_translation: false,
      },
    ],
    raw_senses: ["Transformer 模型依赖自我关注机制。"],
  };

  const comparison = buildGlossaryComparison(
    "The Transformer relies on self-attention and self-attention layers.",
    info
  );
  const html = renderToStaticMarkup(
    createElement(GlossaryHitsView, {
      comparison,
      onCopy: () => {},
    })
  );

  assert.match(html, /术语表 · 大模型论文（命中 2 项）/);
  assert.match(html, /<mark[^>]*data-glossary-mark="true"[^>]*>Transformer<\/mark>/);
  assert.match(html, /<mark[^>]*data-glossary-mark="true"[^>]*>self-attention<\/mark>/);
  assert.match(html, /data-glossary-status="matched"[^>]*>已吻合</);
  assert.match(html, /data-glossary-status="suggested"[^>]*>术语参考</);
  assert.match(html, /×2/);
  assert.match(html, /请统一译作自注意力/);
  assert.match(html, /data-glossary-compare="true"/);
  assert.match(html, /原始译文/);
  assert.match(html, /Transformer 模型依赖自我关注机制。/);
  assert.match(html, /复制原始译文/);
});

test("GlossaryHitsView renders whole-term hit comparison and supports collapsed raw section", () => {
  const info: Pick<WordInfo, "senses" | "glossary_project" | "glossary_hits" | "raw_senses"> = {
    senses: ["Transformer 模型"],
    glossary_project: "NLP 论文",
    glossary_hits: [
      {
        term_id: "t1",
        source: "transformer",
        matched_text: "Transformer",
        target: "Transformer 模型",
        matched_in_translation: false,
      },
    ],
    raw_senses: ["n. 变压器", "n. 变换器"],
  };
  const comparison = buildGlossaryComparison("Transformer", info);

  const expandedHtml = renderToStaticMarkup(
    createElement(GlossaryHitsView, { comparison, onCopy: () => {} })
  );
  assert.match(expandedHtml, /整条术语精准命中/);
  assert.match(expandedHtml, /已优先展示术语译文，保留原译供比对/);
  assert.match(expandedHtml, /n\. 变压器/);
  assert.match(expandedHtml, /n\. 变换器/);
  assert.match(expandedHtml, /aria-expanded="true"/);

  const collapsedHtml = renderToStaticMarkup(
    createElement(GlossaryHitsView, { comparison, defaultExpanded: false })
  );
  assert.match(collapsedHtml, /aria-expanded="false"/);
  assert.match(collapsedHtml, />展开</);
  assert.doesNotMatch(collapsedHtml, /data-glossary-raw="true"/);
});

test("GlossaryHitsView renders empty markup when there are no glossary hits", () => {
  const comparison = buildGlossaryComparison("plain sentence", {
    senses: ["普通句子"],
    glossary_hits: [],
    glossary_project: null,
    raw_senses: null,
  });
  const html = renderToStaticMarkup(createElement(GlossaryHitsView, { comparison }));
  assert.equal(html, "");
});
