import test from "node:test";
import assert from "node:assert/strict";
import {
  applyCleanup,
  cleanPdfText,
  createAppliedCleanupState,
  createIdleCleanupState,
  formatCleanupSummary,
  restoreOriginal,
  syncCleanupStateForInput,
  toggleCleanupPreview,
} from "./pdfText.ts";

test("cleanPdfText: 空壳与纯文本直通", () => {
  const empty = cleanPdfText("   \r\n\t\u3000\u200b  ");
  assert.equal(empty.cleaned, "");
  assert.equal(empty.changed, false);

  const plain = cleanPdfText("  hello world  ");
  assert.equal(plain.cleaned, "hello world");
  assert.equal(plain.changed, false);
});

test("cleanPdfText: 回归用例 integri- 换行 ty 与软连字符合并", () => {
  const r1 = cleanPdfText("data integri-\nty check");
  assert.equal(r1.cleaned, "data integrity check");
  assert.equal(r1.changed, true);
  assert.equal(r1.stats.merged_hyphens, 1);
  assert.equal(r1.stats.joined_lines, 1);

  const r2 = cleanPdfText("integri-  \r\n  ty.");
  assert.equal(r2.cleaned, "integrity.");
  assert.equal(r2.changed, true);
  assert.equal(r2.stats.merged_hyphens, 1);

  const r3 = cleanPdfText("some-\nthing and integri\u00ad\nty");
  assert.equal(r3.cleaned, "something and integrity");
  assert.equal(r3.stats.merged_hyphens, 2);
});

test("cleanPdfText: 回归用例 state-of-the-art 与复合连字符保留", () => {
  const inline = cleanPdfText("This is a state-of-the-art approach.");
  assert.equal(inline.cleaned, "This is a state-of-the-art approach.");
  assert.equal(inline.changed, false);

  for (const variant of [
    "state-of-the-\nart",
    "state-\nof-the-art",
    "state-of-\nthe-art",
    "state-\nof-\nthe-art",
  ]) {
    const r = cleanPdfText(variant);
    assert.equal(r.cleaned, "state-of-the-art", `variant=${variant}`);
    assert.equal(r.changed, true);
    assert.equal(r.stats.merged_hyphens, 0);
    assert.ok(r.stats.preserved_hyphens >= 1);
  }

  const compoundCases: [string, string][] = [
    ["well-\nknown", "well-known"],
    ["end-to-\nend", "end-to-end"],
    ["attention-\nbased", "attention-based"],
    ["self-\nattention", "self-attention"],
    ["non-\nEuclidean", "non-Euclidean"],
    ["GPT-\n4", "GPT-4"],
    ["3-\nD", "3-D"],
    ["pre-\ntrained", "pre-trained"],
    ["in-\ncontext", "in-context"],
  ];
  for (const [input, expected] of compoundCases) {
    const r = cleanPdfText(input);
    assert.equal(r.cleaned, expected, `input=${input}`);
    assert.equal(r.stats.preserved_hyphens, 1);
    assert.equal(r.stats.merged_hyphens, 0);
  }

  // 实词不误留连字符
  assert.equal(cleanPdfText("un-\nknown").cleaned, "unknown");
  assert.equal(cleanPdfText("re-\nsource").cleaned, "resource");
  assert.equal(cleanPdfText("other-\nwise").cleaned, "otherwise");
});

test("cleanPdfText: 保留段落分隔与列表结构边界", () => {
  const paras = cleanPdfText("Para one\nwraps here.\n   \n\nPara two\r\ncontinues.");
  assert.equal(paras.cleaned, "Para one wraps here.\n\nPara two continues.");
  assert.equal(paras.changed, true);
  assert.equal(paras.stats.preserved_paragraphs, 1);
  assert.equal(paras.stats.joined_lines, 2);

  const list = cleanPdfText(
    "Summary:\n- First item\nwraps cleanly.\n• Second bullet\n1. Ordered item\ncontinues.\n(1) Sub-item"
  );
  assert.equal(
    list.cleaned,
    "Summary:\n- First item wraps cleanly.\n• Second bullet\n1. Ordered item continues.\n(1) Sub-item"
  );
  assert.equal(list.stats.joined_lines, 2);
});

