# dsh-project-automemory

[English](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/README.en.md) · [更新日志](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/CHANGELOG.zh.md)

让 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）在同一工作区的新会话中记得你的约定。插件把记忆写在 DSH 主目录下的项目私有 Markdown 文件中，仓库无需改动。

- **按工作区隔离**　以 DSH 界面显示的工作区路径为准。同一路径的会话共享记忆。同一仓库的父目录和子目录分开作为工作区时，各有独立的记忆库。
- **保存和查找**　对话中主动保存和回合结束后的后台提取共用一个正式库。每轮按需加载前 256 条索引。助手可以搜索全部正式记忆并按需查看详情。
- **积累经验**　同一任务里的一个问题到第三次或更晚才解决时，插件会提示主对话模型在验证成功后，把问题和有效解法记在同一条经验里。用户的纠正和认可的做法也归入「经验」。
- **自己决定是否更新**　日常新建议与一条正式记忆冲突时，在「项目记忆」中选择更新或保留。关闭面板仍能在会话标题栏看到待确认数量。决定前原记忆继续生效。
- **管理项目资料**　按人物、经验、项目、参考筛选，查看来源会话和时间，暂停提取或撤销最近一次更新。升级时自动备份并校验原件 ZIP。旧资料在本机迁移，无需填写或确认。

> **从 0.7.0 升级**　原记忆会在本机自动备份并迁移。如果以前在同一仓库的多个子目录共用记忆，请打开原来的父工作区查看旧记录。[升级与找回原件](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/installation.zh.md#更新和迁移) · [0.8.0 更新日志](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/CHANGELOG.zh.md#080--2026-12-23)

## 安装

> **0.8.0 已撤回，0.8.1 修复分支尚未发布到 npm。** 已经迁移过记忆库的用户请保留备份，避免用 0.7.0 写入新版记忆。请使用下面的 Git 分支或[本地目录安装](https://github.com/ThereWasAYang/dsh-project-automemory/blob/main/docs/installation.zh.md#从本地目录安装)。

需要 **Node.js 24+** 和 **DSH `^0.3.0-rc.2`**。在 DSH 的 **插件 → 添加插件** 中选择 Git，安装到当前配置，重启后确认版本为 `0.8.1`。

```text
https://github.com/ThereWasAYang/dsh-project-automemory.git#codex/v0.8.1
```

> **费用和隐私**　默认启用辅助模型。提取和检查可能分批发送本轮问答、正式记忆的描述和详情、DSH 已加载的适用约定。选择独立模型后，接收方可能变化。关闭「自动提取与检查」可停止这些额外调用，主动保存只做本地检查。请勿保存密钥。

## 验证第一条记忆

在测试项目里依次发送两条消息。

> 请记住，A 客户的首批验收定于 2026 年 12 月 25 日。
>
> A 客户改期了，请把同一次验收改为 2026 年 12 月 29 日。

在 **会话面板 → 项目记忆** 核对 25 日和 29 日。选择「更新记忆」后，新会话可查到 29 日。选择「保留原记忆」则仍为 25 日。暂时不选也能继续工作。每个项目合计保留最近 10 项待确认提案。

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
