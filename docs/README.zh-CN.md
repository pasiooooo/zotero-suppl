# Zotero Suppl

<img align="right" src="../addon/content/icon.svg" width="76" alt="">

[English](../README.md) · **简体中文**

**读完论文正文，向下滚动就能接着读补充 PDF。批注仍留在各自的文件里。**

`Zotero 10.0.7–11.x` · [`v0.3.6`](https://github.com/pasiooooo/zotero-suppl/releases/tag/v0.3.6) · [AGPLv3+](../LICENSE)

**[下载 XPI](https://github.com/pasiooooo/zotero-suppl/releases/download/v0.3.6/zotero-suppl-0.3.6.xpi)** · [快速上手](#快速上手) · [使用指南](usage.zh-CN.md) · [更新日志](../CHANGELOG.md)

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="demo/reading-zh.png">
  <img src="demo/reading-zh.gif" alt="在 Zotero 阅读器里从正文末尾滚到另一份 PDF 的附录 A，左侧大纲跟随切换。">
</picture>

*同一个 Zotero 11 阅读器里的两份示例 PDF。[查看文件交界处的静态图](demo/reading-zh.png)。*

## 安装

1. 从[最新发布页](https://github.com/pasiooooo/zotero-suppl/releases/latest)的 **Assets** 下载 `zotero-suppl-0.3.6.xpi`，请勿选择源码压缩包。
2. 在 Zotero 中打开「工具 → 插件」，把 `.xpi` 拖入窗口并确认安装。

**打开论文前**，请先停用 ZotAssets。Suppl 能读取它已有的分类，Attanger 可继续使用。默认情况下，打开论文会识别未分类附件，可能写入 `suppl/` 标签并修改附件标题和文件名。可在「设置 → Zotero Suppl」关闭此功能。

## 快速上手

1. 选中同时有正文和补充 PDF 的论文，点击工具栏的 **Suppl**，选择「识别所选」。
2. 展开论文，核对每份附件的类型，尤其是扫描件。手动调整后立即保存。
3. 在 Zotero 双击论文，滚过正文末页，或直接在大纲中选择章节。只读某份附件、编辑页面或查看旧版时，选择「单独阅读」。

## 批注和文件如何对应

高亮和笔记链接仍指向原附件和页码。跨文件的段落需要分开标注。谁能看到附件网址、标签和批注，取决于 Zotero 同步和群组设置。

如需一起导出论文、评审意见、代码和数据，先填写论文的引用键（Citation Key），再在 Zotero Suppl 右键菜单选择「导出全部材料」。导出的文件夹也包含历史版本，对外分享前请核对内容。

[文件整理与导出](usage.zh-CN.md#整理与导出) · [阅读设置](usage.zh-CN.md#阅读与设置) · [开发与致谢](usage.zh-CN.md#开发与致谢) · [参与开发](../CONTRIBUTING.md)

[反馈问题](https://github.com/pasiooooo/zotero-suppl/issues) · 请注明附件是存储文件还是链接文件、识别出的类型以及同时启用的附件管理插件。请用示例文件名说明。

## pasiooooo 的其他 Zotero 插件

[EchoRead](https://github.com/pasiooooo/zotero-echoRead) · [Quick Switcher](https://github.com/pasiooooo/zotero-quickSwitcher)
