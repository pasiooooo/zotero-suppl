# 参与 Zotero Suppl 开发

## 本地检查

在仓库根目录使用 Node.js 22 或更高版本、npm 和 Python 3.10 或更高版本。确保 `python` 指向该解释器。常规构建和测试只使用标准库，不需要安装 Zotero 或 npm 依赖。

```sh
npm run check
npm test
npm run build
npm run verify
```

`verify` 会依次检查 JavaScript 语法、版本和插件清单，运行 Node 测试与打包回归，构建 XPI 并核对 `update.json`。缺少本地 Zotero 阅读器与结构化文本样本时，三项原生 SDT 测试会明确跳过。报告测试结果时请注明跳过项。

没有归档输入的版本，修改 `addon/`、`README.md`、`CHANGELOG.md` 或 `LICENSE` 会改变包的哈希。开发期间可单独运行 `npm test` 和 `npm run build`。准备提交这些改动时，按文末步骤刷新清单并检查差异。已发布的版本应保留原文件，发布新包时递增版本。

## 复现问题

请提供 Zotero 与 Suppl 版本、操作系统、复现步骤、预期和实际结果。涉及文件名时请说明是存储附件还是链接附件，是否启用了其他附件管理插件。请用合成条目复现，移除来源地址中的令牌、个人路径、资料库键和论文内容。不要上传真实资料库、原始日志、受限文献或 Zotero 程序文件。

- `python scripts/make-fixtures.py` 会重建 `test/fixtures/` 中的 8 份合成 PDF、CSV 和清单。另有 3 份独立的 `Outline_*.pdf` 目录样本。调整样本后请检查 Git 差异。
- `node --test test/local-materials.test.cjs` 检查插件脚本是否再次引入材料联网、下载来源记录或定时检查。实际 PDF 解析、历史版本切换及事务回滚需要在 Zotero 中验收。
- `node test/bench.cjs` 用模拟对象测量局部操作。设置 `SUPPL_BENCH_LARGE=1` 可加入大样本。结果不代表包含磁盘、数据库和 PDF 解析的端到端耗时。

## 可选的 Zotero 验收

请使用临时的全新检出目录和 Zotero 10.0.7 至 11.x。测试插件会创建条目、导入和改名文件、写入批注并退出该实例。不要把测试插件安装到日常使用的配置中，也不要让任何测试目录指向真实资料库。

1. 运行 `npm run build` 和 `python scripts/prepare-host.py`。脚本拒绝重用 `.work/host/`，会在其中准备独立的 `profile/`、`data/`、正式 XPI 和带探针的测试插件。核对 `profile/user.js` 的资料库路径和关闭自动同步的设置。
2. 使用 `zotero -no-remote -new-instance -profile "<profile 的绝对路径>"` 启动单独实例，按平台替换可执行文件名。确认实际进程、`.work/host/report.json` 的 `profile` 和 `dataDirectory` 都指向本次环境，状态为 `initial-native-passed`，且安装的 XPI 与 `dist/SHA256SUMS` 一致。任何一项不符就停止测试。
3. 依次运行 `summary-sdt`、`windows`（仅 Zotero 11）、`collection-tree`、`interface`、`annotations`、`missing-source`、`classification`、`outline-race`、`outline`、`split-reading-mode`、`metadata` 和 `shutdown`。`summary-sdt` 在 Zotero 11 中检查原生取文及四页搜索定位。`collection-tree` 复现分类树回滚后的节点乱序，检查指针静止时的路径、明暗主题下转角像素的连续性、箭头留白、点击展开与收起、筛选和关闭后的清理。`windows` 检查多资料库标签页、单独阅读、跨窗口移动和混合关闭。`interface` 在独立窗口检查普通附件布局、悬停提示、双语切换、设置保存与校验，并把截图写入隔离测试目录。`metadata` 使用本地合成 PDF 构造历史版本，验证保存失败后的事务回滚、重试、原文件哈希和已有 URL。
4. 每次把 `test/host/<名称>-probe.js` 原样复制到 `.work/host/` 下的临时文件，再重命名替换 `probe.js`。测试插件只执行包内与该文件 SHA-256 匹配的探针。等 `probe-result.json` 生成，核对 `ok`、各步骤及错误字段，按探针名移走结果后再继续。首项返回的进程 ID 应与本次实例一致。
5. 最后一项会请求退出。等本次进程结束，核对 `shutdown-menu-result.json`、连续阅读会话数、阅读位置和样本哈希。验收产物仅留在本机，切勿提交 `.work/`。

### 插件管理器简介

