import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

const root = path.resolve(new URL('..', import.meta.url).pathname)
const primitives = fs.readFileSync(path.join(root, 'src/ui-primitives.tsx'), 'utf8')
const sessionActions = fs.readFileSync(path.join(root, 'src/session-actions.tsx'), 'utf8')
const ungrouped = fs.readFileSync(path.join(root, 'src/ungrouped-menu.tsx'), 'utf8')
const settings = fs.readFileSync(path.join(root, 'src/settings-panel.tsx'), 'utf8')

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const index = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)))
  return `${(bytes / 1024 ** index).toFixed(index ? 1 : 0)} ${units[index]}`
}

function abbreviateHome(value, home) {
  return home && value.startsWith(`${home}/`) ? `~/${value.slice(home.length + 1)}` : value
}

test('formatBytes and abbreviateHome use compact stable output', () => {
  assert.equal(formatBytes(0), '0 B')
  assert.equal(formatBytes(1024), '1.0 KB')
  assert.equal(formatBytes(1024 * 1024), '1.0 MB')
  assert.equal(abbreviateHome('/Users/alice/project', '/Users/alice'), '~/project')
  assert.equal(abbreviateHome('/Users/alice-other/project', '/Users/alice'), '/Users/alice-other/project')
})

test('UI primitives contain required focus, positioning, and token behavior', () => {
  assert.match(primitives, /--dsw-alias-state-warn-primary/)
  assert.match(primitives, /data-dsh-unscoped-label/)
  assert.match(primitives, /getBoundingClientRect\(\)/)
  assert.match(primitives, /anchorRef\?\.current\?\.focus\(\)/)
  assert.match(primitives, /event\.target === event\.currentTarget/)
  assert.match(primitives, /useId\(\)/)
  assert.doesNotMatch(primitives, /interactive-bg-primary/)
  assert.doesNotMatch(primitives, /label-on-primary/)
})

test('slot hooks bind locale and use managed lifecycle registrations', () => {
  assert.match(sessionActions, /ctx\.locale\.bind\(LOCALE_NS\)/)
  assert.match(sessionActions, /icon: \{ key: 'dsh-unscoped\.delete' \}/)
  assert.match(sessionActions, /ctx\.effect\?\./)
  assert.match(sessionActions, /toast\.archivedResidual/)
  assert.match(ungrouped, /ctx\.locale\.bind\(LOCALE_NS\)/)
  assert.match(ungrouped, /icon: \{ key: 'dsh-unscoped\.cleanup' \}/)
  assert.match(ungrouped, /subtree: true/)
  assert.match(settings, /inject: \(\) => \(\{ statusStore \}\)/)
  assert.doesNotMatch(settings, /ctx\.locale\.t/) 
})