test("cleanPdfText: 完整保护块级公式、行内公式与独立数学公式行", () => {
  const block = cleanPdfText(
    "We minimize\nthe loss\n$$\nL(θ) = a - b    + c\n$$\nwhere a and\nb are real."
  );
  assert.equal(
    block.cleaned,
    "We minimize the loss\n$$\nL(θ) = a - b    + c\n$$\nwhere a and b are real."
  );
  assert.equal(block.stats.preserved_formulas, 1);
  assert.equal(block.stats.collapsed_spaces, 0);

  const env = cleanPdfText(
    "Consider\n\\begin{equation}\ny_i = x_i - \\mu\n\\end{equation}\nfor each sample."
  );
  assert.equal(
    env.cleaned,
    "Consider\n\\begin{equation}\ny_i = x_i - \\mu\n\\end{equation}\nfor each sample."
  );
  assert.equal(env.stats.preserved_formulas, 1);

  const inline = cleanPdfText(
    "Given $x_i   - y_i$ and \\(z = -1\\),\nwe compute the norm."
  );
  assert.equal(
    inline.cleaned,
    "Given $x_i   - y_i$ and \\(z = -1\\), we compute the norm."
  );
  assert.equal(inline.stats.preserved_formulas, 2);
  assert.equal(inline.stats.collapsed_spaces, 0);

  // 独立数学公式行 + 尾部编号 + 负号不被误删
  const standalone = cleanPdfText(
    "The objective is\nL(θ) = ∑ (y_i - ŷ_i)^2    (2.3)\nwhere y_i is\nthe target."
  );
  assert.equal(
    standalone.cleaned,
    "The objective is\nL(θ) = ∑ (y_i - ŷ_i)^2    (2.3)\nwhere y_i is the target."
  );
  assert.equal(standalone.stats.preserved_formulas, 1);
  assert.equal(standalone.stats.joined_lines, 1);

  const minusLine = cleanPdfText("x_1 = a_1 + a_2 -\na_3 + a_4");
  assert.equal(minusLine.cleaned, "x_1 = a_1 + a_2 -\na_3 + a_4");
  assert.equal(minusLine.stats.merged_hyphens, 0);

  // 货币金额不被误判为行内公式
  const currency = cleanPdfText("Costs $5 and\nsaves $10 today.");
  assert.equal(currency.cleaned, "Costs $5 and saves $10 today.");
  assert.equal(currency.stats.preserved_formulas, 0);
});

test("cleanPdfText: CJK 折行、空格折叠与幂等性", () => {
  assert.equal(cleanPdfText("中文\n换行").cleaned, "中文换行");
  assert.equal(cleanPdfText("中文\nEnglish").cleaned, "中文 English");
  assert.equal(cleanPdfText("これは\nテストです").cleaned, "これはテストです");

  const spaces = cleanPdfText("col1    col2  keep2");
  assert.equal(spaces.cleaned, "col1 col2  keep2");
  assert.equal(spaces.stats.collapsed_spaces, 1);

  const complex =
    "Our state-of-the-\nart model ensures integri-\nty.\n\n$$\nE = mc^2 - 1\n$$\n\nIt scales\nwell.";
  const first = cleanPdfText(complex);
  const second = cleanPdfText(first.cleaned);
  assert.equal(second.cleaned, first.cleaned);
  assert.equal(second.changed, false);
});

test("状态机流转：待整理 → 预览 → 应用整理 → 还原原文 → 重新应用整理", () => {
  const raw = "We evaluate state-of-the-\nart integri-\nty.";
  let state = createIdleCleanupState();
  assert.equal(state.mode, "idle");

  // 1. 粘贴含断行文本 → 进入待整理态
  state = syncCleanupStateForInput(state, raw);
  assert.equal(state.mode, "available");
  assert.equal(state.cleanedText, "We evaluate state-of-the-art integrity.");
  assert.equal(state.previewOpen, false);
  assert.ok(formatCleanupSummary(state.stats, state.mode).includes("2 处断行"));

  // 2. 展开与收起预览
  state = toggleCleanupPreview(state);
  assert.equal(state.previewOpen, true);
  state = toggleCleanupPreview(state, false);
  assert.equal(state.previewOpen, false);

  // 3. 应用整理 → 进入已整理态
  const applied = applyCleanup(state);
  assert.ok(applied);
  state = applied.state;
  assert.equal(state.mode, "applied");
  assert.equal(applied.text, "We evaluate state-of-the-art integrity.");
  assert.ok(formatCleanupSummary(state.stats, state.mode).includes("已整理"));

  // 4. 同步同一整理后文本不丢失已整理态
  assert.equal(syncCleanupStateForInput(state, applied.text), state);

  // 5. 还原原文 → 进入已还原态并恢复未整理文本
  const restored = restoreOriginal(state);
  assert.ok(restored);
  state = restored.state;
  assert.equal(state.mode, "restored");
  assert.equal(restored.text, raw);

  // 6. 从已还原态再次切回应用整理
  const reapplied = applyCleanup(state);
  assert.ok(reapplied);
  assert.equal(reapplied.state.mode, "applied");
  assert.equal(reapplied.text, "We evaluate state-of-the-art integrity.");

  // 7. 划词/截图自动整理直达已整理态
  const autoApplied = createAppliedCleanupState("integri-\nty", "integrity");
  assert.equal(autoApplied.mode, "applied");
  assert.equal(autoApplied.rawText, "integri-\nty");
  assert.equal(autoApplied.cleanedText, "integrity");
  assert.equal(autoApplied.stats.merged_hyphens, 1);

  // 8. 文本未变化时返回 idle
  assert.equal(createAppliedCleanupState("hello", "hello").mode, "idle");
  assert.equal(syncCleanupStateForInput(state, "plain single line").mode, "idle");
});
