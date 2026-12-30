# dsh-unscoped

English | [中文](README.zh.md)

Lightweight, zero-dependency, Codex-style **workspace-less temporary sessions** (**Don't work in a workspace** / **不使用工作区**) for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (`^0.4.0-0`).

![Hero workspace dropdown with Don't work in a workspace selected](docs/screenshots/hero-picker.png)

## Overview

- **In-place workspace toggle**: Hover the New Session workspace chip's folder icon to click `⊗`, or choose `✕ Don't work in a workspace` from the dropdown.
- **Send-time `0700` directory**: Keeps the composer unlocked while drafting without creating empty folders; allocates `$DSH_HOME/unscoped-sessions/<YYYYMMDD-HHmmss>-<6hex>/` only when the first message is sent.
- **100% native sessions**: Conversations are ordinary unattached DSH sessions under **Ungrouped** — disabling or removing the plugin leaves existing sessions intact.
- **Lifecycle cleanup**: Adds permanent session-and-directory deletion on managed sessions (preserving shared Fork directories) plus a residual directory cleanup panel under **Plugins → Unscoped sessions**.

## Installation

```sh
dsh plugin --profile web add dsh-unscoped
```

Or open **Plugins → Add plugin** in DeepSeek Harness and enter `dsh-unscoped`.

## Configuration (Optional)

```yaml
- id: dsh-unscoped
  config:
    rootDir: /custom/path/to/unscoped-sessions
```

Defaults to `$DSH_HOME/unscoped-sessions` (or `~/.dsh/unscoped-sessions` when `DSH_HOME` is unset).

## License

[MIT](LICENSE)
