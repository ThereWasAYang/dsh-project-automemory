# dsh-project-automemory

[English](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/README.en.md) · [更新日志](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/CHANGELOG.zh.md)

让 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）在同一工作区的新会话中记得你的约定。插件把记忆写在 DSH 主目录下的项目私有 Markdown 文件中，仓库无需改动。

- **一个工作区，一个记忆库**　同一工作区的所有目录和会话共享记忆。重命名、增删目录或切换主目录都能接着用。两个工作区即使同名、目录完全相同，记忆也彼此独立。
- **保存和查找**　对话中主动保存和回合结束后的后台提取共用一个正式库。每轮按需加载前 256 条索引。助手可以搜索全部正式记忆并按需查看详情。
- **积累经验**　同一任务里的一个问题到第三次或更晚才解决时，插件会提示主对话模型在验证成功后，把问题和有效解法记在同一条经验里。用户的纠正和认可的做法也归入「经验」。
- **直接更正，随时继续对话**　能唯一定位的更正会先备份再生效。在输入框旁选「撤销」可恢复原文，选「同意」可删除临时备份。下一轮开始或关闭软件时默认同意。删除请求仍需确认。
- **管理项目资料**　卡片默认列出最近 10 条，仍可搜索全部正式记忆。最近条数可配置，每页条数与设置页同步。每个记忆文件（含 `MEMORY.md`）固定上限 64 KiB。
- **空闲整理与用量统计**　0.9.0 开发版默认启用 [AutoDream](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/configuration.zh.md#autodream)。整理可能消耗额外 Token，可在插件配置中关闭。工作区忙时让位，归档原件可在 30 天内按组恢复。配置页可按工作区、时段和用途查看插件用量。

> **从 0.7.0 升级**　可直接升级到 0.8.1，原记忆会在本机自动备份并迁移。如果以前在同一仓库的多个子目录共用记忆，请打开原来的父工作区查看旧记录。[升级与找回原件](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/installation.zh.md#更新和迁移)

## 安装

> **已安装 0.8.0 的用户请升级到 [0.8.1](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/CHANGELOG.zh.md#081--2026-12-24)。** 0.8.0 因记忆检查失败后可能反复调用模型而撤回。请保留迁移备份，避免用 0.7.0 写入已迁移的记忆库。

本分支的 **0.9.0 开发版** 支持 Node.js 24+ 和 DSH `^0.3.0-rc.2 || ^0.4.0-alpha.1`。升级时保留原来的 `DSH_HOME`，归属明确的旧库会自动在原位置沿用。多目录支持目前请[从本地目录安装](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/installation.zh.md#从本地目录安装)。

使用已发布版本时，在 DSH 的 **插件 → 添加插件** 中选择 npm，输入以下包名，安装到当前配置。

```text
dsh-project-automemory
```

> **费用和隐私**　默认启用辅助模型。提取和检查可能分批发送本轮问答、正式记忆的描述和详情、DSH 已加载的适用约定。选择独立模型后，接收方可能变化。关闭「自动提取与检查」可停止这些额外调用，主动保存只做本地检查。请勿保存密钥。

## 验证第一条记忆

在测试项目里依次发送两条消息。

> 请记住，A 客户的首批验收定于 2026 年 12 月 25 日。
>
> A 客户改期了，请把同一次验收改为 2026 年 12 月 29 日。

若识别为同一项验收安排，第二条消息后 **会话面板 → 项目记忆** 已显示 29 日。输入框旁会显示原值与新值。「撤销」恢复 25 日，「同意」保留 29 日。也可以直接继续对话。

## 按需查阅

| 我想做什么 | 从这里开始 |
| --- | --- |
| 从 Git 或本地安装、升级插件 | [安装和更新](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/installation.zh.md) |
| 查看提取用量、暂停、核对冲突或撤销 | [会话面板](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/memory.zh.md#会话面板) · [记忆提取统计](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/memory.zh.md#记忆提取统计) |
| 找到记忆文件、检索主题或编辑 Markdown | [记忆目录](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/memory.zh.md#记忆目录) · [工具命令](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/memory.zh.md#工具命令) |
| 了解哪些内容会发送、如何去重和淘汰 | [自动提取](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/extraction.zh.md) · [优先级](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/extraction.zh.md#优先级) |
| 选择独立模型、调整加载和显示或编辑 YAML | [模型选择](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/configuration.zh.md#模型选择) · [完整配置](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/configuration.zh.md#完整配置) |
| 运行测试或准备发版 | [开发与发版](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/development.zh.md) |

[MIT](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/LICENSE) © 2026 ThereWasAYang
