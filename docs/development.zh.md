# 开发与发版

[返回首页](../README.md) · [English](development.md) · [本地安装](installation.zh.md#从本地目录安装)

## 开发与测试

插件直接运行 ES 模块。`index.js` 注册宿主服务，`lib/client.js` 注册浏览器入口。需要 Node.js 24 或更高版本。默认测试用宿主替身，不需要账号、密钥或在线模型。

```bash
npm test
npm run check:pack
```

`check:pack` 对照两个入口的模块依赖、独立搜索线程、语言文件和公开文档验证 npm 实际清单。`fixtures/v07/` 仅供旧格式和兼容性回归使用，不进入安装包。

CI 在 Windows、macOS 和 Ubuntu 执行测试与打包检查。文件系统测试会使用临时目录、符号链接和并发写入。要在已装好 DSH 同版本依赖的隔离副本中核对真实接口，可设置环境变量 `DSH_TEST_REAL_PEERS=1`，再运行 `node --test test/plugin.test.mjs`。

`lib/workspace.js` 统一解析工作区。Web 按宿主 `workspaceRegistry.list()` 中的 `sessionIds` 找到会话所属分组，使用分组的 `path`。无工作区列表的命令行使用宿主明确提供的本地目录。验证时让父目录、子目录和相邻目录共用一个仓库，覆盖执行目录与分组路径分离、同路径多会话、历史面板、首条写入前切换和不同工作区的旧库回退。预加载最多等待 1.5 秒，超时的迟到结果不得启动抽取或替换后续快照。

用独立的临时 `DSH_HOME` 和合成项目做升级、回退与崩溃恢复测试。核对第 256 和 257 条、3,000 条中文索引、跨会话的 10 个待确认位置及失效按钮。界面需覆盖窄窗、折叠、暂停、离线、版本检查、统计、设置和撤销。模拟模型的判定用于验证程序行为，真实模型的误记和漏记率应另测。

运行 `node --test test/upgrade.test.mjs` 可专测旧库升级、原件 ZIP 回读、跨进程抢锁、空间不足和强制中断恢复。测试只使用临时目录。覆盖静默完成、受限重试、旧版复合提案退出、原包损坏、回退前新版 ZIP 的写入失败与崩溃后双包复核。解压互操作检查在 macOS 调用 `ditto`，Windows 调用 PowerShell `Expand-Archive`，Linux 调用 Python 3 的 `zipfile`。运行插件本身只需要 Node 内置的文件和 ZIP 编码相关能力。

如要单独核验大库边界，在至少有 3 GiB 可用空间的临时卷上运行 `DSH_TEST_LARGE_UPGRADE=1 node --test --test-name-pattern="full legacy byte budget" test/upgrade.test.mjs`。此用例生成 16,382 项旧资料和总计 512 MiB 的原件，核验迁移、回退、重迁与三份独立 ZIP。默认测试不生成这批大文件。

### 单独评估语义识别

`node scripts/evaluate-memory.mjs tmp/semantic` 会在本地生成 30 组中文问答、3,000 条长索引和独立的预期结果。脚本不会联网。分别将 `cases.txt` 和 `long.txt` 作为两个独立的无工具请求，仅将含 `response` 字符串的 JSON 结果保存为 `cases.json` 和 `long.json`。用 `node scripts/evaluate-memory.mjs tmp/semantic --score` 核对输入并记录漏记、误记和冲突统计。批量合成样本不能代表某个项目的实际识别率。

## 文档和发布

中英文 README 位于仓库根目录。公开说明放在 `docs/`，首页使用 GitHub 文件链接，方便 npm 用户跳转。评审、设计草稿及测试证据放在 `loc_docs/`，不得打进 npm 包。

1. 更新 `package.json` 的 `version`，核对[中文更新日志](CHANGELOG.zh.md)和[英文更新日志](CHANGELOG.md)，在发布时填写日期。
2. 运行上述测试和打包检查，检查文档链接、客户端入口、配置和归档清单。
3. 发布获准后，仅提交需要发布的文件。创建与版本号一致的 `vX.Y.Z` 标签，核对目标分支后推送提交和标签。
4. 确认 npm 账号、注册表和待发版本，使用 `npm publish` 发布并检查安装。
5. 在 GitHub Releases 选择相同标签，发布变更说明与升级注意事项。
