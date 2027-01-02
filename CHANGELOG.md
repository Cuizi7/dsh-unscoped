# Changelog

All notable changes to `dsh-unscoped` are documented in this file.

## [0.2.3] - 2027-01-02

### Changed
- Adapted to DSH `0.4.1+` native permanent session deletion (`capabilities.sessionDelete` / `workspaceRegistry.canDeleteSessions`): reuses DSH's native Delete menu item (hiding the plugin's duplicate menu item and hover trash button on `0.4.1+`) while keeping full backward compatibility with DSH `0.4.0-rc`.
- Added Host `workspace/session-stop` prefetch and `workspace/session-deleted` auto-cleanup hooks to automatically remove exclusive `$DSH_HOME/unscoped-sessions/<dir>` directories after native deletion while preserving directories shared by forked sessions.
- Used native `workspaceRegistry.deleteSession(id, { precondition })` on `0.4.1+` inside explicit cleanup and abandoned-blank routes, avoiding legacy Cordis lease teardown and closing TOCTOU recheck races.
- Documented known limitations and a concise changelog section in `README.md` and `README.zh.md`.

### Fixed
- Cached active ungrouped session state in `UnscopedDraftController` so deleting the currently open ungrouped session reliably recovers an editable unscoped draft even if `sessions.list` removes the row before `mainView` clears.

## [0.2.2] - 2026-12-31

### Changed
- Collapsed duplicate linked session titles in the residual directory cleanup panel and single-directory confirmation dialog (`Title ×N`) while preserving the true total session count in batch cleanup summaries.

## [0.2.1] - 2026-12-30

### Added
- Localized plugin detail documents (`README.md` / `README.zh.md`) wired via `locale/{en,zh}.json` `meta.detail`, with a real UI preview screenshot (`docs/screenshots/hero-picker.png`) packaged for offline viewing in DSH Plugin Manager.
- Open-source package metadata (`author`, `keywords` for DSH plugin market discovery) and GitHub Actions CI workflow verifying Node 22 & 24 (`npm ci && npm run check`).

## [0.2.0] - 2026-12-29

### Added
- Permanent deletion for managed unscoped sessions from both the sidebar hover action bar and session context / `...` menus, releasing live `agentLoop` leases (`Symbol.for('cordis.original')`) and `mainView` retention cleanly while preserving shared Fork directories and active global panels.
- Residual directory scanner and batch/single cleanup panel in **Plugins → Unscoped sessions** (plus a quick-jump action on the **Ungrouped** sidebar header) covering archived session directories, proven abandoned blank sessions, and unreferenced orphan directories.
- Archive notice reminding users when archiving a managed unscoped session leaves its temporary working directory on disk.
- Direct one-step folder chooser invocation (`directory.browser` slot) from `+ Add workspace…` in the Hero workspace menu.

### Fixed
- Eliminated the HTTP `materialize` vs. WebSocket `sessions.list` synchronization race that could silently drop the first send on mobile or high-latency connections (`sessions.retain: unknown session`), adding bounded catalog wait, explicit error notification, and retry session reuse.
- Hid the borrowed workspace carrier's provisional `New session` row in the sidebar while `Don't work in a workspace` is active.
- Ensured Hero draft carriers are always workspace-backed, non-archived blank sessions and automatically recovered an editable unscoped draft after archiving the active `Ungrouped` session so clicking the composer never unexpectedly pops open the workspace menu.
- Serialized all mutating Host lifecycle routes (`materialize`, `delete-session`, `cleanup`) through a shared FIFO queue with fail-closed cold blank-session verification and `lstat` root symlink checks.

## [0.1.0] - 2026-12-28

### Added
- Codex-style workspace-less session drafting on the New Session Hero workspace chip (`⊗` hover detach button and searchable workspace dropdown with `✕ Don't work in a workspace`).
- Send-time `0700` per-session directory allocation under `$DSH_HOME/unscoped-sessions/<YYYYMMDD-HHmmss>-<6hex>/` with draft model, mode, permission, and attachment handoff into native `Ungrouped` DSH sessions.
- Owner-authenticated Host HTTP endpoint, English and Chinese localization (`locale/en.json`, `locale/zh.json`), and original SVG icon.
