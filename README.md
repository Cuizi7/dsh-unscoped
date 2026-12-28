# dsh-unscoped

Lightweight, Codex-style workspace-less sessions (**不使用工作区** / **Don't work in a workspace**) for DeepSeek Harness (`^0.4.0-0`).

## Features

- **Zero extra UI clutter**: Works directly inside the New Session Hero workspace chip and dropdown—hover the folder icon to click `⊗`, or pick `✕ Don't work in a workspace` from the workspace menu.
- **Send-time materialization**: Keeps the full native DSH composer unlocked (model selection, Plan mode, permission presets, slash commands, file & image uploads) without creating empty folders while drafting.
- **Isolated per-session working directories**: When the first message is sent, allocates a dedicated `0700` directory under `$DSH_HOME/unscoped-sessions/<YYYYMMDD-HHmmss>-<6hex>/` and creates a native unattached DSH session that automatically appears under **Ungrouped** (`未分组`).
- **100% native session storage**: Stores zero parallel task manifests; all unscoped conversations remain ordinary DSH sessions even if the plugin is later disabled or removed.

## Installation

```bash
dsh plugin --profile web add /path/to/dsh-unscoped
```

Or open **Plugins → Add plugin** in DeepSeek Harness and select the package directory or packed `.tgz`.

## Configuration

Optional Cordis plugin `config`:

- `rootDir` (`string`, optional): Custom absolute directory where per-session subdirectories are created. Defaults to `$DSH_HOME/unscoped-sessions` (or `~/.dsh/unscoped-sessions` when `DSH_HOME` is unset).
