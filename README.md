# Zotero Suppl

<img align="right" src="addon/content/icon.svg" width="76" alt="">

**English** · [简体中文](docs/README.zh-CN.md)

**Scroll from a paper straight into its supplementary PDFs. Each file keeps its own annotations.**

`Zotero 10.0.7–11.x` · [`v0.3.6`](https://github.com/pasiooooo/zotero-suppl/releases/tag/v0.3.6) · [AGPLv3+](LICENSE)

**[Download XPI](https://github.com/pasiooooo/zotero-suppl/releases/download/v0.3.6/zotero-suppl-0.3.6.xpi)** · [Quick start](#quick-start) · [Guide](docs/usage.md) · [Changelog](CHANGELOG.md)

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/demo/reading-en.png">
  <img src="docs/demo/reading-en.gif" alt="In the Zotero reader, the end of a paper scrolls into Appendix A of a separate PDF and the outline follows.">
</picture>

*Two example PDFs in one Zotero 11 reader. [See the page boundary](docs/demo/reading-en.png).*

## Installation

1. Download `zotero-suppl-0.3.6.xpi` from **Assets** on the [latest release](https://github.com/pasiooooo/zotero-suppl/releases/latest). Skip the source archives.
2. In Zotero, open **Tools → Plugins** and drag the `.xpi` file into the window. Confirm the installation.

**Before opening a paper**, disable ZotAssets if installed. Suppl can read its existing classifications. Attanger can stay enabled. Suppl identifies unclassified attachments on open by default. This can add `suppl/` tags and change attachment titles and filenames. You can switch it off in **Settings → Zotero Suppl**.

## Quick start

1. Select a paper with a main PDF and a supplementary PDF. Click **Suppl** in the toolbar and choose **Identify selected**.
2. Expand the paper. Check each file’s type and correct any mistakes, especially for scans. Changes save immediately.
3. Double-click the paper in Zotero. Scroll past the last page or pick a heading in the outline. Use **Read separately** to open one attachment, edit its pages or read a previous version.

## Keep each file traceable

Highlights and note links point back to the original file and page. If a passage spans two PDFs, highlight each part separately. Your Zotero sync and group settings determine who can see tags, attachment URLs and annotations.

To share a paper with its reviews, code and data, set the paper’s **Citation Key** and choose **Export all materials** from the Zotero Suppl context menu. The folder includes previous versions. Check the contents before sharing.

[File rules and export](docs/usage.md#organize-and-export) · [Reading settings](docs/usage.md#reading-and-settings) · [Development and credits](docs/usage.md#development-and-credits) · [Contributing](CONTRIBUTING.md)

[Report a problem](https://github.com/pasiooooo/zotero-suppl/issues) · Mention whether the attachments are stored or linked, how they were classified and which other file managers are enabled. Use sample filenames.

## More Zotero plugins by pasiooooo

[EchoRead](https://github.com/pasiooooo/zotero-echoRead) · [Quick Switcher](https://github.com/pasiooooo/zotero-quickSwitcher)
