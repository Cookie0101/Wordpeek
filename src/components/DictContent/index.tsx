import type { MouseEvent } from "react";
import type { WordInfo } from "../../types";
import SenseList from "../SenseList";
import s from "./index.module.css";

interface DictContentProps {
  info: WordInfo;
  /** 本地 MDX 词条内 `entry://word` 链接点击时就地跳转查词 */
  onJump?: (word: string) => void;
}

/** 词典正文统一渲染：
 *  - 本地 MDX 词典：渲染经后端清洗的安全 HTML，并支持点击 `entry://` 词条内链跳转；
 *  - 在线 / 缓存词典（有道 / 剑桥 / 欧路）：SenseList 中文释义 + 可选英文原版释义 + 双语例句 */
export default function DictContent({ info, onJump }: DictContentProps) {
  const handleMdxClick = (e: MouseEvent<HTMLDivElement>) => {
    const link = (e.target as HTMLElement).closest<HTMLAnchorElement>("a[data-mdx-entry]");
    if (!link) return;
    e.preventDefault();
    const target = link.dataset.mdxEntry?.trim();
    if (target && onJump) onJump(target);
  };

  if (info.html) {
    return (
      <div
        className={s.mdxBody}
        onClick={handleMdxClick}
        dangerouslySetInnerHTML={{ __html: info.html }}
      />
    );
  }

  const enDefs = info.en_defs ?? [];
  const examples = info.examples ?? [];

  return (
    <>
      <SenseList senses={info.senses} />

      {enDefs.length > 0 && (
        <div className={s.section}>
          <div className={s.sectionTitle}>英文释义</div>
          <ul className={s.enDefs}>
            {enDefs.map((def, i) => (
              <li key={i}>{def}</li>
            ))}
          </ul>
        </div>
      )}

      {examples.length > 0 && (
        <div className={s.section}>
          <div className={s.sectionTitle}>双语例句</div>
          <ul className={s.examples}>
            {examples.slice(0, 1).map((ex, i) => (
              <li key={i} className={s.exampleItem}>
                <div className={s.exampleEn}>{ex.en}</div>
                {ex.zh && <div className={s.exampleZh}>{ex.zh}</div>}
              </li>
            ))}
          </ul>
          {examples.length > 1 && (
            <details key={info.word} className={s.more}>
              <summary>更多例句 · {examples.length - 1}</summary>
              <ul className={s.examples}>
                {examples.slice(1).map((ex, i) => (
                  <li key={i} className={s.exampleItem}>
                    <div className={s.exampleEn}>{ex.en}</div>
                    {ex.zh && <div className={s.exampleZh}>{ex.zh}</div>}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
    </>
  );
}
