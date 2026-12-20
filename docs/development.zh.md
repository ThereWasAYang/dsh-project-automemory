# 开发与发版

[返回首页](../README.md) · [English](development.md) · [本地安装](installation.zh.md#从本地目录安装)

## 开发与测试

插件直接运行 ES 模块。`index.js` 注册宿主服务，`lib/client.js` 注册浏览器入口。需要 Node.js 24 或更高版本。默认测试用宿主替身，不需要账号、密钥或在线模型。

```bash
npm test
npm pack --dry-run
```

CI 在 Windows 和 Ubuntu 执行测试与打包检查。文件系统测试会使用临时目录、符号链接和并发写入。要在已装好 DSH 同版本依赖的隔离副本中核对真实接口，可设置环境变量 `DSH_TEST_REAL_PEERS=1`，再运行 `node --test test/plugin.test.mjs`。

核对界面时，至少检查两个不同模型的会话、同名模型跨提供商切换、模型目录失败与恢复、用量缺失、暂停时主动保存、详情及撤销。统计实验用相同历史和不同问答比较实际请求的 UTF-8 公共前缀。模型命中率另以宿主返回的用量为准。

## 文档和发布

中英文 README 位于仓库根目录。公开说明放在 `docs/`，首页使用 GitHub 文件链接，方便 npm 用户跳转。评审、设计草稿及测试证据放在 `loc_docs/`，不得打进 npm 包。

1. 更新 `package.json` 的 `version`，核对[中文更新日志](CHANGELOG.zh.md)和[英文更新日志](CHANGELOG.md)，在发布时填写日期。
2. 运行上述测试和打包检查，检查文档链接、客户端入口、配置和归档清单。
3. 发布获准后，仅提交需要发布的文件。创建与版本号一致的 `vX.Y.Z` 标签，核对目标分支后推送提交和标签。
4. 确认 npm 账号、注册表和待发版本，使用 `npm publish` 发布并检查安装。
5. 在 GitHub Releases 选择相同标签，发布变更说明与升级注意事项。
