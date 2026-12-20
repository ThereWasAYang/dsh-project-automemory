# dsh-project-automemory

[English](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/README.en.md) · [更新日志](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/CHANGELOG.zh.md)

让 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）在同一项目的新会话中记得你的约定。插件把记忆写在 DSH 主目录下的项目私有 Markdown 文件中，仓库无需改动。

- **主动保存**　告诉助手要记住什么。`memory save` 立即写入带主题的摘要，长流程可以单独保存为详情。
- **自动提取**　任务完成后，插件可在后台整理可复用的事实，检查重复和冲突。主动记忆优先。
- **随时核对**　在会话面板查看来源、详情和提取用量，按会话暂停提取，或撤销最近一次自动更新。

## 安装

需要 **Node.js 24+** 和 **DSH `^0.3.0-rc.2`**。在 DSH 的 **插件 → 添加插件** 中选择 npm，输入包名并安装到当前配置。

```text
dsh-project-automemory
```

> **费用和隐私**　自动提取和语义检查默认开启，可能额外产生模型费用。问答片段、项目记忆摘要和已加载的工作区约定等材料默认发送给会话模型。选择独立模型后，接收方可能改变。可在插件配置中关闭「自动提取与检查」，继续主动保存和加载已有记忆。请勿保存密钥。

## 验证第一条记忆

在项目中打开会话，发送这句话。

> 请用 memory 的 save 命令记住，主题是「依赖管理」，这个项目使用 pnpm 安装依赖。

进入 **会话面板 → 项目记忆**，展开「依赖管理」，确认来源为 **主动记忆 · MEMORY.md**。在同一项目新建会话，问「这个项目用什么安装依赖？」即可验证加载效果。

## 按需查阅

| 我想做什么 | 从这里开始 |
| --- | --- |
| 从 Git 或本地安装、升级插件 | [安装和更新](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/installation.zh.md) |
| 查看提取用量、暂停、转存或撤销 | [会话面板](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/memory.zh.md#会话面板) · [记忆提取统计](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/memory.zh.md#记忆提取统计) |
| 找到记忆文件、检索主题或编辑 Markdown | [记忆目录](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/memory.zh.md#记忆目录) · [工具命令](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/memory.zh.md#工具命令) |
| 了解哪些内容会发送、如何去重和淘汰 | [自动提取](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/extraction.zh.md) · [优先级](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/extraction.zh.md#优先级) |
| 选择独立模型、调整容量或编辑 YAML | [模型选择](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/configuration.zh.md#模型选择) · [完整配置](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/configuration.zh.md#完整配置) |
| 运行测试或准备发版 | [开发与发版](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/development.zh.md) |

[MIT](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/LICENSE) © 2026 ThereWasAYang
