# 更新日志

[English](../CHANGELOG.md) · [使用说明](../README.md)

## 0.3.0 — 2026-12-19

- 成功完成一轮任务后，自动提炼项目偏好、决策、常用命令和经过验证的解决办法。默认开启，每个符合条件的轮次最多在后台额外调用一次作答模型。设置 `autoExtract: false` 可以关闭。
- 将新增内容和修正合并到项目私有记忆目录下的 `AUTO_MEMORY.md`，限制文件大小。保留手写文件和提取期间的修改，跳过检测到敏感信息、已取消或未完成的轮次。
- 新增中文版更新日志，涵盖历次发布。

## 0.2.1 — 2026-12-19

`dsh-project-automemory` 首次发布到 npm 注册表。通过 npm 安装后，可在 DSH 的插件详情页直接更新。仍支持通过 Git 安装。

- 本机多个进程对同一项目的写入依次执行，编辑完成后原子替换文件。
- 逐一核实候选目录的归属，拒绝通过符号链接或目录联接访问上级目录。Windows 上按磁盘中的实际路径拼写识别项目。
- 切换项目、文件内容变化但修改时间未变、最后一个可加载文件被删除时，都会刷新记忆。
- 将 `view` 的完整返回内容限制在 65,536 个 UTF-8 字节内。工具提示会反映自定义索引文件和实际加载规则。
- 在 Windows 上兼容短路径别名，并在获取写入锁遇到临时错误时重试。
- 在 Ubuntu 和 Windows 上运行单元测试、并发测试和模拟宿主测试。

## 0.2.0 — 2026-12-17

确认兼容 DSH 0.3.0-rc.3。

- 0.1.1 中的 `engines.dsh` 范围（`^0.2.1-rc.5 || ^0.3.0-rc.2`）已包含 0.3.0-rc.3。此版本记录验证结果，运行代码及版本范围保持不变。
- 已在 0.3.0-rc.3 上确认新会话能收到项目记忆，`agent/pre-step` 新增的 `modelSelection` 字段不影响加载。`memory` 工具能在新的根工具注册表中正常注册和使用。`workingDirectory.get(session)`、`Session.eventAt` 和 `surface.nodes` 接口保持不变。38 项单元测试全部通过。
- 当时只有 v0.1.0 的版本声明会阻止 DSH 0.3.0-rc.3 加载插件。固定使用 v0.1.0 的用户可先执行 `remove_bundle`，再指定 `#v0.2.0` 重新安装。

## 0.1.1 — 2026-12-15

支持 DSH 0.3.0-rc.2。

- 将 `engines.dsh` 从 `^0.2.1-rc.5` 扩展到 `^0.2.1-rc.5 || ^0.3.0-rc.2`，允许 DSH 0.3.0-rc.2 加载插件。相关 `@deepseek-ai/*` 对等依赖同步采用这一版本范围。
- 0.3.0-rc.2 中的 `agent/pre-step`、`ctx.tools.register`、`ctx.workingDirectory.get`、`Session` 的可见历史和 `createUserMessage` 均保持兼容，无需修改运行代码。

## 0.1.0 — 2026-11-07

首次公开发布。通过 GitHub 分发，使用 `install_bundle target = https://github.com/ThereWasAYang/dsh-project-automemory.git` 安装，可追加 `#v0.1.0` 固定版本。未发布 npm 包。

- 自动为会话所在的每个项目创建独立的私有记忆目录 `$DSH_HOME/projects/<项目 slug>/memory/`。
- 每轮首步按 UTF-8 字节预算加载顶层 `*.md` 文件，优先读取索引 `MEMORY.md`，并注入带来源信息、可持久化的 `user/message` 消息。
- 通过内容摘要检测变化。记忆被修改、移除或因历史压缩而丢失后，下一轮会重新注入并明确提示替换旧快照。
- 提供 `memory` 工具，支持 `view`、`create`、`str_replace`、`insert`、`delete` 和 `rename`。检查路径边界并拒绝符号链接。
- 在 `.project.json` 记录项目归属，目录名冲突时使用 SHA-1 路径摘要区分项目。
- 提供 38 项单元测试（`node --test`），覆盖路径安全、快照加载、文件操作和渲染预算。
- 提供中英文插件名称和描述，以及原创 SVG 图标。