在独立配置的 `profile/user.js` 中加入 `user_pref("intl.locale.requested", "zh-CN");`，然后启动 Zotero。在第 2 步通过后，按第 4 步的方法运行 `description`，最后运行 `shutdown`。探针通过「工具 → 插件」核对手动选择、即时切换、恢复「跟随 Zotero」及重新打开后的简介，再恢复原设置。用 `en-US` 重复测试，确认手动选择中文时优先使用中文。

### PDF 大纲引导线

`outline` 会在 `Outline_main.pdf` 上记录原生箭头的点击结果、当前标题和阅读位置，并把 `pdf-outline*.png` 保存在隔离测试目录中。检查浅色、深色、反向布局和换行标题时，测试从原生箭头定位起点，沿上下左右相邻的设备像素追踪到末级标题，同时检查箭头留白和末项收线。系统强制配色时跳过依赖颜色的像素检查。

复测不同缩放时，可在启动前向新建的隔离 `profile/user.js` 添加 `user_pref("layout.css.devPixelsPerPx", "1.25");`。在 `outline-result.json` 中核对实际的 `scale`、`checked` 和 `clicks`。每个比例都使用独立配置，避免改动日常阅读器或系统的缩放设置。

### 可选的原生 SDT 测试

`summary-sdt` 会在 `.work/host/native/` 生成 `sources.json` 与 `main.pack`。从同一版本 Zotero 的 `app/omni.ja` 中取出 `resource/reader/reader.js` 和 `resource/document-worker/structured-document-text.js`，分别保存为同目录下的 `reader.js` 和 `parser.js`。也可以将 `SUPPL_NATIVE_SDT` 设为存放这四个文件的目录绝对路径。仅使用可信的本地 Zotero 文件，测试会执行其中的代码。重新运行 `npm run verify`，确认没有跳过原生测试。内部模块随 Zotero 版本变化，遇到模块边界不匹配时请记录所用版本。

## 可选的模型检查

在独立的 Python 虚拟环境中运行以下命令。

```sh
python -m pip install z3-solver
python test/invariants.py
```

`test/invariants.py` 对每条性质先检查前提可满足，再求解结论的否定。23 条 I 类性质在各自前提下应得到无解，15 条 C 类用例应给出预期反例。编号保留历史值，部分不连续。模型使用数学整数与布尔状态，显式约束安全编号、页码范围、事务步骤和缓存条件。它们由人工编写，不覆盖所有 JavaScript 分支、异步交错、文件系统和宿主事务行为。

## 已发布版本的文档

[发布说明规范](docs/release-notes.md)适用于根目录的 `CHANGELOG.md`。构建始终从这里提取 `dist/release-notes.md`。如果同一版本的 XPI 已发布，事后更正文案时要保持安装包字节和 `update.json` 不变。

`packaging/v0.3.6/` 的两个 `.md.in` 文件是 0.3.6 已发布 XPI 中的文档原件，仅供复现该版本。请勿编辑。只有当前版本存在同名归档目录时，打包才会使用这两份输入，并拒绝缺失文件或链接。新版本默认使用根目录文档。`test/build.py` 的 B4 覆盖已归档文档与发布正文分开读取的情形。

## 准备发行包

1. 同步 `addon/manifest.json`、`package.json` 和 `package-lock.json` 的版本，在 `CHANGELOG.md` 添加对应的 `## [版本号]` 段落。保留现有插件 ID 和更新地址。
2. 在 `scripts/build.py` 审核打包清单。XPI 包含 26 个插件文件（含两份插件简介翻译）和 `LICENSE`、`README.md`、`CHANGELOG.md`。新增资源须显式登记。打包使用固定顺序、时间、文件模式和无压缩 ZIP。`test/build.py` 的 B1 检查 ZIP 平台默认值差异，B2 检查额外文件会被拒绝，B3 检查包内插件简介的消息键和中英文译文。
3. 按顺序执行下列命令。核对 `update.json` 中的版本、下载地址、兼容范围和 `sha256`，检查 `dist/release-notes.md` 和 `dist/SHA256SUMS`。只提交源码和更新清单，勿提交 `dist/`。

```sh
npm run build
node scripts/check.cjs --write-update
npm run verify
git diff --check
```

4. 维护者在审核通过后对验证过的提交创建 `v` 加版本号的标签。推送标签会触发发布工作流，构建任务负责验证，发布任务复核哈希后上传 XPI 和 `SHA256SUMS`。发布后从 Releases 重新下载并核对哈希，验证 `main` 上的更新清单与下载地址均可访问。
