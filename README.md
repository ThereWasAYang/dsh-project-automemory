# dsh-project-automemory

[English](README.en.md) · [更新日志](docs/CHANGELOG.zh.md)

面向 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）的**项目级自动记忆**插件。每轮任务完成后，插件会在后台提炼值得保留的项目知识，保存到 DSH 主目录下该项目的私有目录。后续会话自动加载，也可以用 `memory` 工具查看和修改。

例如，用户说「这个仓库用 pnpm，CI 跑的是 pnpm test:ci」，模型随后验证了命令。即使对话中没有人调用 `memory`，插件也可以自动记下这条约定，供同一项目的下次会话使用。

> **自动提取和语义检查默认开启**，会额外调用当前会话的模型，可能产生费用。0.5.0 起，检查会用到项目索引和已加载的工作区约定。设置 `autoExtract: false` 可停用这些后台调用，保留自动加载和 `memory` 工具。详见[自动提取](#自动提取)。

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

如需固定到已发布的版本，可在 Git 地址后加上对应的标签，例如 `#v0.5.0`。

```text
install_bundle  target = https://github.com/ThereWasAYang/dsh-project-automemory.git#v0.5.0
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
    ├── AUTO_MEMORY.md                    # 有新知识时由插件创建和更新
    └── topics/…                          # 详细记录，通过 memory 工具按需读写
```

- **项目**：从会话工作目录向上找到第一个包含 `.git` 的目录作为项目根；找不到时就用工作目录本身。可通过 `projectRootMarkers` 配置改变标记名。
- **项目路径**在 Windows 上按磁盘中的实际拼写识别，大小写不同的同一路径会使用同一份记忆。
- **目录名**由项目绝对路径生成，除 `[A-Za-z0-9_-]` 外的字符替换成 `-`。若名称冲突，插件会依次尝试添加路径摘要的前 8 位和完整摘要。
- **目录归属**由 `.project.json` 记录。如果标识损坏，或者非空目录缺少标识，插件会保留该目录，尝试使用归属明确的其他目录。若三个候选目录均无法使用，操作会报错。恢复旧记录前，请先备份新旧目录，核实项目路径，再手动合并需要的 Markdown 文件。
- **自动加载**只读取 `memory/` 顶层不超过 `maxSourceBytes` 的 `*.md` 文件。优先加载 `indexFile`（默认 `MEMORY.md`），其余按文件名排序。总量超过 `maxBytes` 时，从末尾依次舍去整份文件，最后才截断首个文件。将 `maxBytes` 设为 0 可停用自动加载和自动提取，记忆工具和会话面板仍可使用。
- **每轮刷新**会检查当前项目、会话中的可见快照和文件状态。项目切换、内容变更或历史压缩导致快照消失时，插件会重新注入记忆。删除最后一个可加载文件时，会明确提示旧快照已失效。切换项目不会删除会话历史，如需完全分开上下文，请使用不同会话。

注入内容是一条带 `source.kind = "project-memory"` 的普通 user 消息（`<system-reminder>` 包裹），因此可重放、可压缩、可恢复，与 DSH 会话日志机制一致。

## 在会话面板查看记忆

打开对话右上角的**会话面板**，**项目记忆**默认排在「后台任务」下方。面板同时显示自动提取的 `AUTO_MEMORY.md` 条目和项目索引（默认 `MEMORY.md`）中的列表项和段落，包括模型用 `memory` 工具直接保存的记忆。点击条目可展开正文并查看来源。

- 两份文件中，最近修改的排在前面。自动记忆按文件原有顺序显示。索引没有逐条时间戳，优先显示文件末尾追加的内容。主题和正文都相同的条目只显示一次。
- 点击栏目底部的**最多显示 5 条**可设置两种来源合计的显示上限（1–20 条）。选择保存在当前客户端，选回配置的默认值即可取消覆盖。显示数量不影响存储容量、模型调用或上下文预算。
- 点击**打开记忆目录**，在运行 DSH 的电脑上打开该项目的 `memory/` 文件夹。目录尚不存在时会自动创建。无法调用文件管理器时，可点击**复制路径**。
- 只有 DSH 所有者能访问此栏目。关闭提取后仍可查看已有条目。面板只读取这两份文件，索引受 `maxSourceBytes` 限制。其他主题文件可在记忆目录里查看。

## 自动提取

### 优先级和更新提示

**适用的工作区约定（如 `AGENTS.md`） > 主动记忆（默认 `MEMORY.md`） > 自动记忆（`AUTO_MEMORY.md`）**。同一类型以新为准。工作区约定由 DSH 加载，插件不会修改约定文件。局部约定优先在其作用范围内执行，不据此永久删除项目级主动记忆。

模型按含义、适用范围和上下文判断重复或冲突，插件根据来源和时间执行取舍。例如「用 npm 装依赖」和「本仓库改用 pnpm」即便主题键不同也会冲突。前端使用 pnpm、后端使用 uv 可以共存，即便两者都叫「构建」。

| 新记忆 | 冲突的历史记忆 | 处理 | 对话提示 |
|---|---|---|---|
| 自动 | 自动 | 保留新条目，清除冲突的旧条目 | 提示已更新 |
| 自动 | 主动 | 放弃新条目，保留主动记忆 | 无 |
| 主动 | 自动 | 清除冲突的自动条目 | 提示已更新 |
| 主动 | 主动 | 保留最新主动记忆，清除冲突的旧条目 | 提示已更新，任务成功完成后在该轮回答末尾再次说明 |

等义重复会静默去重。用户明确说明某条自动记忆已失效，即使没有替代内容，模型也可以引用本轮用户原文作为清理依据。插件不会按存放时间自动判废。Web 对话提示出现在输入框上方，无需打开会话面板或确认操作。回答末尾的提示由客户端添加，检查晚于回答完成时也能显示。提示只记录当前宿主会话中最近 50 次更新的类型、轮次和时间，不改写模型原文或历史消息。

### 触发时机和数据范围

- 普通会话成功结束后，同一模型在后台用一次请求提取并核对持久事实。用户文本与最终回答可见文本各最多 4,096 个 UTF-8 字节，过长时保留首尾。跳过子代理、取消、失败、截断、中途切换项目、检测到凭据或要求不要记忆的对话。
- 使用 `memory` 修改文件的轮次跳过对话提取，避免把删除的内容重新记下。成功新建、插入、替换或移入项目索引时，如有可比较的条目，每次写入可单独触发一次后台检查。检查只核对记忆，不再提取本轮对话。主动写入立即生效，无需等待模型。
- 检查输入包括可识别的索引列表项和段落、自动条目以及 DSH 已载入的工作区约定。直接替换时还会核对被替换的原条目。跳过索引中的元数据、注释、围栏代码块和疑似凭据。请求不携带工具、附件、推理块、工具输出、其他主题文件或历史对话。序列化输入超过 65,536 字节时跳过检查，输出最多 2,048 个 token。
- 每轮最多新增 3 条自动记忆，每条正文最多 384 个 UTF-8 字节。新条目排在前面，超出容量时按整条取舍。索引建议每条事实单独写一个列表项。插件按实际编辑位置跟踪新增条目，能识别插入文件顶部的修正。也会在后续符合条件的轮次核对运行期间观察到的外部新增条目。缺少新旧依据时保留已有主动记忆。
- 模型只能返回候选事实、条目间的关系和失效证据。插件校验引用、复查文件版本，并在项目写锁内更新对应条目。模型调用期间不持锁。超时、无效响应、并发编辑或插件卸载时放弃过期结果。写入后的下一轮会加载新快照，立即发起的下一轮可能先读到旧版本。

**查看与清除**可使用 `memory` 的 `view`、`str_replace` 或 `delete`，也可直接编辑文件。编辑时保留首行标记和每行 `- **主题**: 内容` 的格式。若同名文件没有标记、格式无法识别或已超过上限，插件会保留原文件并暂停写入该文件。关闭提取后，已有文件仍会自动加载。若想清除自动记忆并停止继续积累，先关闭提取，再删除该项目的 `AUTO_MEMORY.md`。

**隐私保护**依赖有限的规则和模型判断。检测到常见凭据格式或明确要求不要记忆的表达时，插件会跳过提取。检查无法覆盖所有写法，模型也可能误判。涉及敏感数据时请提前关闭提取，并定期检查文件。删除记忆文件不会改写既有的 DSH 会话历史。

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
    autoExtract: true          # 自动提取和语义检查，设为 false 可全部关闭
    autoExtractTimeoutMs: 20000 # 提取超时（毫秒）
    maxAutoMemoryBytes: 6144   # 自动记忆文件上限，同时受 maxSourceBytes 限制
    recentMemoryCount: 5       # 会话面板默认显示条数（1–20）
```

## 与 `AGENTS.md` 的关系

本插件是**增量**机制，不改变 DSH 既有的 AGENTS.md 加载行为：

- `~/.dsh/AGENTS.md` 仍是**用户全局**指令，所有项目共享 —— 适合放跨项目的个人偏好，不适合放项目细节；
- 项目里的 `AGENTS.md` 仍是**仓库级工作区指令**，同一目录下每个 agent 都会读到 —— 适合提交进仓库的团队约定；
- 本插件提供**项目私有记忆**，只属于你这个用户、这个项目、这台机器 —— 适合放"我上次做到哪、这个项目有哪些坑、这个目录下我偏好的做法"。

建议把 `~/.dsh/AGENTS.md` 中已有的项目相关段落迁移到对应项目的 memory 目录，只保留真正跨项目的偏好。

## 与其它 DSH 记忆插件的区别

- 记忆存放在 **`~/.dsh` 之下、项目目录之外**：不随仓库分发，不干扰在同一 checkout 里工作的其他 agent，也不需要提交进 Git。
- **自动提取**从已完成的对话中筛选长期知识，另有 `memory` 工具用于显式维护。所有记忆均为可直接编辑的 Markdown。
- **每轮对话自动加载**并在变化时自动替换旧快照，不需要手动 `/memory` 命令。
- 采用**项目根（`.git`）**作为归属单位：monorepo 内共享一份记忆，不同仓库相互独立。

## 开发与测试

```bash
# 需要 Node.js 24+
node --test                # 单元测试、并发测试及模拟 DSH 的插件入口测试
npm pack --dry-run         # 可选：检查将发布的 npm 包内容
```

CI 在 Windows 和 Ubuntu 上运行测试。插件入口测试使用模拟的 DSH 接口，不需要安装宿主。

中英文 README 保留在仓库根目录，其余公开文档放在 `docs/`。评审报告、设计草稿等本地资料放在 `loc_docs/`，不提交到 Git，也不打入 npm 包。

本地开发时用目录方式安装，改完代码后重新执行一次安装即可热更新：

```text
install_bundle  target = /path/to/dsh-project-automemory
```

## 发版（维护者）

1. 更新 `package.json` 的 `version`，同步维护[中文版更新日志](docs/CHANGELOG.zh.md)和[英文版更新日志](docs/CHANGELOG.md)。
2. 运行 `node --test` 验证功能，用 `npm pack --dry-run` 检查打包内容。
3. 确认已暂存本次发布的文件，再提交、打标签并推送。

```bash
git commit -m "release: v0.5.0"
git tag v0.5.0
git push --atomic origin main v0.5.0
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
