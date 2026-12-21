import { useEffect, useRef, useState } from "react";
import { Channel } from "@tauri-apps/api/core";

/** 通道只接收来源名称，过期请求不得改动下一次查询的进度。 */
export function useTranslationFeedback() {
  const [source, setSource] = useState("");
  const latest = useRef(0);
  function progress() {
    const generation = ++latest.current;
    setSource("");
    const channel = new Channel<string>();
    channel.onmessage = name => {
      if (latest.current === generation) setSource(name);
    };
    return channel;
  }
  return { source, progress };
}

export function useCopyTranslation(copy: (() => void) | null) {
  useEffect(() => {
    if (!copy) return;
    const keydown = (event: KeyboardEvent) => {
      if (event.isComposing || event.repeat || event.altKey) return;
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.code === "KeyC") {
        event.preventDefault();
        copy();
      }
    };
    document.addEventListener("keydown", keydown);
    return () => document.removeEventListener("keydown", keydown);
  }, [copy]);
}
