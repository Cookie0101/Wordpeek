import type { DictMode } from "../types";

/** 翻译源唯一登记处：id 与 Rust 侧 translate/sources/ 一致。
 *  结果行标签、设置页选项都从这里取，别再各处硬编码「译文」或源名。 */
export const SOURCE_LABELS: Record<string, string> = {
  youdao: "有道词典",
  cambridge: "剑桥双解",
  eudic: "欧路词典",
  mdx: "本地词典",
  niutrans: "小牛翻译",
  custom_deepl: "自建 DeepL",
  deepl: "DeepL 翻译",
  bing: "必应翻译",
};

/** 词典类来源（卡片按单词/词典版式渲染，展示音标/标签/例句或本地 MDX HTML） */
const DICT_SOURCES = new Set(["youdao", "cambridge", "eudic", "mdx"]);

export function isDictSource(source: string): boolean {
  return DICT_SOURCES.has(source);
}

/** 内置单词词典的一句话特点说明（设置页展示） */
export const DICT_SOURCE_HINTS: Record<string, string> = {
  youdao: "音标 · 词形 · 考试标签",
  cambridge: "英汉双解 · 例句 · CEFR",
  eudic: "简明释义 · 音标 · 近义词",
};

/** 词典在线 / 离线缓存模式文案 */
export const DICT_MODE_OPTIONS: { value: DictMode; label: string }[] = [
  { value: "offline_first", label: "离线优先" },
  { value: "offline_only", label: "仅离线" },
  { value: "online_only", label: "仅在线" },
  { value: "off", label: "关闭" },
];

/** 结果行标签：显示这次真正出结果的源；未知源（后端新增但前端没登记）退回 fallback */
export function sourceLabel(source: string, fallback = "译文"): string {
  return SOURCE_LABELS[source] ?? fallback;
}
