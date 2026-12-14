# 维护这个 GitHub 项目

Git 记录本地修改历史，GitHub 保存推送上去的版本。保存文件不会自动上传。

## 日常同步

在项目目录打开 PowerShell。修改前，如果本地没有未提交的修改，可以先获取 GitHub 上的新版本：

```powershell
git pull --ff-only
```

完成修改后：

```powershell
git status
git diff
npm.cmd run check
git add README.md
git commit -m "docs: improve usage instructions"
git push
```

`git add README.md` 是示例，请换成这次实际改动的文件。提交说明也应描述实际改动。如果只修改文档，无需重新运行代码检查。

源码、文档、示例和测试进入 Git。`.gitignore` 会排除依赖、构建产物和测试缓存。

## 发布新版本

1. 更新 `manifest.json` 和 `package.json` 中的版本号，并同步 `package-lock.json` 和 `versions.json`。
2. 同步更新中英文 README 和 GUIDE，在 `.github/releases/` 下按版本号添加双语发布说明，例如 `2.0.7.md`。
3. 运行 `npm.cmd run check` 和 `npm.cmd run test:ui`。如需在 Obsidian 中试用，按下方的安装说明复制三个文件。
4. 提交并推送源码、文档和测试。
5. 在项目根目录运行以下命令。标签取自 `manifest.json` 的版本号，不加 `v` 前缀。已经发布的版本保留原标签，后续修改使用新版本号。

```powershell
$version = (Get-Content -LiteralPath manifest.json -Raw | ConvertFrom-Json).version
git tag $version
if ($LASTEXITCODE -eq 0) { git push origin "refs/tags/$version" }
```

推送标签会触发 GitHub Actions 的 Release 流程。检查和构建通过后，工作流生成构建证明，只上传 `main.js`、`manifest.json` 和 `styles.css`。在 [Actions](https://github.com/Changeuu/ReferenceBuoys/actions) 查看进度。Obsidian 社区目录会单独审核插件。

## 构建与安装

首次获取源码后运行 `npm.cmd ci` 安装开发依赖，再运行 `npm.cmd run build`。构建完成后，从项目根目录复制上述三个插件文件。也可以直接从 [GitHub 发布页](https://github.com/Changeuu/ReferenceBuoys/releases/latest) 的 **Assets** 下载这三个文件。安装方法见 [中文说明](README.zh-CN.md#安装)，示例笔记见 [examples](examples)。
