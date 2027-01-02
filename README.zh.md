# dsh-unscoped（无工作区会话）

[English](README.md) | 中文

轻量、零依赖、对齐 Codex 交互体验的 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH `^0.4.0-0`）**无工作区临时会话**插件。

![新会话页工作区下拉菜单选中「不使用工作区」](docs/screenshots/hero-picker.png)

## 简介

- **原位切换，无额外入口**：悬停新会话工作区胶囊左侧图标点击 `⊗`，或在下拉菜单选择 `✕ 不使用工作区`。
- **发消息时才建目录**：草稿期保留完整原生输入框且不产生空目录，发送首条消息时按需创建 `$DSH_HOME/unscoped-sessions/<YYYYMMDD-HHmmss>-<6hex>/`（`0700`）。
- **100% 原生会话**：会话自动归入侧栏 **未分组**，停用或卸载插件后所有历史会话依然作为原生会话正常保留。
- **配套清理**：支持托管会话连同临时目录永久删除（自动保护 Fork 共享目录），并在 **插件 → 无工作区会话** 中提供残留目录扫描与一键清理。

## 安装

```sh
dsh plugin --profile web add dsh-unscoped
```

或在 Web 界面打开 **插件 → 添加插件**，输入 `dsh-unscoped`。

## 可选配置

```yaml
- id: dsh-unscoped
  config:
    rootDir: /custom/path/to/unscoped-sessions
```

默认存放在 `$DSH_HOME/unscoped-sessions`（未设置 `DSH_HOME` 时为 `~/.dsh/unscoped-sessions`）。

## 已知问题

- **DSH `0.4.1+` 删除会话时未针对临时目录删除做二次提醒**：在支持原生删除的 DSH 版本上，本插件复用原生 **删除** 并在删会话后自动清理独占临时目录（Fork 共享目录自动保留）。因原生确认弹窗暂未开放插件文案扩展点，确认框暂不会提醒临时目录将一并删除，待官方开放扩展点后补充。

## 更新日志

- **0.2.3**：适配 DSH `0.4.1+` 原生会话删除，复用原生入口并自动清理独占临时目录（保留 Fork 共享目录），向下兼容 `0.4.0-rc`。
- **0.2.2**：残留目录面板折叠同名关联会话并显示计数（`标题 ×N`）。
- **0.2.1**：补齐中英文插件详情页与界面截图，完善开源与市场元信息。
- **0.2.0**：新增永久删除与残留目录清理面板、归档残留提醒，并修复首次发送竞态与草稿恢复问题。
- **0.1.0**：首个版本，支持新会话页切换「不使用工作区」与发送时按需创建 `0700` 临时目录。

完整记录见 [CHANGELOG.md](CHANGELOG.md)。

## 开源协议

[MIT](LICENSE)
