# dsh-project-automemory

面向 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）的**项目级自动记忆**插件。为每个项目在 DSH 主目录下建立**独立的私有记忆目录**，每次对话自动加载该项目记忆，并提供 `memory` 工具让模型维护记忆。

记忆保存在项目目录之外，因此：

- 不会像 `~/.dsh/AGENTS.md` 那样被所有项目共享、相互干扰；
- 不会像项目里的 `AGENTS.md` 那样被同一目录下其他 agent 读到；
- 换到另一个项目开会话时，加载的是另一个项目的记忆。

设计取向参考 Claude Code 的 auto memory：项目私有、自动加载、模型可维护、人类可读。

> 分发方式：**npm 注册表**（`dsh-project-automemory`）；也支持从 GitHub（Git）安装。仓库内的 `index.js` / `lib/` 是可直接运行的 ES 模块，无构建步骤。

## 安装

需要 DSH 版本 `^0.2.1-rc.5 || ^0.3.0-rc.2`（包内已声明 `engines.dsh`，不匹配的 DSH 版本会拒绝激活该 bundle）。

**方式一：npm 安装（推荐）**

在 DSH Web 的 **插件** 页面选择 **添加插件**，输入包名：

```text
dsh-project-automemory
```

或使用 CLI：

```bash
dsh plugin --profile <profile> add dsh-project-automemory
```

也可以让 agent 调 `plugin_manager`：

```text
install_bundle  target = dsh-project-automemory
```

**方式二：Git 安装**

在 DSH Web 的 Plugins 页面选择从 Git 安装，输入仓库地址：

```text
https://github.com/ThereWasAYang/dsh-project-automemory.git
```

或使用 CLI：

```bash
dsh plugin --profile <profile> add https://github.com/ThereWasAYang/dsh-project-automemory.git
```

也可以让 agent 调 `plugin_manager`：

```text
install_bundle  target = https://github.com/ThereWasAYang/dsh-project-automemory.git
```

固定到某个版本：

```text
install_bundle  target = https://github.com/ThereWasAYang/dsh-project-automemory.git#v0.2.1
```

**方式三：本地目录（开发用）**

```text
install_bundle  target = /path/to/dsh-project-automemory
```

安装后对**新会话**立即生效；已存在的会话会在下一轮对话开始时加载记忆。

### 更新

- **npm 安装**：在 **插件 → 已安装 → dsh-project-automemory** 的详情页，DSH 会自动检查 npm 上的新版本；有新版本时点击右上角的 **更新到 x.y.z** 即可。
- **Git 安装**：不显示这个版本检查；可在 **发现** 标签页的插件索引里更新，或先移除再重装：

```text
remove_bundle   target = dsh-project-automemory
install_bundle  target = https://github.com/ThereWasAYang/dsh-project-automemory.git
```

## 记忆目录

```
$DSH_HOME/projects/<项目 slug>/            # 默认 ~/.dsh/projects/...
├── .project.json                         # 项目绝对路径和创建时间
└── memory/
    ├── MEMORY.md                         # 索引（默认第一个加载）
    └── topics/…                          # 详细记录，通过 memory 工具按需读写
```

- **项目**：从会话工作目录向上找到第一个包含 `.git` 的目录作为项目根；找不到时就用工作目录本身。可通过 `projectRootMarkers` 配置改变标记名。
- **项目路径**在 Windows 上按磁盘中的实际拼写识别，大小写不同的同一路径会使用同一份记忆。
- **目录名**由项目绝对路径生成，除 `[A-Za-z0-9_-]` 外的字符替换成 `-`。若名称冲突，插件会依次尝试添加路径摘要的前 8 位和完整摘要。
- **目录归属**由 `.project.json` 记录。如果标识损坏，或者非空目录缺少标识，插件会保留该目录，尝试使用归属明确的其他目录。若三个候选目录均无法使用，操作会报错。恢复旧记录前，请先备份新旧目录，核实项目路径，再手动合并需要的 Markdown 文件。
- **自动加载**只读取 `memory/` 顶层不超过 `maxSourceBytes` 的 `*.md` 文件。优先加载 `indexFile`（默认 `MEMORY.md`），其余按文件名排序。总量超过 `maxBytes` 时，从末尾依次舍去整份文件，最后才截断首个文件。设为 0 可停用自动加载并保留工具。
- **每轮刷新**会检查当前项目、会话中的可见快照和文件状态。项目切换、内容变更或历史压缩导致快照消失时，插件会重新注入记忆。删除最后一个可加载文件时，会明确提示旧快照已失效。切换项目不会删除会话历史，如需完全分开上下文，请使用不同会话。

注入内容是一条带 `source.kind = "project-memory"` 的普通 user 消息（`<system-reminder>` 包裹），因此可重放、可压缩、可恢复，与 DSH 会话日志机制一致。

## `memory` 工具

模型可通过 `memory` 工具维护当前项目的记忆，路径均相对于该项目的 memory 目录：

