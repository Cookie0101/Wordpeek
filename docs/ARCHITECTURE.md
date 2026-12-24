# Wordpeek 架构与数据流

Wordpeek 使用 Tauri 2。React 渲染每个窗口的界面，Rust 管理系统集成、翻译请求和持久化。各 WebView 的内存相互独立，不能假设修改某个 React 状态就会同步到其他窗口。

## 从操作找到入口

| 操作 | 前端 | 原生层 |
| --- | --- | --- |
| 划词与关联词 | [Popup](../src/components/Popup/index.tsx)、[划词提示](../src/components/SelectionIcon/index.tsx) | [选区处理](../src-tauri/src/selection/)、[全局快捷键](../src-tauri/src/hotkeys.rs) |
| 截图 | [框选界面](../src/components/ScreenshotPage/index.tsx)、Popup | [会话与裁剪](../src-tauri/src/screenshot.rs)、[OCR](../src-tauri/src/ocr.rs) |
| 输入翻译 | [InputPage](../src/components/InputPage/index.tsx) | [翻译命令](../src-tauri/src/translate/mod.rs)、[翻译管线](../src-tauri/src/translate/pipeline.rs) |
| 设置与外观 | [设置页](../src/components/Settings/index.tsx)、[表单状态](../src/hooks/useConfigForm.ts) | [窗口管理](../src-tauri/src/windows.rs)、[外观校验](../src-tauri/src/appearance.rs) |
| 收藏与术语 | [学习记录](../src/lib/vocab.ts)、[术语表](../src/lib/glossary.ts) | [学习库](../src-tauri/src/vocab.rs)、[术语库](../src-tauri/src/glossary.rs) |

[原生入口](../src-tauri/src/main.rs) 注册命令和插件。[App.tsx](../src/App.tsx) 按 `?page=` 选择组件，默认显示 Popup。新增跨窗口能力时，对照 [TS 类型](../src/types.ts)、Rust 命令参数、事件载荷和[窗口权限](../src-tauri/capabilities/default.json)，只授予所需权限。

## 一次翻译经过哪些步骤

1. 划词从选区取得原文，输入窗从编辑区取值。截图先冻结画面，框选后将 CSS 坐标换算为快照物理像素，再交给系统 OCR。
2. 主卡片按 `shotId` 接受截图事件。识别较慢时可先显示进度，拿到可编辑文本后再请求翻译。进度事件不能消耗最终结果的接收资格。
3. `translate` 根据文本和目标语言选择可用渠道。符合条件的查询先尝试本地 MDX，再按词典模式查缓存或在线词典。仍未命中时可能进入句子翻译。超时、冷却和末源预留时间集中在翻译管线处理。
4. [进度通道](../src/hooks/useTranslationFeedback.ts) 显示当前来源。[弹窗守卫](../src/lib/popupLifecycle.ts) 分开跟踪窗口生命周期和翻译请求。切换词条或关闭后，过期回包不能覆盖新译文或抢回焦点。

## 持久化边界

| 数据 | 位置 | 维护要点 |
| --- | --- | --- |
| 当前配置、窗口尺寸、分栏及外观 | 应用配置目录下的 `config.json` | 只更新负责的字段。不要用过期的完整配置覆盖其他窗口刚写入的值 |
| 命名外观预设 | WebView 的 IndexedDB，库 `wordpeek-appearance`，表 `presets` | [预设实现](../src/lib/appearancePresets.ts) 独立保存图片。单独复制配置文件不包含预设 |
| 历史与生词 | `study_store.json` | 两张列表独立，历史上限 500 条。撤销快照仅在内存短暂保留，重启后失效 |
| 术语项目 | `glossaries.json` | 保留原始译文，命中内容由界面单独展示 |
| 词典缓存 | [缓存模块](../src-tauri/src/translate/dict_cache.rs) | 注意大小写、访问顺序、清空与延迟写盘的竞争 |

排查问题时记录窗口标签、请求序号、阶段与耗时。避免把选区正文、截图、配置密钥或完整请求地址写入诊断输出。

另见[窗口生命周期](WINDOW_LIFECYCLE.md)和[测试指南](TESTING.md)。
