import { useEffect, useRef, useState } from "react";
import { VolumeIcon } from "../icons";
import { playVoice } from "../../lib/voice";

/** 有道音标 + 发音（volume-2 图标 美 / 英）：Popup 划词卡 / InputPage 输入翻译共用 */
export default function Phonetic({
  word,
  usphone,
  ukphone,
}: {
  word: string;
  usphone: string | null;
  ukphone: string | null;
}) {
  const [playing, setPlaying] = useState<1 | 2 | null>(null);
  const timerRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    return () => {
      if (timerRef.current !== undefined) clearTimeout(timerRef.current);
    };
  }, []);

  const trigger = (type: 1 | 2) => {
    playVoice(word, type);
    setPlaying(type);
    if (timerRef.current !== undefined) clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setPlaying(null), 650);
  };

  return (
    <span className="phonetic-container">
      {usphone && (
        <button
          type="button"
          className={playing === 2 ? "phonetic playing" : "phonetic"}
          title="播放美音"
          onClick={() => trigger(2)}
        >
          <VolumeIcon /> 美 {usphone}
        </button>
      )}
      {ukphone && (
        <button
          type="button"
          className={playing === 1 ? "phonetic playing" : "phonetic"}
          title="播放英音"
          onClick={() => trigger(1)}
        >
          <VolumeIcon /> 英 {ukphone}
        </button>
      )}
    </span>
  );
}
