# Zotero Suppl 使用指南

[项目首页](README.zh-CN.md) · [English](usage.md) · **简体中文**

## 安装

1. 在[最新版本][releases]的 **Assets** 中下载 `.xpi` 文件。支持 Zotero 10.0.7 至 11.x。
2. 打开 Zotero 的「工具 → 插件」，点击齿轮，选择「从文件安装插件…」，打开下载的 `.xpi` 文件。

如果你在使用 ZotAssets，请先停用它。Suppl 可以读取已有的 ZotAssets 分类。Attanger 可以继续使用。

## 从一篇论文开始

1. 选中一篇有正文和补充 PDF 的论文，点击工具栏的 **Suppl**，或右键选择「Zotero Suppl → 管理附件…」。
2. 点击「识别所选」，展开论文查看结果。要调整分类，直接在附件旁选择材料类型，改动会立即保存。Suppl 会把类型写入 `suppl/` 标签，也可能更改附件标题和文件名。
3. 在 Zotero 中双击论文。读完正文后继续向下滚动，或从目录跳到其他文件。鼠标悬停或使用上下键切换 PDF 大纲标题时，引导线会高亮显示上级路径。要单独打开某份 PDF 或查看历史版本，点击管理面板中的「单独阅读」。

没有选中条目时，点击工具栏图标会打开当前分类或资料库。右键点击图标可查看全部资料库。将鼠标停在文件名或按钮上，或用 Tab 移动焦点，即可查看完整文件名或操作说明。

## 整理与导出

- **识别附件**。管理面板只识别未分类附件，依据包括文件名、格式和 PDF 文字。根据首页文字判断正文时，条目标题、完整 DOI、摘要标题中至少要匹配两项。扫描件可手动分类。
- **重新判断类型**。在 Zotero 主文库中右键点击 PDF 并执行识别，会重新判断已有分类。依据不足时清除分类，文字提取失败时保留原分类。
- **整理文件名**。附件列表用 `main`、`supplement` 等短标题区分材料。两份补充材料可分别命名为 `Paper_SUPPLEMENT-01.pdf` 和 `Paper_SUPPLEMENT-02.pdf`。同一份材料的不同版本沿用相同编号。选择「未分类」可移除该附件的管理标签和文件名后缀。
- **查找与导出**。可按标题或作者搜索，再按资料库或材料类型筛选。勾选「仅看补充」后，未分类附件仍会显示。先为论文填写引用键（Citation Key），再从右键菜单的 Zotero Suppl 中选择「导出全部材料…」。附件和历史版本会复制到以引用键命名的文件夹，内容不同的同名文件会加上数字后缀。

## 阅读与设置

在「设置 → Zotero Suppl」中可选择「跟随 Zotero」「English」或「简体中文」。插件启用期间，「工具 → 插件」中的简介与此设置同步。你还可以调整以下默认选项。

| 选项 | 默认值 | 作用 |
| --- | --- | --- |
| 连续阅读关联 PDF | 开启 | 在正文后接着显示同一条目下其他 PDF 的当前版本。 |
| 显示分类树引导线 | 开启 | 左侧一级分类加粗，二级常规，三级起使用斜体。鼠标悬停或使用上下键选择子分类时，高亮上级路径。 |
| 目录默认展开层级 | 3 | 每份文件的目录展开到第 3 级。 |
| 打开论文时识别附件类型 | 开启 | 打开论文时识别未分类附件。 |
| 导入后自动识别并处理 | 关闭 | 导入新附件时自动分类。 |
| 仅看补充 | 关闭 | 隐藏只有已识别正文的条目。 |
| 自动展开条目数 | 5 | 结果较少时自动展开条目，设为 0 可关闭。 |

高亮和笔记引用都指向原附件及对应页码。一段文字横跨两份 PDF 时，分别在两份文件中创建高亮。需要编辑页面时，单独打开对应 PDF。阅读模式和朗读使用各份 PDF 的文字层。

在「文件规则」下展开「类型与文件名后缀」，可以预览改名结果。「排除文件」每行填写一条忽略大小写的 JavaScript 正则表达式。例如，`MinerU.*\.zip$` 会在识别、统计、连续阅读和导出时跳过文件名含 MinerU 的 ZIP 文件。原文件和已有分类仍保留在 Zotero 中。

## 升级与本地数据

直接安装新版即可保留设置、分类和版本记录。启动时，Suppl 可能更新旧标签和附件标题。如果当前版本标记冲突，可在最新保存的版本旁点击「设为当前」。Zotero 通过[更新清单][updates]检查插件更新。

阅读进度保存在 Zotero 数据目录的 `suppl/reader/` 下，升级时会保留旧版下载缓存。附件网址、标签和批注的共享范围取决于 Zotero 的同步和群组设置。

## 开发与致谢

使用 Node.js 22+ 和 Python 3.10+ 运行 `npm run verify`，即可执行测试并在 `dist/` 中生成安装包。欢迎查阅[贡献指南][contributing]或[反馈问题][issues]。

Suppl 使用 [Zotero][zotero]、[Zotero Reader][reader] 和内置的 PDF.js。命名规则参考了 [ZotAssets][assets] 及其[关于附件标题和文件名的讨论][titles]。附件移动与改名参考了 [Attanger][attanger]，文字定位与朗读参考了 EchoRead，目录搜索和跟随参考了 [Quiet Outline][outline]。

[releases]: https://github.com/pasiooooo/zotero-suppl/releases/latest
[updates]: https://raw.githubusercontent.com/pasiooooo/zotero-suppl/main/update.json
[contributing]: https://github.com/pasiooooo/zotero-suppl/blob/main/CONTRIBUTING.md
[issues]: https://github.com/pasiooooo/zotero-suppl/issues
[zotero]: https://github.com/zotero/zotero
[reader]: https://github.com/zotero/reader
[assets]: https://github.com/Lyz-623/ZotAssets
[titles]: https://github.com/Lyz-623/ZotAssets/issues/1
[attanger]: https://github.com/MuiseDestiny/zotero-attanger
[outline]: https://github.com/guopenghui/obsidian-quiet-outline
