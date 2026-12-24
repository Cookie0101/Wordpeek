# 界面与交互规范

## 视觉与反馈

- 在[全局样式](../src/styles/global.css)中复用 `--paper`、`--ink`、`--line`、`--dur` 和 `--ease` 等变量。局部布局写入组件的 CSS Module。浅色、深色、自定义强调色和图片背景都要保证正文与按钮可读。
- 图标按钮提供可读的操作名称和键盘焦点。危险色留给删除、清空和失败提示。普通管理状态不使用整栏警告色。
- 尊重 `prefers-reduced-motion`。加载反馈放在结果区域，允许继续编辑、切方向或取消。切换来源时更新提示，失败时保留原文和可执行的重试入口。

## 按场景检查

| 场景 | 预期交互 | 实现参考 |
| --- | --- | --- |
| 划词 | 固定状态可辨认，关联词支持返回与前进，慢请求不能覆盖新词 | [Popup](../src/components/Popup/index.tsx) |
| 输入 | Enter 翻译，Shift+Enter 换行。输入法组合期间不触发自动翻译。编辑后旧结果不能当作新译文复制 | [InputPage](../src/components/InputPage/index.tsx) |
| 截图 | 普通松手直接识别，Shift 松手才微调。放大镜避开光标，接近屏幕边缘时调整位置 | [ScreenshotPage](../src/components/ScreenshotPage/index.tsx) |
| 排序 | 只从手柄起拖。Esc 取消，方向键排序。固定兜底项不参与拖动 | [拖动逻辑](../src/hooks/usePointerSort.ts) |
| 外观 | 分组编辑时保持双主题预览可见。悬停只预览，确认后保存。覆盖或删除预设要明确目标 | [外观页](../src/components/Settings/components/AppearanceTab/index.tsx) |
| 学习管理 | 全选只作用于当前筛选结果。变更查询后重置勾选和确认状态，批量操作前显示数量 | [历史与生词](../src/components/Settings/components/VocabTab/index.tsx) |

## 自适应与键盘

输入窗使用[共享断点](../src/lib/layout.ts)判断工作区宽度。在断点两侧检查单栏、双栏、拖动分隔条、双击恢复和键盘微调。设置窗用窄宽度验证长标签、搜索和批量操作。最大化时不要用内容自适应反向缩小窗口。

Esc 优先取消当前拖动或编辑。中文输入法选词时避免误提交。窗口级复制快捷键只在有有效译文时生效。涉及关闭、焦点或原生尺寸时再查[窗口生命周期](WINDOW_LIFECYCLE.md)。
