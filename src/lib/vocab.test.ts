import test from "node:test";
import assert from "node:assert/strict";
import type { HistoryEntry, VocabEntry, WordInfo } from "../types.ts";
import {
  ANKI_TSV_HEADER,
  buildStudyPayloadFromWordInfo,
  containsImagePayload,
  filterStudyEntries,
  formatVocabTsv,
  normalizeWordKey,
  parseTagsInput,
  sanitizeTsvCell,
  stripImagePayloads,
} from "./vocab.ts";

function makeVocab(overrides: Partial<VocabEntry> = {}): VocabEntry {
  return {
    id: "v-1",
    word: "ephemeral",
    translation: "adj. 短暂的",
    senses: ["adj. 短暂的"],
    usphone: "ɪˈfemərəl",
    ukphone: "ɪˈfem.ər.əl",
    source: "youdao",
    source_label: "有道词典",
    origin: "selection",
    created_at: 1000,
    updated_at: 1000,
    note: "",
    tags: [],
    ...overrides,
  };
}

function makeHistory(overrides: Partial<HistoryEntry> = {}): HistoryEntry {
  return {
    id: "h-1",
    word: "algorithm",
    translation: "n. 算法",
    senses: ["n. 算法"],
    usphone: "ˈælɡərɪðəm",
    ukphone: null,
    source: "cambridge",
    source_label: "剑桥双解",
    origin: "screenshot",
    created_at: 1000,
    updated_at: 2000,
    lookup_count: 2,
    ...overrides,
  };
}

test("filterStudyEntries: 大小写不敏感多字段搜索与多词 AND 过滤", () => {
  const vocabList: VocabEntry[] = [
    makeVocab({
      id: "v1",
      word: "Transformer",
      translation: "变换器；自注意力模型",
      note: "论文核心架构",
      tags: ["NLP", "Paper"],
    }),
    makeVocab({
      id: "v2",
      word: "Latency",
      translation: "延迟",
      note: "P99 尾延迟",
      tags: ["Systems"],
      source_label: "剑桥双解",
    }),
  ];

  assert.equal(filterStudyEntries(vocabList, "").length, 2);
  assert.equal(filterStudyEntries(vocabList, "   ").length, 2);
  assert.equal(filterStudyEntries(vocabList, "transformer")[0].id, "v1");
  assert.equal(filterStudyEntries(vocabList, "PAPER 架构")[0].id, "v1");
  assert.equal(filterStudyEntries(vocabList, "systems 剑桥")[0].id, "v2");
  assert.equal(filterStudyEntries(vocabList, "paper systems").length, 0);

  const historyList: HistoryEntry[] = [makeHistory()];
  assert.equal(filterStudyEntries(historyList, "SCREENSHOT 算法").length, 1);
  assert.equal(filterStudyEntries([], "anything").length, 0);
});

