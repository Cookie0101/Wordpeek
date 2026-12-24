# Wordpeek — 极简划词翻译

选中文字，按 **`Alt+Z`** 或点选区旁的小图标，就能在原处查词。遇到无法选中的字幕或扫描件，用 **`Alt+S`** 框选。想自己输入原文，用 **`Alt+X`**。

![](https://img.shields.io/badge/platform-Windows%20%7C%20macOS-blue) ![](https://img.shields.io/badge/license-MIT-green) [![](https://img.shields.io/github/stars/Cookie0101/Wordpeek?style=flat&label=star)](https://github.com/Cookie0101/Wordpeek/stargazers)

> [!IMPORTANT]
> **Fork 维护说明**
> 本仓库基于上游项目 [mrzym99/Wordpeek](https://github.com/mrzym99/Wordpeek) Fork 并由 [Cookie0101](https://github.com/Cookie0101) 独立维护与二次开发。
>
> - 本版本包含自定义调整与更新，与原版可能存在差异。
> - 使用本仓库构建/发布的版本时如遇到 Bug 或问题，请**直接在本仓库 [Issues](../../issues) 反馈，切勿前往原仓库或原作者交流群反馈本分支的问题**，以免打扰原作者。
> - 如需原版 Wordpeek，请前往上游仓库 [mrzym99/Wordpeek](https://github.com/mrzym99/Wordpeek)。

## 演示

![](./src/assets/demo.gif)

## 下载安装

在 [GitHub Releases](https://github.com/Cookie0101/Wordpeek/releases) 展开所需版本的 Assets，按系统选择文件。各平台独立打包，同一版本的文件可能分批出现。

| 平台 | 文件 | 使用方式 |
| --- | --- | --- |
| Windows x64 | `Wordpeek_*_x64-setup.exe` | 安装后从开始菜单打开 |
| Windows x64 | `Wordpeek_*_x64-portable.exe` | 直接运行，配置和学习数据仍写入本机用户目录 |
| macOS 11+，Apple Silicon | `Wordpeek_*_aarch64.dmg` | 打开镜像，将 Wordpeek 拖到「应用程序」 |

遇到系统安全提示时，请先核对仓库、版本和文件来源。来源不明或收到恶意软件警报时请停止运行。也可以按下文从源码构建。

macOS 用户可在「设置 → 系统权限」检查授权。在系统「隐私与安全性」中，划词读取选区需要「辅助功能」，截图翻译需要「屏幕录制」。按需授权后重启 Wordpeek。

## 快速上手

以下为默认快捷键。macOS 用 `⌥ Option` 代替 `Alt`。如与其他软件冲突，在「设置 → 常规与快捷键」重新录制。

| 快捷键 | 操作 |
| --- | --- |
| `Alt+Z` | 翻译选中的单词或句子 |
| `Alt+S` | 框选屏幕，识别文字并翻译 |
| `Alt+X` | 打开输入翻译窗口 |
| `Alt+W` | 开启或关闭划词轻提示 |

### 划词、截图与输入

- **划词**。要对照原文阅读，点图钉固定卡片。点词形或同义词继续查词，用返回和前进切换词条。划词卡和输入窗可用 `Ctrl+Shift+C` 复制译文，macOS 用 `⌘+Shift+C`。
- **截图**。默认松手后在本机识别。按住 `Shift` 松手进入微调，方向键移动选区，`Shift+方向键` 调整大小，`Enter` 确认，`Esc` 取消。识别有误时可直接改原文，按 `Enter` 重译。
- **输入**。输入或粘贴后按 `Enter` 翻译，`Shift+Enter` 换行。可撤销清空，也可在窗口内划词查词。勾选「自动翻译」后，停止输入约 500 毫秒才会触发翻译，仅对本次窗口有效。
- **阅读 PDF**。在弹窗或输入窗预览断行与断词整理效果。遇到公式或原有连字符被误改，可以还原原文重译。

## 翻译源与离线词典

在「设置 → 翻译源」选择分组。拖动行首手柄调整查询顺序，按 `Esc` 取消拖动。也可用 `Tab` 聚焦手柄，再按上下方向键排序。

| 分组 | 可配置内容 |
| --- | --- |
| 本地词典 | 导入、重命名或排序多本 MDict（`.mdx`）词典，支持 `entry://` 词条内链 |
| 单词词典 | 有道、剑桥双解、欧路可分别设置离线优先、仅离线、仅在线或关闭 |
| 句子翻译 | 可配置 DeepL 免费源、小牛翻译、自建 DeepL 或 DeepLX 端点并测试连接，必应固定在末尾兜底 |

符合条件的词条会先查本地词典。词典未命中时可能继续走句子翻译。「仅离线」只约束对应词典，不能保证整次翻译都离线。

## 历史、生词本与术语表

- 在「历史与生词」搜索词条、译文、备注或标签。点「管理」可全选当前筛选结果、批量删除或只导出选中的生词。删除后可短时撤销最近一次操作。清空历史会保留生词本。
- 导入 Anki 时使用 UTF-8 编码和制表符分隔的 TSV 文件。
- 在「术语表」按项目维护或批量导入术语，启用项目后可对照高亮术语与原始译文。按 `Ctrl+F` 搜索，空格分隔多个关键词。编辑时按 `Ctrl+Enter` 保存或 `Esc` 取消，macOS 可用 `⌘` 替代 `Ctrl`。

## 外观与窗口布局

在设置侧栏搜索「预设」「背景」或「快捷键」，按 `Enter` 跳到首个匹配分组。「外观」可同时预览浅色与深色效果。选好主题、配色和背景后，在「我的预设」命名保存。恢复默认外观会保留本机预设。

设置窗和输入窗支持缩放、最大化，重开时恢复布局。输入工作区宽度达到 780 个 CSS 像素时，原文与译文并排显示。拖动分隔条调整两栏比例，双击恢复默认。设置侧栏也可以这样调整。截图结果卡与划词卡分别记忆宽度。

## 隐私与数据存储

截图 OCR 在本机完成，学习记录不保存截图原图。使用在线词典或翻译服务时，查询文本可能发往按优先级尝试的多个服务。自动翻译开启期间，停顿处尚未写完的文本也可能被发送。

历史、生词本、术语表和配置保存在本机。关闭记录历史后仍可手动收藏生词。反馈问题时请遮盖原文、密钥、私人端点和个人路径，避免上传完整配置文件。

## 常见问题

**选中文字后没有提示图标？** 先用 `Alt+Z` 试译，再用 `Alt+W` 切换轻提示。检查快捷键冲突，macOS 还需检查辅助功能权限。

**怎样关闭设置窗或退出程序？** 关闭设置窗后程序仍在托盘或菜单栏运行。首次关闭最多等待外观写入两秒，再次关闭可直接退出设置窗。要完全退出，请使用托盘或菜单栏的退出选项。

**怎样更新？** 在「设置 → 关于」检查更新。Windows 下载并验签后安装重启，macOS 前往 Releases 下载对应 DMG。查看[更新日志](CHANGELOG.md)了解各版本改动。

## 从源码构建

建议使用与 CI 一致的 Node.js 22（22.13 或更高的 22.x）及 Rust stable。Windows 需要 MSVC 和 [Visual Studio Build Tools](https://visualstudio.microsoft.com/zh-hans/visual-cpp-build-tools/)，macOS 需要 Xcode Command Line Tools。

```sh
npm ci
npm run tauri build
```

开发时可用 `npm run tauri dev`。另见[开发规范](CONTRIBUTING.md)、[测试指南](docs/TESTING.md)和[路线图](docs/ROADMAP.md)。

## 反馈与致谢
- 本分支的 Bug、建议或使用问题，请直接在本仓库 [Issues](../../issues) 提交（请勿向原项目反馈本 Fork 的问题）。
- 感谢原作者 [mrzym99](https://github.com/mrzym99) 开源了优秀的 [Wordpeek](https://github.com/mrzym99/Wordpeek) 项目。

## 许可证

[MIT](./LICENSE)
