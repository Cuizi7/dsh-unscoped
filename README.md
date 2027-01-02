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

## Known Limitations

- **No extra confirmation warning for temporary directory removal (DSH `0.4.1+`)**: On DSH versions with native session deletion, `dsh-unscoped` reuses the native **Delete** action and automatically deletes exclusive temporary directories (preserving directories shared with forks). Because DSH's native confirmation dialog does not yet expose a plugin copy hook, it does not warn that the temporary directory will also be deleted; this will be added once an official hook is available.

## Changelog

- **0.2.3**: Adapted to DSH `0.4.1+` native session deletion with automatic exclusive temp-directory cleanup (preserving shared Fork directories), while staying compatible with `0.4.0-rc`.
- **0.2.2**: Collapsed duplicate linked session titles with counts (`Title ×N`) in the residual directory cleanup panel.
- **0.2.1**: Added bilingual plugin detail docs, UI preview screenshot, and marketplace metadata.
- **0.2.0**: Added permanent deletion, residual directory cleanup panel, archive reminder, and fixed first-send sync race and draft recovery.
- **0.1.0**: Initial release with Hero workspace-less toggle and send-time `0700` temp directory allocation.

See [CHANGELOG.md](CHANGELOG.md) for full details.

## License

[MIT](LICENSE)