| command | 参数 | 作用 |
|---|---|---|
| `view` | `path`（省略或 `/` 表示列目录） | 列出目录或读取文件内容 |
| `create` | `path`、`file_text` | 新建文件（已存在则报错） |
| `str_replace` | `path`、`old_str`、`new_str` | 替换在文件中**恰好出现一次**的文本 |
| `insert` | `path`、`insert_line`、`insert_text` | 在指定行（0 基）插入文本 |
| `delete` | `path` | 删除文件 |
| `rename` | `old_path`、`new_path` | 重命名/移动文件 |

同一项目的插件写操作按顺序执行，多个本机进程共享写入锁。编辑时先写临时文件，再原子替换原文件。外部编辑器不使用该锁，请避免与插件同时编辑同一文件。记忆目录及其内部路径不支持符号链接或 Windows 目录联接。

`view` 返回的完整文本最多为 65,536 个 UTF-8 字节，截断时会保留完整字符并附上提示。子目录中的文件需要按路径查看。

工具会根据配置提示模型使用指定的索引文件、按需查看其他文件，并提醒模型不要保存密钥。

也可直接编辑 `~/.dsh/projects/<slug>/memory/` 下的 Markdown 文件（人类可读，无需工具），改动会在该会话下一轮或之后的新会话中生效。

## 配置

在 profile 的 `cordis.patch.yml` 中按行 id `project-memory` 覆盖：

```yaml
- id: project-memory
  name: 'dsh-project-automemory'
  config:
    maxBytes: 16384            # 注入上下文的字节预算
    maxSourceBytes: 262144     # 单个记忆源文件上限
    projectRootMarkers: ['.git']  # 项目根标记
    indexFile: MEMORY.md       # 优先加载的索引文件名
```

## 与 `AGENTS.md` 的关系

本插件是**增量**机制，不改变 DSH 既有的 AGENTS.md 加载行为：

- `~/.dsh/AGENTS.md` 仍是**用户全局**指令，所有项目共享 —— 适合放跨项目的个人偏好，不适合放项目细节；
- 项目里的 `AGENTS.md` 仍是**仓库级工作区指令**，同一目录下每个 agent 都会读到 —— 适合提交进仓库的团队约定；
- 本插件提供**项目私有记忆**，只属于你这个用户、这个项目、这台机器 —— 适合放"我上次做到哪、这个项目有哪些坑、这个目录下我偏好的做法"。

建议把 `~/.dsh/AGENTS.md` 中已有的项目相关段落迁移到对应项目的 memory 目录，只保留真正跨项目的偏好。

## 与其它 DSH 记忆插件的区别

- 记忆存放在 **`~/.dsh` 之下、项目目录之外**：不随仓库分发，不干扰在同一 checkout 里工作的其他 agent，也不需要提交进 Git。
- 记忆由**模型直接维护**（`memory` 工具），不需要人工审批流程；同时记忆是普通 Markdown，人可以随时直接改。
- **每轮对话自动加载**并在变化时自动替换旧快照，不需要手动 `/memory` 命令。
- 采用**项目根（`.git`）**作为归属单位：monorepo 内共享一份记忆，不同仓库相互独立。

## 开发与测试

```bash
# 需要 Node.js 24+
node --test                # 单元测试、并发测试及模拟 DSH 的插件入口测试
npm pack --dry-run         # 可选：检查将发布的 npm 包内容
```

CI 在 Windows 和 Ubuntu 上运行测试。插件入口测试使用模拟的 DSH 接口，不需要安装宿主。

本地开发时用目录方式安装，改完代码后重新执行一次安装即可热更新：

```text
install_bundle  target = /path/to/dsh-project-automemory
```

## 发版（维护者）

1. 更新 `package.json` 的 `version` 和 `CHANGELOG.md`；
2. 运行测试并检查打包内容：`node --test` 和 `npm pack --dry-run`；
3. 提交并打标签推送：

```bash
git add -A && git commit -m "release: v0.2.1"
git tag v0.2.1
git push origin main --tags
```

4. 发布到 npm（先运行 `npm login`）：

```bash
npm publish
```

5. 在 GitHub Releases 页面用该标签发布说明。

## 限制

- 自动加载仅限 memory 目录**顶层**的 `*.md` 文件；其他文件（含子目录、非 md 文件）只能通过 `memory` 工具的 `view` 读取。
- 记忆按「项目根（`.git`）」归属：monorepo 内所有子目录共享同一份记忆；多个仓库共用同一父目录时各自独立。
- 外部编辑（非本插件工具写入）在下一轮对话开始时生效；同一轮内的改动不会即时重注入。
- 记忆是本机 `~/.dsh` 数据，不随仓库同步；`maxBytes` 控制每次对话的记忆 token 开销。
- 不要存放密钥；slug 与项目路径的对应关系记录在 `.project.json`。

## License

MIT © 2026 ThereWasAYang
