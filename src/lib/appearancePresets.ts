import type { AppearanceConfig, ThemeMode } from "./appearance";

export interface AppearancePreset {
  name: string;
  theme: ThemeMode;
  appearance: AppearanceConfig;
}

// 切换为非图片风格时，当前设置中可能仍保留上次选用的图片，不将隐藏图片复制到预设。
export function capturePreset(name: string, theme: ThemeMode, cfg: AppearanceConfig): AppearancePreset {
  return {
    name: name.trim(),
    theme,
    appearance: { ...cfg, bg_image: cfg.bg_style === "image" ? cfg.bg_image : null },
  };
}

// 背景图可能有几 MB。独立存储，避免每次读取应用配置都加载全部图片。
const storeName = "presets";
function transaction<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    const open = indexedDB.open("wordpeek-appearance", 1);
    open.onupgradeneeded = () => open.result.createObjectStore(storeName, { keyPath: "name" });
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      try {
        const tx = db.transaction(storeName, mode);
        const request = run(tx.objectStore(storeName));
        tx.oncomplete = () => resolve(request.result);
        tx.onabort = () => reject(tx.error);
      } catch (error) {
        reject(error);
      } finally {
        db.close();
      }
    };
  });
}

export const listPresets = (): Promise<AppearancePreset[]> =>
  transaction("readonly", (store) => store.getAll());
export const savePreset = (preset: AppearancePreset, overwrite: boolean) =>
  transaction("readwrite", (store) => overwrite ? store.put(preset) : store.add(preset));
export const deletePreset = (name: string) =>
  transaction("readwrite", (store) => store.delete(name));
