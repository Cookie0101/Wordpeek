import { useEffect, useState } from "react";
import s from "./index.module.css";

// 只占译文区域，等待时仍能编辑原文、切换方向。
export default function TranslationStatus({ show, source }: { show: boolean; source?: string }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!show) return;
    const timer = setTimeout(() => setSlow(true), 2000);
    return () => { clearTimeout(timer); setSlow(false); };
  }, [show]);
  return show ? (
    <div className={s.progress} role="status">
      {source ? "正在查询 " + source + "…" : slow ? "仍在等待译文，可以继续编辑原文" : "正在翻译…"}
    </div>
  ) : null;
}
