# 开发与发版

[返回首页](../README.md) · [English](development.md) · [本地安装](installation.zh.md#从本地目录安装)

## 开发与测试

插件直接运行 ES 模块。`index.js` 注册宿主服务，`lib/client.js` 注册浏览器入口。需要 Node.js 24 或更高版本。默认测试用宿主替身，不需要账号、密钥或在线模型。

```bash
npm test
npm run check:pack
```

`check:pack` 对照两个入口的模块依赖、独立搜索线程、语言文件和公开文档验证 npm 实际清单。`fixtures/v07/` 和 `fixtures/v08/` 仅供旧格式和兼容性回归使用，不进入安装包。

CI 在 Windows 和 Ubuntu 执行测试与打包检查。文件系统测试会使用临时目录、符号链接和并发写入。要在已装好 DSH 同版本依赖的隔离副本中核对真实接口，可设置环境变量 `DSH_TEST_REAL_PEERS=1`，再运行 `node --test test/plugin.test.mjs`。如果副本还包含完整的 DSH Desktop 依赖和 `ws`，同一环境下运行 `node --test test/client.test.mjs` 会在本机回环地址启动临时网关，验证断线重连、热重载及请求排空。

`lib/workspace.js` 依据 `workspaceRegistry.list()` 的 `sessionIds` 和可用时的 `resolveBySession` 核对会话唯一归属。桌面端（`desktop`）和 Web 端（`web`）共用 Web 客户端，宿主配置名不同。两者都用工作区的 `id` 生成逻辑键。注册服务就绪前跳过会话读写和未绑定旧库的升级。0.3 从 `path` 读取主目录，0.4 通过 `defaultEnvironmentId` 查询 `environments`。没有注册服务的命令行使用经过核实的本地目录。预加载最多等 1.5 秒。迟到的读取不能发起提取或覆盖下一轮快照。

`lib/identity.js` 校验项目描述文件和可移植目录名。`lib/workspace-store.js` 按完整 ID 查库。旧路径与主目录双向唯一时，按 `projects`、项目目录的顺序加锁，复核后原子登记。状态读取和项目锁内复验不分配目录。用 `node --test test/workspace.test.mjs test/workspace-store.test.mjs test/plugin.test.mjs` 覆盖同名同目录隔离、改主目录、旧库认领、会话中途换组、旧 ZIP 回退和并发建库。

用独立的临时 `DSH_HOME` 和合成项目验证 65,536 和 65,537 字节的文件边界、第 256 和 257 条预加载、大库分批比较、逐条撤销、默认同意、会话隔离、旧提案和崩溃恢复。在窄窗和宽窗检查分页、配置同步、只读配置和非阻塞提示。模拟模型只验证程序行为，真实模型的误记和漏记率应另测。

运行 `node --test test/upgrade.test.mjs` 可专测旧库升级、原件 ZIP 回读、跨进程抢锁、空间不足和强制中断恢复。测试只使用临时目录。覆盖静默完成、受限重试、旧版复合提案退出、原包损坏、回退前新版 ZIP 的写入失败与崩溃后双包复核。解压互操作检查在 macOS 调用 `ditto`，Windows 调用 PowerShell `Expand-Archive`，Linux 调用 Python 3 的 `zipfile`。运行插件本身只需要 Node 内置的文件和 ZIP 编码相关能力。

如要单独核验大库边界，在至少有 3 GiB 可用空间的临时卷上运行 `DSH_TEST_LARGE_UPGRADE=1 node --test --test-name-pattern="full legacy byte budget" test/upgrade.test.mjs`。此用例生成 16,382 项旧资料和总计 512 MiB 的原件，核验迁移、回退、重迁与三份独立 ZIP。默认测试不生成这批大文件。

### 记忆通知与 DSH 更新

`lib/notifications.js` 在桌面端和 Web 端的插件父作用域注册 `projectMemoryNotifications/follow`。每个可见窗口的组件共用一个 DSH Remote Stream，复用宿主的 `/api/remote.mux`。只有所有者可订阅。每帧只包含随机实例标识和普通记忆、AutoDream 两个版本号。新增写入路径时，在状态可见后通知对应的读者。只读请求不应触发新的通知。

客户端通过原有的 `recent?manage=1&updates=1` 和 `dream-status` 短请求获取状态。重连、窗口恢复可见和聚焦时重新核对。DSH 处理物理断线，插件只在插件热加载等导致订阅结束时有限次重试。订阅不可用时仍支持聚焦、操作后刷新和手动刷新。其他进程直接修改文件时，当前 Host 不一定会收到事件。

用 `node --test test/client.test.mjs test/plugin.test.mjs` 检查订阅和状态读取。另在独立的桌面测试配置中打开两个窗口，保持空闲至少 11 秒，确认没有周期性的状态请求。断开一个窗口的连接，在另一个窗口修改合成记忆，检查重连后的状态和提示去重。热重载插件后，每个窗口应只保留一份订阅。保持订阅开启，依次验证桌面更新的 `inspect`、`lock` 和 `unlock`，确认锁定时拒绝新请求，解锁后可正常读取。

### AutoDream 与用量统计

在独立的临时工作区中测试。`fixtures/v09/` 只包含合成数据。下列命令不会连接模型或读取真实记忆。

```bash
node --test test/dream*.test.mjs test/usage.test.mjs test/client.test.mjs
node scripts/evaluate-dream.mjs
DSH_TEST_DREAM_PRESSURE=1 node --test --test-name-pattern="foreground acceptance latency" test/plugin.test.mjs
```

在 DSH 桌面端使用独立的 `DSH_HOME` 和测试模型复验。完成一次有记忆写入的主任务后，在「整理记录」核对下次自动整理时间。在「用量统计」切换全部、有调用和无调用的工作区，确认读数随选择变化。保持空闲 10 分钟，核对整理历史中的自动触发记录。关闭整理后确认仍能筛选用量。

调度测试通过可控时钟检查 10 分钟空闲、12 小时间隔、内容变化和手动绕过范围。存储测试覆盖归档和撤销交错、临时队列、最终发布点和原件恢复。压力测试记录接收输入和进入下一步的 p50、p95、最大耗时。各阻塞点只在前台返回后释放。额外设置 `DSH_TEST_DREAM_HOLD=1` 会让每种故障的第一例继续挂起整整 60 秒，合计多用约 5 分钟。

`evaluate-dream.mjs` 使用总会赞成归档的模拟模型，检查五类候选的本地保护。结果只能说明程序如何处理这批合成数据。发布前另在隔离环境用目标模型验证中英文正反例和独立盲测集，记录误归档、漏处理、范围错误、丢失限定词、调用和用量。不要使用真实用户的记忆库做测试。

### 单独评估语义识别

`node scripts/evaluate-memory.mjs tmp/semantic` 会在本地生成 33 组中文问答、3,000 条内存中的模拟记录和独立的预期结果。脚本不会联网。分别将 `cases.txt` 和 `long.txt` 作为两个独立的无工具请求，仅将含 `response` 字符串的 JSON 结果保存为 `cases.json` 和 `long.json`。用 `node scripts/evaluate-memory.mjs tmp/semantic --score` 核对输入并记录漏记、误记和冲突统计。批量合成样本不能代表某个项目的实际识别率。

## 文档和发布

中英文 README 位于仓库根目录。公开说明放在 `docs/`，首页使用 GitHub 文件链接，方便 npm 用户跳转。评审、设计草稿及测试证据放在 `loc_docs/`，不得打进 npm 包。

1. 更新 `package.json` 的 `version`，核对[中文更新日志](CHANGELOG.zh.md)和[英文更新日志](CHANGELOG.md)，在发布时填写日期。
2. 运行上述测试和打包检查，检查文档链接、客户端入口、配置和归档清单。
3. 发布获准后，仅提交需要发布的文件。创建与版本号一致的 `vX.Y.Z` 标签，核对目标分支后推送提交和标签。
4. 确认 npm 账号、注册表和待发版本，使用 `npm publish` 发布并检查安装。
5. 在 GitHub Releases 选择相同标签，发布变更说明与升级注意事项。
