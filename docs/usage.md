# Zotero Suppl user guide

[Home](../README.md) · **English** · [简体中文](usage.zh-CN.md)

## Install

1. Download the `.xpi` file under **Assets** in the [latest release][releases]. Suppl supports Zotero 10.0.7 through 11.x.
2. In Zotero, open **Tools → Plugins**, click the gear and choose **Install Plugin From File…**. Select the `.xpi` file.

If you use ZotAssets, disable it first. Suppl reads its existing classifications. You can keep using Attanger.

## Try it with one paper

1. Select a paper with a main PDF and a supplement. Click **Suppl** in the toolbar or right-click the paper and choose **Zotero Suppl → Manage attachments…**.
2. Click **Identify selected** and expand the paper to review the results. Choose a type next to any file to correct it. Changes save immediately. Suppl records the type in `suppl/` tags and may change the attachment title and filename.
3. Double-click the paper in Zotero. Scroll past the main PDF or use the outline to jump to another file. Hover over a heading or use the Up and Down arrow keys to highlight its path in the outline. Choose **Read separately** in the manager to open a single PDF, including a previous version.

With nothing selected, the toolbar button opens the current collection or library. Right-click it to browse all libraries. Hover over a filename or button, or focus it with Tab, to see the full name or an explanation of the action.

## Organize and export

- **Identify files.** The manager fills in missing types. It uses filenames, formats and PDF text. To identify the main paper from the first page, Suppl looks for at least two matches among the item title, full DOI and an abstract heading. You can classify scans by hand.
- **Recheck a PDF.** Running identification from a PDF’s context menu in the Zotero library reassesses its existing type. If the evidence is inconclusive, Suppl clears the type. If text extraction fails, it keeps the previous type.
- **Name files.** Short titles such as `main` and `supplement` distinguish attachments. Two supplements might be named `Paper_SUPPLEMENT-01.pdf` and `Paper_SUPPLEMENT-02.pdf`. Versions of the same supplement share a number. Choose **Unclassified** to remove Suppl’s tags and suffix from a file.
- **Find and export materials.** Search by title or author and filter by library or type. **Hide main-only items** keeps unclassified files visible. Set the paper’s **Citation Key**, then choose **Export all materials…** from its Suppl menu. Suppl copies the attachments and previous versions into a folder named after the key. Different files with the same name get numbered copies.

## Reading and settings

In **Settings → Zotero Suppl**, choose **Follow Zotero**, **English** or **简体中文**. While Suppl is enabled, the description in **Tools → Plugins** follows this setting. You can also adjust these defaults.

| Setting | Default | What it does |
| --- | --- | --- |
| Show collection tree guides | On | Hover over a subcollection or use the Up and Down arrow keys to highlight its path. Top-level collections are bold and deeper levels use italics from the third level down. |
| Read related PDFs continuously | On | Show the main paper followed by the current PDFs for that item. |
| Default outline depth | 3 | Expand three levels within each file’s outline. |
| Identify attachment types when opening a paper | On | Check unclassified attachments when you open the paper. |
| Identify and process attachments after import | Off | Classify new attachments as they arrive. |
| Hide main-only items | Off | Hide items whose only attachment is an identified main paper. |
| Auto-expand item limit | 5 | Expand small result sets automatically. Set to 0 to turn this off. |

Highlights and note links point to the original attachment and page. Create a separate highlight in each file when a passage spans PDFs. To edit pages, open the PDF separately. Reading Mode and read-aloud use each PDF’s text layer.

Under **File rules**, open **Types and filename suffixes** to preview a filename. **Exclude files** accepts one case-insensitive JavaScript regular expression per line. For example, `MinerU.*\.zip$` skips ZIP files with “MinerU” in the name during identification, counting, continuous reading and export. The files and their existing types stay in Zotero.

## Upgrades and local data

Install over your current version to keep your settings, classifications and version history. On startup, Suppl may refresh older tags and attachment titles. If current-version markers conflict, choose **Set as current** on the latest saved version. Zotero checks for plugin updates using the [update manifest][updates].

Suppl saves reading progress in `suppl/reader/` inside the Zotero data directory. Upgrading leaves older download caches in place. Zotero’s sync and group settings determine who can see attachment URLs, tags and annotations.

## Development and credits

Run `npm run verify` with Node.js 22+ and Python 3.10+ to test and build the XPI in `dist/`. See the [contributing guide][contributing] or [report an issue][issues].

Suppl uses [Zotero][zotero], [Zotero Reader][reader] and the bundled PDF.js. [ZotAssets][assets] and its [discussion of titles and filenames][titles] informed the naming rules. [Attanger][attanger] guided file handling, EchoRead informed text navigation and read-aloud support, and [Quiet Outline][outline] inspired outline search and tracking.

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
