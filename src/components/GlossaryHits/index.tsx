import type { WordInfo } from "../../types";
import { buildGlossaryComparison } from "../../lib/glossary";
import { CheckIcon, CopyIcon } from "../icons";
import { GlossaryHitsView } from "./view";
import s from "./index.module.css";

export interface GlossaryHitsProps {
  sourceText: string;
  info:
    | Pick<WordInfo, "senses" | "glossary_project" | "glossary_hits" | "raw_senses">
    | null
    | undefined;
  copied?: boolean;
  onCopy?: (rawTranslation: string) => void;
  defaultExpanded?: boolean;
}

/** 翻译结果术语表命中区块：展示项目徽章、原文高亮、术语芯片与原始译文对照 */
export default function GlossaryHits({
  sourceText,
  info,
  copied = false,
  onCopy,
  defaultExpanded = true,
}: GlossaryHitsProps) {
  const comparison = buildGlossaryComparison(sourceText, info);
  return (
    <GlossaryHitsView
      comparison={comparison}
      copied={copied}
      onCopy={onCopy}
      defaultExpanded={defaultExpanded}
      classes={s}
      copyIcon={<CopyIcon />}
      checkIcon={<CheckIcon />}
    />
  );
}
