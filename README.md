# dsh-unscoped

English | [中文](README.zh.md)

Lightweight, zero-dependency, Codex-style **workspace-less temporary sessions** (**不使用工作区** / **Don't work in a workspace**) for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (`^0.4.0-0`) — giving throwaway questions, quick scripts, and scratch experiments an isolated `0700` working directory on first send without cluttering your real project workspaces.

## Screenshots

### 1. Codex-Style Hero Workspace Picker (`Don't work in a workspace`)

![Hero workspace dropdown with Don't work in a workspace selected and an unlocked composer](docs/screenshots/hero-picker.png)

### 2. Native `Ungrouped` Sessions & Permanent Deletion

![Active workspace-less session under Ungrouped with permanent session-and-directory deletion in the context menu](docs/screenshots/ungrouped-session.png)

### 3. Residual Directory Scanner & Cleanup (`Plugins → Unscoped sessions`)

![Plugin settings panel scanning archived and orphan unscoped directories for one-click cleanup](docs/screenshots/cleanup-settings.png)

## Why This Plugin

DeepSeek Harness ties new conversations to a selected workspace directory by default. When you just want to ask a quick question, test a one-off script, or inspect a scratch file, creating or picking a permanent project folder gets in the way:

- **Zero extra sidebar clutter**: Enhances the existing New Session Hero workspace chip directly — hover the leading folder icon to click `⊗`, or open the dropdown and choose `✕ Don't work in a workspace`. While drafting, no provisional `New session` row is shown under any project workspace.
- **Send-time `0700` materialization**: Keeps the full native DSH composer unlocked while drafting (model selector, Plan mode, sandbox presets, slash commands, file and image attachments) without creating empty folders on disk until you actually send the first message.
- **100% native DSH sessions (zero lock-in)**: Materialized sessions are ordinary unattached DSH conversations grouped automatically under **Ungrouped** (`未分组`). No parallel task database is maintained — if you later disable or uninstall `dsh-unscoped`, every existing conversation continues to work natively.
- **Full lifecycle & disk hygiene**: Includes one-step permanent deletion (session + its private folder), archive residual notices, Fork shared-directory protection, and a built-in residual directory scanner in plugin settings.

## Features

| Capability | Behavior |
| --- | --- |
| **Hero workspace chip & menu** | Hover the Hero workspace chip's folder icon to click `⊗`, or open the searchable workspace dropdown to pick a workspace, click `+ Add workspace…` (opens the directory browser directly in one step), or choose `✕ Don't work in a workspace`. |
| **Send-time directory allocation** | On first prompt send, allocates `$DSH_HOME/unscoped-sessions/<YYYYMMDD-HHmmss>-<6hex>/` (`0700`), restages uploaded attachments, synchronizes with `sessions.list` before retaining, and reuses an uncommitted blank session on retry if a network hiccup interrupts the first send. |
| **Permanent session deletion** | Hover any managed session under **Ungrouped** to click the trash button (next to Archive), or open its context / `...` menu and choose **Delete session** to permanently remove both the DSH session record and its private directory after confirmation. |
| **Archive warning & residual cleanup** | Archiving a managed session warns that its temporary directory remains on disk. Open **Plugins → Unscoped sessions** (or right-click **Ungrouped → Clean up residual directories…**) to inspect and clean **Archived**, **Abandoned blank**, and **Orphan** directories while active directories stay protected. |

## Installation

### Via CLI

```sh
dsh plugin --profile web add dsh-unscoped
```

### Via DSH Web UI

Open **Plugins → Add plugin** and enter `dsh-unscoped` (or install from a configured plugin market index).

## Configuration (Optional)

In your profile `cordis.patch.yml`:

```yaml
- id: dsh-unscoped
  config:
    rootDir: /custom/path/to/unscoped-sessions
```

- `rootDir` (`string`, optional): Absolute path where per-session subdirectories are allocated. Defaults to `$DSH_HOME/unscoped-sessions` (or `~/.dsh/unscoped-sessions` when `DSH_HOME` is unset).

## Security & Data Safety Boundary

- **Owner-only Host routes**: Every `/dsh-unscoped/api/{status,materialize,delete-session,cleanup}` endpoint explicitly calls `webServer.authenticateRequest(req)` and requires `principal.kind === 'owner'` (`401`/`403` otherwise), enforces bounded JSON bodies (`413`/`415`), and sets `Cache-Control: no-store`.
- **Strict directory confinement**: Rejects symlinked root directories via `lstat`, verifies canonical `realpath` containment under `rootDir` for direct `<YYYYMMDD-HHmmss>-<6hex>` children only, and never touches real user project workspaces.
- **Shared Fork & cold-session safety**: If a session was forked and still shares its working directory with another live or archived session, deleting one session preserves the shared directory on disk. Cold blank-session checks inspect actual event streams fail-closed before authorizing automatic blank cleanup, and all mutating routes share a single FIFO queue.

## Development

```sh
npm ci
npm run check
```

## License

[MIT](LICENSE)
