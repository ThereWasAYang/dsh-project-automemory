# 插件配置

[返回首页](../README.md) · [English](configuration.md) · [自动提取](extraction.zh.md) · [会话面板](memory.zh.md#会话面板)

进入 **插件 → 已安装 → dsh-project-automemory → 项目记忆 → 配置**。所有 11 项参数都可以在页面上修改。

## 模型选择

**记忆提取使用独立模型** 默认关闭。自动提取和语义检查各自跟随所在会话的提供商和模型。关闭独立模型不关闭自动提取，也不改变 DSH 默认模型或任何会话的模型。

1. 在 **设置 → 模型** 配置并保存可用模型。
2. 返回插件配置，打开 **记忆提取使用独立模型**。从 **提供商** 中选择，再从 **模型 ID** 中选择。切换提供商会清空原模型，即使两家使用相同的 ID。
3. 核对材料接收方，再点击 **保存更改**。此后各会话的后台请求统一使用这对提供商和模型。若与会话提供商不同，问答片段、记忆摘要和工作区约定等可能发送给另一个服务。请先检查[发送的材料](extraction.zh.md#发送的材料)。

下拉菜单仅使用 DSH 当前可选的模型目录。不会读取网关探测结果或设置草稿。没有可选模型时，请先在 **设置 → 模型** 中保存配置，再点 **重试**。目录加载失败时原配置和草稿保留。某个提供商加载失败时仍可选择其他已加载的项，插件不会代选。

旧配置的 `extractProvider` 和 `extractModel` 都保留。只填写一项会暂停后台调用，请补全或关闭独立模型。已选组合被移除后会跳过提取并提示。启用或更换独立模型、重新开启自动提取以及发起独立请求之前，插件都会检查组合。检查失败不会切换到其他服务。保留原组合时，即使目录暂时不可用，也能关闭自动提取或调整容量。

## 保存和恢复

- **保存更改** 将有效草稿写入当前配置层。运行参数变化会取消正在进行的后台检查。会话暂停状态和提取统计保留。
- **放弃修改** 丢弃草稿。若其他窗口已经更新配置，请放弃旧草稿并重新核对。
- **恢复默认值** 先显示上级继承值，保存后才移除本层覆盖。继承值可能与插件内置默认值不同。只读配置不允许保存。

## 完整配置

也可以编辑所用 profile 的 `cordis.patch.yml`。以下是项目记忆条目的默认配置。按现有条目 ID 修改，避免重复安装。

```yaml
- id: project-memory
  name: 'dsh-project-automemory'
  config:
    autoExtract: true
    extractProvider: ''
    extractModel: ''
    extractToolTrace: false
    autoExtractTimeoutMs: 20000
    maxBytes: 16384
    maxSourceBytes: 262144
    maxAutoMemoryBytes: 65536
    recentMemoryCount: 5
    indexFile: MEMORY.md
    projectRootMarkers: ['.git']
```

| 参数 | 作用 |
| --- | --- |
| `autoExtract` | 同时控制自动提取和主动编辑语义检查。关闭后保留读取和主动保存 |
| `extractProvider`、`extractModel` | 两项均为空时跟随各会话。独立模型需要目录中有效的完整组合 |
| `extractToolTrace` | 可选的工具验证摘要，最多 2 KiB，可能包含命令与相对路径 |
| `autoExtractTimeoutMs` | 1–2,147,483,647 毫秒。推理模型翻倍，仍受上限约束 |
| `maxBytes` | 每份记忆提示的 UTF-8 字节预算。最小 0，设为 0 会停用加载和提取 |
| `maxSourceBytes` | 单个源文件的读取上限，至少 1 字节。超限文件会跳过 |
| `maxAutoMemoryBytes` | 自动文件容量，至少 1 字节。实际取本项和 `maxSourceBytes` 的较小值 |
| `recentMemoryCount` | 面板默认每页 1–20 条，可在客户端单独调整 |
| `indexFile` | 顶层主动索引文件名，须为可用的 `.md` 文件名，不能使用 `AUTO_MEMORY.md`。更名不会搬迁内容 |
| `projectRootMarkers` | 至少一个用于向上查找项目根目录的文件或目录名。页面中每行一个，修改后可能切换记忆目录 |

字节预算必须是安全整数。自动文件容量不足 46 字节时，连文件头和最短条目都放不下，后台提取会停用。已有 profile 的覆盖值继续生效。
