# 发布 Wordpeek

发布由 [release.yml](../.github/workflows/release.yml) 处理。[ci.yml](../.github/workflows/ci.yml) 独立执行检查。[pages.yml](../.github/workflows/pages.yml) 在官网文件或该工作流推送到 main 时部署站点。文档提交无需创建应用版本标签。

## 发布前

1. 在仓库根目录核对远程地址、分支、已发布版本和本地标签。确认待发布提交都在预期范围内，单独检查仅存在于本地的标签。
2. 同步 `package.json`、`package-lock.json` 的根包版本、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock` 中的 `wordpeek` 条目、`src-tauri/tauri.conf.json`。同版本号的第三方依赖保持不变。
3. 将 [CHANGELOG](../CHANGELOG.md) 中的待发布内容移入版本与日期标题，保留 Unreleased。按[测试指南](TESTING.md)验证最终版本。核对 Windows 更新签名所需的仓库密钥 `TAURI_SIGNING_PRIVATE_KEY` 已配置，避免在日志中输出密钥。
4. 将版本文件和发布说明单独提交。工作流用上一标签至当前提交的提交标题生成说明，检查标题是否清楚。

```sh
git remote -v
git fetch origin --tags
git status -sb
git log --oneline origin/main..HEAD
git diff --check origin/main..HEAD
git ls-remote origin refs/heads/main 'refs/tags/v*'
gh release list --limit 5
```

## 发布目标标签

下列 PowerShell 示例仅用于已确认发布的版本。把占位值改成实际版本，确保当前分支为 main、工作区干净、目标标签在本地和远程均不存在。若创建标签失败，先查明原因，不能继续推送旧标签。

```powershell
$tag = 'vX.Y.Z'
if ($tag -notmatch '^v[0-9]+\.[0-9]+\.[0-9]+$') { throw '请填写正式版本号' }
if ((git branch --show-current) -ne 'main' -or (git status --porcelain)) { throw '请核对分支和工作区' }
git tag -a $tag -m "Wordpeek $tag"
if ($LASTEXITCODE) { throw '创建标签失败' }
git push --atomic --no-follow-tags origin refs/heads/main "refs/tags/$tag"
if ($LASTEXITCODE) { throw '推送失败，请核对远端引用' }
git ls-remote origin refs/heads/main "refs/tags/$tag^{}"
gh run list --commit (git rev-parse HEAD)
```

远程 main 与解引用后的标签应指向同一提交。若推送中断，先查询远端是否已收到标签及工作流是否启动。已公开标签不要移动或重复发布。

## 核对产物

Windows 任务先创建正式 Release 并上传安装包，再上传便携版。macOS 任务随后构建 Apple Silicon DMG 并追加到同一版本。Release 页面可见时仍可能缺少附件。

| 检查项 | 应核对的内容 |
| --- | --- |
| 发布状态 | `gh release view $tag --json tagName,isDraft,isPrerelease,assets,url`，核对版本及正式发布状态 |
| Windows x64 | `Wordpeek_*_x64-setup.exe` 和 `Wordpeek_*_x64-portable.exe` 均成功上传且非空 |
| 自动更新 | `latest.json` 版本与目标一致，`windows-x86_64` 指向本次安装包，签名与安装包对应的 `.sig` 一致。字符串一致性检查不能替代客户端验签和实际升级 |
| macOS | 工作流的 `lipo` 架构检查和 `codesign --verify --deep --strict` 均通过，`Wordpeek_*_aarch64.dmg` 已上传。macOS 通过下载 DMG 更新 |
| CI | 检查 Windows、macOS 各自的结论，记录未执行和失败项 |

## 失败恢复

用 `gh run view <运行编号>` 区分排队超时、编译错误、签名问题和上传失败。没有获得托管构建机时，可用 `gh run rerun <运行编号> --failed` 重试失败任务。已发布 Windows 文件而缺少 DMG 时，也可以单独补建。

```powershell
gh workflow run release.yml --ref main -f "tag=$tag" -f macos_runner=macos-15-intel
```

手动任务从指定标签检出源码，跳过 Windows。可选构建机以工作流的 `macos_runner` 列表为准，目标始终是 `aarch64-apple-darwin`。上传使用 `--clobber`，执行前确认目标版本、已有同名附件和在途任务，避免重复覆盖。补建结束后再次核对附件。
