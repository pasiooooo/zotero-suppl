# Changelog

[Release note guide / 发布说明规范](docs/release-notes.md)

[0.3.6]: https://github.com/pasiooooo/zotero-suppl/releases/tag/v0.3.6
[0.3.5]: https://github.com/pasiooooo/zotero-suppl/releases/tag/v0.3.5
[0.3.4]: https://github.com/pasiooooo/zotero-suppl/releases/tag/v0.3.4
[0.3.3]: https://github.com/pasiooooo/zotero-suppl/releases/tag/v0.3.3
[0.3.2]: https://github.com/pasiooooo/zotero-suppl/releases/tag/v0.3.2
[0.3.1]: https://github.com/pasiooooo/zotero-suppl/releases/tag/v0.3.1

## [Unreleased]

## [0.3.6] - 2026-12-26

### English

#### Changed

- Selected PDF outline headings and their parent headings keep their usual font weight. The border and background still mark the selection, so long titles keep the same line breaks as you navigate.

#### Improved

- Use the Up and Down arrow keys in the PDF outline or collection tree to highlight the path to the current row. The guides follow repeated key presses and scrolling, even with the pointer resting on another branch. Move the pointer to resume hover highlighting.

#### Fixed

- Fixed a case where clearing an outline search just after a jump could highlight the previous destination instead of the current reading position.

### 简体中文

#### 变更

- PDF 大纲的选中项及其上级标题不再加粗，保留选中框和底色。切换时长标题的换行和行高保持稳定。

#### 改进

- 在 PDF 大纲和分类树中使用上下键时，引导线会高亮当前项的上级路径。长按或滚动时，高亮跟随当前项，停在其他分支上的鼠标不会干扰。移动鼠标即可恢复悬停高亮。

#### 修复

- 修复大纲跳转后立即搜索、清空搜索时可能重新高亮旧目标的问题。清空搜索后，大纲会跟随当前阅读位置。

## [0.3.5] - 2026-12-26

### English

#### Improved

- Cleaned up stray spaces and awkward line breaks in Chinese headings detected by Zotero. Suppl checks the text layout before hiding inline variables mistaken for headings or restoring a formula in empty parentheses. The PDF and its bookmarks stay unchanged.
- Selecting a PDF outline entry by mouse or keyboard now keeps it highlighted through the jump. Tracking uses the top of the visible page and accounts for rounded positions and two-column layouts.

#### Fixed

- Fixed an error that could prevent Zotero 11 from quitting while the outline was open in continuous reading.

### 简体中文

#### 改进

- 清理 Zotero 自动识别的中文标题中多余的空格，改善长标题换行。根据正文位置核实后，隐藏被误识别为小节的行内变量，并补回标题空括号里遗漏的公式。原始 PDF 和书签保持不变。
- 用鼠标或键盘选择 PDF 大纲条目后，跳转过程中保持目标高亮。滚动跟随按视口顶部定位，修复坐标取整、跨页和双栏排版导致的错选。

#### 修复

- 修复 Zotero 11 在连续阅读中打开大纲时可能无法正常退出的问题。

## [0.3.4] - 2026-12-26

### English

#### Fixed

- The description in **Tools → Plugins** now follows the interface language you choose in **Settings → Zotero Suppl**. Switch between English, Simplified Chinese and **Follow Zotero** to update the description immediately, even while the plugin manager is open.

### 简体中文

#### 修复

- 「工具 → 插件」中的简介现已跟随「设置 → Zotero Suppl」里的界面语言。选择简体中文、英文或「跟随 Zotero」后，已打开的插件管理器也会立即更新简介。

## [0.3.3] - 2026-12-26

### English

#### Added

- Added collection tree guides and a highlighted path on hover. Lines connect beside the expand arrows and stay aligned as each library tab scrolls. Turn the guides off in Zotero Suppl settings.

#### Improved

- PDF outline guides now bend beside the expand arrows and stop at the last child. Hover over a heading to trace its path, even when the title wraps.
- Continuous reading keeps the window where the PDF was opened while Suppl checks the files.

#### Fixed

- Fixed missing text and links on supplemental pages in Zotero 11. Native search now maps matches across the full sequence of PDFs.

### 简体中文

#### 新增

- 增加分类树引导线和悬停路径高亮。引导线在展开箭头旁连续转折，随各资料库标签页独立滚动。可在 Zotero Suppl 设置中关闭。

#### 改进

- PDF 大纲引导线在展开箭头旁连续转折，到最后一个子标题处结束。悬停时高亮上级路径，标题换行后仍与箭头对齐。
- 修复连续阅读检查文件期间切换窗口导致 PDF 打开到其他窗口的问题。

#### 修复

- 修复 Zotero 11 连续阅读时补充 PDF 缺少文字和链接的问题。原生搜索可跨文件定位到正确页面。

## [0.3.2] - 2026-12-23

### English

Suppl now supports Zotero 11 as well as Zotero 10.0.7 and later 10.x releases.

#### Added

- Each library tab has its own toolbar button. Manage and export actions use the selection in the window and tab where you invoked them.

#### Improved

- **Read separately** opens just the chosen PDF in a new window, even when the paper is already open in continuous reading. Moving a continuous reader to another window keeps its session active.
- Updated the reader menu, preference switches and plugin script loading for Zotero 11.

### 简体中文

新增 Zotero 11 支持，继续兼容 Zotero 10.0.7 及之后的 10.x 版本。

#### 新增

- 每个资料库标签页都有独立的工具栏按钮。管理和导出使用发起操作的窗口与标签页中选中的条目。

#### 改进

- 正文已在连续阅读时，点击「单独阅读」仍可在新窗口只打开所选 PDF。将连续阅读标签页移到另一窗口后，可以继续阅读。
- 适配 Zotero 11 的阅读器菜单、设置页开关和插件脚本加载方式。

## [0.3.1] - 2026-12-17

### English

First public release for Zotero 10.0.7 through 10.x. Download the `.xpi` under **Assets** in [Release v0.3.1](https://github.com/pasiooooo/zotero-suppl/releases/tag/v0.3.1).

#### Added

- Scroll from a paper into its supplementary PDFs. Jump between files in the outline and keep annotations on the PDF they belong to.
- Identify attachments in batches, adjust types next to each filename and export the paper’s files into a folder named after its citation key.
- See the type suffix even on long filenames. Hover over a button or focus it with Tab for help. Choose **Read separately** to open just one PDF.
- Preview filename rules and see input errors next to the setting you’re editing. The interface supports English and Simplified Chinese.

#### Upgrade Notes

**Upgrading** keeps your settings, classifications, attachment URLs and version history. Suppl now works with local copies in place of online material updates. You can still read and export previous versions.

### 简体中文

首个公开版本，支持 Zotero 10.0.7 至 10.x。可在 [v0.3.1 发布页](https://github.com/pasiooooo/zotero-suppl/releases/tag/v0.3.1) 的 **Assets** 中下载 `.xpi` 安装包。

#### 新增

- 读完正文后向下滚动即可接着读补充 PDF。可从目录跳到其他文件，批注保存在各自的 PDF 附件上。
- 批量识别附件，在文件名旁直接调整材料类型，按论文的引用键将附件导出到同一文件夹。
- 长文件名保留类型后缀。鼠标悬停或用 Tab 聚焦按钮即可查看操作说明，点击「单独阅读」可只打开一份 PDF。
- 设置页可预览文件名，输入错误会显示在对应选项旁。界面支持英语和简体中文。

#### 升级说明

**升级**会保留设置、分类、附件网址和版本记录。材料改为在本地管理，取消了联网更新。已有历史版本仍可单独阅读和导出。
