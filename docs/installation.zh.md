# 安装和更新

[返回首页](../README.md) · [English](installation.md) · [插件配置](configuration.zh.md)

需要 Node.js 24 或更高版本和 DSH `^0.3.0-rc.2`。请在要使用的配置档案（profile）中安装。0.7.0 已在 DSH 0.3.0-rc.4 上验证。

## 从 npm 安装

在 **插件 → 添加插件** 输入 `dsh-project-automemory`，或将 `<profile>` 换成实际配置名，运行以下命令。

```bash
dsh plugin --profile <profile> add dsh-project-automemory
```

也可以让助手使用 `plugin_manager` 的 `install_bundle`，将 `target` 设为 `dsh-project-automemory`。

## 从 Git 安装

在添加插件时选择 Git，填写 `https://github.com/ThereWasAYang/dsh-project-automemory.git`。命令行安装方式如下。

```bash
dsh plugin --profile <profile> add https://github.com/ThereWasAYang/dsh-project-automemory.git
```

需要固定版本时，在 Git 地址后追加已发布的标签，例如 `#v0.6.0`。该示例会安装旧版。使用 `plugin_manager` 时也可以把完整 Git 地址作为 `target`。

## 从本地目录安装

插件直接运行 ES 模块，无需构建。请把目录换成包含 `package.json` 和 `cordis.patch.yml` 的插件根目录，让助手调用 `plugin_manager`。

```text
install_bundle  target = /path/to/dsh-project-automemory
```

修改源码后，重新安装该目录以加载新版本。新会话可直接使用，已有会话在下一轮加载项目记忆。可按[首页示例](../README.md#验证第一条记忆)核对来源。

## 更新和迁移

- **npm**　进入 **插件 → 已安装 → dsh-project-automemory**，有新版时点击更新。
- **Git**　可从插件索引更新，或用 `plugin_manager` 移除后再从相同地址安装。固定标签的安装需同步更换标签。
- **从 0.6.0 升级**　既有 Markdown 和容量覆盖值继续生效。提取模型的两个 ID 都留空时跟随各会话，填写完整时自动回显。若原来只填了一项，先到[模型选择](configuration.zh.md#模型选择)补全或关闭独立模型，才能恢复后台调用。已有记忆仍可使用。
