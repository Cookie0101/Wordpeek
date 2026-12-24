# 窗口生命周期

## 窗口职责

| 标签 | 用途 | 关闭与布局 |
| --- | --- | --- |
| `main` | 划词和截图结果共用的卡片 | 收起后复用，清理旧请求和定位任务。划词与截图宽度分别保存 |
| `settings` | 设置 | 按需创建，关闭销毁。首次关闭为外观保存留出时间 |
| `input` | 输入翻译 | 按需创建，关闭销毁。与设置窗各自恢复正常尺寸和最大化状态 |
| `icon`、`screenshot`、`hud` | 划词轻提示、全屏框选、短时回执 | 透明浮层。跳过普通标题栏及背景处理。框选遮罩与显示结果的卡片是两个窗口 |

## 打开设置窗

[窗口管理](../src-tauri/src/windows.rs) 的 `open_settings` 供托盘、二次启动与前端命令复用。Windows 单实例回调可能运行在处理 `WM_COPYDATA` 的线程上。同步嵌套创建 WebView2 时，快速关闭再打开可能卡住。

- 由 `spawn_blocking` 调度 `show_settings`，让调用方能尽快返回。原生建窗仍由 `run_on_main_thread` 执行。
- 已存在的窗口先解除最小化，再显示和聚焦。排队建窗前后都检查标签，避免并发创建同名窗口。
- 新窗以隐藏状态创建。[布局恢复](../src/hooks/useWindowLayoutPersistence.ts) 读取配置后显示，必要时恢复最大化。读取慢时允许先用默认布局显示。
- [布局计算](../src/lib/layout.ts) 分开记录正常尺寸和最大化标志。不要把最大化时的屏幕尺寸写成还原尺寸。

## 关闭设置窗

[原生处理器](../src-tauri/src/windows.rs) 和[前端保存队列](../src/hooks/useConfigForm.ts) 共同完成以下流程。

1. 每个窗口独立持有 `SettingsClose`。首次 `CloseRequested` 注册专属的一次性回执，再向设置页发送 `settings-close-request`。找不到窗口或事件发送失败时放行原生关闭。
2. 发送成功后，原生层只拦截第一次关闭。前端等待正在执行的外观写入结束，再发回 `settings-close-ready-<编号>`。回执表示等待结束，不证明写盘成功。
3. 收到回执或等待满两秒，原生层移除监听。若原窗口尚未销毁，调用该实例的 `destroy()`。异步回调不能只凭标签重新查找目标，否则可能误关新窗。
4. 等待期间再次关闭，或首次销毁失败后重试，直接走系统关闭路径。`Destroyed` 标记旧实例已结束，迟到的任务无需再销毁。

**保存边界**　等待只覆盖外观写入队列。强制关闭或超时可能丢失末次尚未完成的修改。避免在 React 再注册会自动销毁设置窗的 `onCloseRequested`，或从关闭回调递归调用 `close()`。

## 回归检查

修改窗口代码时同时检查关闭、重开、主程序常驻和焦点。单测 `settings_close_only_defers_once_and_never_targets_a_reopened_window` 覆盖状态转换。Windows 消息循环和 WebView2 的行为须按[实机用例](TESTING.md)单独验证。