test("sanitizeTsvCell & formatVocabTsv: Anki 文件头、制表符/CRLF/换行/引号/空字段/CJK/IPA", () => {
  assert.equal(sanitizeTsvCell("line1\r\nline2\tcol\nline3"), "line1；line2 col；line3");
  assert.equal(sanitizeTsvCell('say "hi"'), '"say ""hi"""');
  assert.equal(sanitizeTsvCell("   "), "");

  const emptyTsv = formatVocabTsv([]);
  assert.equal(emptyTsv, `${ANKI_TSV_HEADER}\n`);

  const entries: VocabEntry[] = [
    makeVocab({
      word: 'say "hello"\tworld',
      translation: "问候\r\n打招呼\t口语",
      usphone: "həˈloʊ",
      ukphone: "həˈləʊ",
      note: '备注 "引号"\n第二行',
      tags: ["日常 口语", "CET6"],
    }),
    makeVocab({
      id: "v2",
      word: "空字段中文",
      translation: "",
      senses: ["释义甲", "释义乙"],
      usphone: null,
      ukphone: null,
      note: "",
      tags: [],
    }),
    makeVocab({
      id: "v3",
      word: "#pragma",
      translation: "编译指示",
      usphone: "/ˈpræɡmə/",
      ukphone: null,
      note: "",
      tags: ["C++"],
    }),
  ];

  const tsv = formatVocabTsv(entries);
  assert.equal(tsv.includes("\r"), false);
  const lines = tsv.trimEnd().split("\n");
  assert.equal(lines[0], "#separator:tab");
  assert.equal(lines[1], "#html:false");
  assert.equal(lines[2], "#tags column:5");
  assert.equal(lines.length, 6);

  for (const row of lines.slice(3)) {
    assert.equal(row.split("\t").length, 5);
  }

  const row1 = lines[3].split("\t");
  assert.equal(row1[0], '"say ""hello"" world"');
  assert.equal(row1[1], "问候；打招呼 口语");
  assert.equal(row1[2], "US /həˈloʊ/ · UK /həˈləʊ/");
  assert.equal(row1[3], '"备注 ""引号""；第二行"');
  assert.equal(row1[4], "日常_口语 CET6");

  const row2 = lines[4].split("\t");
  assert.equal(row2[0], "空字段中文");
  assert.equal(row2[1], "释义甲；释义乙");
  assert.equal(row2[2], "");
  assert.equal(row2[3], "");
  assert.equal(row2[4], "");

  const row3 = lines[5].split("\t");
  assert.equal(row3[0], '"#pragma"');
  assert.equal(row3[2], "US /ˈpræɡmə/");
});

test("containsImagePayload & buildStudyPayloadFromWordInfo: 截图与富文本绝不携带原图", () => {
  const pngDataUrl =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  assert.equal(containsImagePayload(pngDataUrl), true);
  assert.equal(containsImagePayload("normal English text 你好"), false);
  assert.equal(stripImagePayloads(`hello ${pngDataUrl} world`), "hello world");

  const shotWordInfo: WordInfo = {
    word: "attention",
    source: "youdao",
    source_label: "有道词典",
    usphone: "əˈtenʃn",
    ukphone: "əˈtenʃn",
    senses: ["n. 注意力", pngDataUrl, `n. 关注 <img src="${pngDataUrl}">`],
    word_forms: [],
    synos: [],
    exam_types: [],
    html: `<div><img src="${pngDataUrl}" /></div>`,
  };

  const payload = buildStudyPayloadFromWordInfo(shotWordInfo, "screenshot");
  assert.ok(payload);
  assert.equal(payload.origin, "screenshot");
  assert.equal(payload.word, "attention");
  assert.deepEqual(payload.senses, ["n. 注意力", "n. 关注"]);
  assert.equal(payload.translation, "n. 注意力；n. 关注");
  assert.equal("html" in payload, false);
  assert.equal(JSON.stringify(payload).includes("data:image/"), false);

  // 纯图片作为词条或译文：返回 null 拦截
  assert.equal(
    buildStudyPayloadFromWordInfo({ ...shotWordInfo, word: pngDataUrl }, "screenshot"),
    null
  );
  assert.equal(
    buildStudyPayloadFromWordInfo(
      { ...shotWordInfo, senses: [pngDataUrl] },
      "screenshot"
    ),
    null
  );
  assert.equal(
    buildStudyPayloadFromWordInfo({ ...shotWordInfo, word: "   " }, "selection"),
    null
  );
});

test("normalizeWordKey & parseTagsInput: 去重归一化与空态边界", () => {
  assert.equal(normalizeWordKey("  Hello   World "), "hello world");
  assert.equal(normalizeWordKey("HELLO world"), "hello world");
  assert.equal(normalizeWordKey("   "), "");

  assert.deepEqual(parseTagsInput("GRE, 论文；gre  NLP，nlp"), ["GRE", "论文", "NLP"]);
  assert.deepEqual(parseTagsInput("   , ； "), []);
});
