# Wordpeek — 极简划词翻译

**极简** 开箱即用，配置极少，在任意窗口选中单词，弹出翻译卡片自动翻译。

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

## 功能

- **划词翻译**：选中文字后按快捷键（默认 `Alt+Z`）或点击划词轻提示弹出翻译卡片（macOS 将 `Alt` 替换为 `⌥ Option`）
- **截图翻译**：`Alt+S` 框选屏幕区域，松手后调用系统原生 OCR 离线识别，再翻译可编辑的原文。按住 Shift 松手可微调选区，方向键移动，Shift 加方向键缩放，Enter 确认
- **输入翻译**：`Alt+X` 唤出独立输入窗，打字/粘贴即译，支持窗口内划词迷你词典卡
- **离线词典（MDX）**：支持导入多本牛津、剑桥、朗文等本地 MDict (`.mdx`) 词典文件，`<1ms` 纯离线查词，支持自由重命名、优先级排序与词条内链（`entry://`）就地跳转
- **内置单词词典（在线 + 离线缓存双模式）**：内置**有道词典**、**剑桥双解**（含 CEFR 等级、英文原版释义与双语例句）、**欧路词典**，全免 Key，每本词典均可独立选择「离线优先 / 仅离线 / 仅在线 / 关闭」与优先级排序，查过的词自动存入本地 LRU 缓存
- **句子与长文翻译**：默认**必应翻译**自动兜底，支持开启 **DeepL 官方免费源**、配置**小牛翻译（Niutrans）**以及添加多组**自定义自建 DeepL / DeepLX 端点**（自动兼容 `/translate` 与 `/v2/translate`，本机与局域网服务自动直连不走代理），支持拖动手柄调整优先级、聚焦手柄后用方向键排序与一键测试连通性
- **PDF 论文文本整理**：自动合并段内断行与排版断词，保留段落、列表、数学公式与原有复合连字符，支持在弹窗与输入窗中预览对比、应用整理与一键还原重译
- **本地历史与生词本**：支持可关闭/搜索/清空的查词历史、独立收藏生词本（清空历史不影响生词本）、批量删除与限时撤销，可选中生词导出 Anki 兼容 UTF-8 TSV（默认不保存截图原图）
- **专业术语表**：按项目维护领域术语与批量导入，翻译结果自动高亮命中术语并保留原始译文供比对
- **常规与外观**：支持开机自启、自由录制快捷键（含冲突检测与一键恢复默认）、跟随系统 / 浅色 / 深色主题，以及 6 套预设配色/自定义强调色、多种背景风格、浅色与深色实时预览、本机自定义预设与一键恢复默认，详细更新记录见 [CHANGELOG.md](./CHANGELOG.md)
- **自动更新**：设置 → 关于里检查。Windows 下载验签后自动安装重启；macOS 可检查新版本并前往 Releases 下载安装包

## 下载安装

**Windows**：前往 [Releases](../../releases) 下载 `Wordpeek_x.x.x_x64-setup.exe` 安装。

**macOS**（Apple Silicon，macOS 11+）：前往 [Releases](../../releases) 下载 `Wordpeek_x.x.x_aarch64.dmg` 安装。（目前只出 arm64 包，支持 m 系列芯片）

### macOS 权限（首次运行必读）

macOS 首次使用需在「系统设置 → 隐私与安全性」授权两项：

| 权限     | 用途         |
| -------- | ------------ |
| 辅助功能 | 读取选中文本 |
| 屏幕录制 | 截图翻译     |

**授权后必须重启应用才生效**

Wordpeek 没有签名证书（ad-hoc 签名），系统把权限记在这一份二进制的指纹上，所以**每次重新构建、或换一个版本的安装包，都要重新授权一次**（旧勾选看似还在、实际不生效）：先跑下面的 `tccutil reset` 清掉旧记录，再重新勾选并重启。

不想手动找入口，可以在终端里：
```sh
# 去隔离（跳过 Gatekeeper）并启动；之后在 应用内「设置 → 系统权限」按提示逐项授权
xattr -dr com.apple.quarantine /Applications/Wordpeek.app && open -a Wordpeek

# 也可以直接跳面板（macOS 13+ 的新扩展 ID；系统设置一次只能显示一个面板，分行执行）
open "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_Accessibility"
open "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_ScreenCapture"
# macOS 11/12 把上面两行的 com.apple.settings.PrivacySecurity.extension 换成 com.apple.preference.security

# 授权状态卡住时重置记录再重新勾（勾选本身必须手动，命令行改不了 TCC）
tccutil reset Accessibility com.wordpeek.desktop
tccutil reset ScreenCapture com.wordpeek.desktop
```

### ⚠️ 安装时的安全提示

本项目没有代码签名证书，系统会拦截——**这是所有未签名软件的正常现象，不代表文件有问题**。

**macOS**：首次打开会被 Gatekeeper 拦下，提示「Apple 无法验证 “Wordpeek” 是否包含恶意软件」，解除拦截**关键是第 2 步不能跳**：

1. 把 Wordpeek 拖进「应用程序」，双击一次让它被拦下——弹窗里点「取消」或「完成」，**不要点「移到废纸篓」**
2. 打开「系统设置 → 隐私与安全性」，滚到「安全性」区域，这时才会出现「已阻止使用 “Wordpeek”」和「仍要打开」（没被拦过就不会出现这一行，很多人卡在这里）
3. 点「仍要打开」

**Windows**：SmartScreen 点「更多信息 → 仍要运行」；杀毒软件提示选「信任」或加白名单即可。

**为什么可以放心**：全部源码开放，可审阅或自行构建；应用**不收集、不上传任何个人信息**（查词历史、生词本与术语表均仅保存在本地配置目录，可随时关闭或清空）

## 从源码构建

前置：Node.js 18+、Rust；Windows 需 MSVC 工具链 + [Visual Studio Build Tools](https://visualstudio.microsoft.com/zh-hans/visual-cpp-build-tools/)，macOS 需 Xcode Command Line Tools（`xcode-select --install`）。

```bash
npm install
npm run tauri build
```

参与开发请参阅[开发规范](CONTRIBUTING.md)，了解如何拆分提交和验证改动。

## 反馈与致谢
- 本分支的 Bug、建议或使用问题，请直接在本仓库 [Issues](../../issues) 提交（请勿向原项目反馈本 Fork 的问题）。
- 感谢原作者 [mrzym99](https://github.com/mrzym99) 开源了优秀的 [Wordpeek](https://github.com/mrzym99/Wordpeek) 项目。

## 许可证

[MIT](./LICENSE)
