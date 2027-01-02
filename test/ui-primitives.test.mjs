import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { createRequire } from 'node:module'
import { buildSync } from 'esbuild'
import { Window } from 'happy-dom'
import { act, createElement, Profiler } from 'react'
import { en, zh } from '../lib/locales.js'

const root = path.resolve(new URL('..', import.meta.url).pathname)
const primitives = fs.readFileSync(path.join(root, 'src/ui-primitives.tsx'), 'utf8')
const sessionActions = fs.readFileSync(path.join(root, 'src/session-actions.tsx'), 'utf8')
const ungrouped = fs.readFileSync(path.join(root, 'src/ungrouped-menu.tsx'), 'utf8')
const settings = fs.readFileSync(path.join(root, 'src/settings-panel.tsx'), 'utf8')

const window = new Window()
Object.assign(globalThis, { window, document: window.document, IS_REACT_ACT_ENVIRONMENT: true })
const { createRoot } = await import('react-dom/client')
const { outputFiles } = buildSync({
  stdin: {
    contents: "export * from './ui-primitives.tsx'; export * from './hero-menu.tsx'; export * from './settings-panel.tsx'; export * from './session-actions.tsx'; export * from './client.tsx'",
    resolveDir: path.join(root, 'src'),
  },
  jsx: 'automatic', bundle: true, packages: 'external', platform: 'node', write: false,
})
const ui = {}
new Function('module', 'require', outputFiles[0].text)(ui, createRequire(import.meta.url))
const {
  formatBytes,
  abbreviateHome,
  HeroUnscopedWorkspaceSlot,
  UnscopedSettingsPanel,
  DeleteSessionRowButton,
  installSessionDeleteAndArchiveHooks,
} = ui.exports

async function mount(t, element) {
  const container = document.body.appendChild(document.createElement('div'))
  const app = createRoot(container)
  t.after(async () => {
    await act(() => app.unmount())
    container.remove()
  })
  await act(async () => app.render(element))
}

const find = selector => document.querySelector(selector)
const click = selector => act(async () => find(selector).click())
const press = (key, shiftKey = false) => act(() => {
  document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true }))
})
const translate = dict => (key, params) => dict[key].replace(/\{(\w+)\}/g, (_, name) => params[name])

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

test('client hides only the active sidebar carrier and removes its style on disposal', async t => {
  const sidebar = document.body.appendChild(document.createElement('div'))
  sidebar.setAttribute('data-sidebar-list-area', '')
  sidebar.innerHTML = '<div data-row-key="session:one"></div><div data-row-key="session:two"></div>'
  const [one, two] = sidebar.children
  const cleanups = []
  t.after(() => sidebar.remove())
  t.mock.method(globalThis, 'fetch', async () => ({ status: 403 }))
  let controller
  ui.exports.apply({
    effect: setup => cleanups.push(setup()),
    locale: { bind: () => translate(en), register() {} },
    slots: {
      inject: (name, setup) => { if (name === 'conversation.hero.workspace') setup() },
      register: slot => { controller = slot.inject().controller },
    },
    sessions: { list: { getSnapshot: () => ({ byId: {} }) }, binding: () => undefined },
    workspaces: { list: { getSnapshot: () => ({ items: [{ sessionIds: ['one', 'two'] }] }) } },
    uiWorkspace: { startSession() {} },
  })
  const selector = 'style[data-dsh-unscoped-carrier-style="true"]'
  const style = document.head.querySelector(selector)
  assert.equal(style.textContent, '')
  await controller.activateUnscoped('one')
  assert.equal(window.getComputedStyle(one).display, 'none')
  assert.notEqual(window.getComputedStyle(two).display, 'none')
  controller.syncActiveSession('two')
  assert.notEqual(window.getComputedStyle(one).display, 'none')
  assert.equal(window.getComputedStyle(two).display, 'none')
  await controller.selectWorkspace('ws', () => {})
  assert.equal(style.textContent, '')
  assert.notEqual(window.getComputedStyle(two).display, 'none')
  for (const cleanup of cleanups.reverse()) cleanup?.()
  assert.equal(document.head.querySelector(selector), null)
})

async function mountMainViewDelete(t, activePanelId) {
  const pending = Promise.withResolvers()
  const calls = []
  const layout = {
    panelInfo: { getSnapshot: () => ({ activePanelId }) },
    selectPanel: id => calls.push('select ' + id),
  }
  const sessions = { byId: { session1: { retainedBy: { mainView: 1 } } } }
  const snapshot = { deleteRequest: { sessionId: 'session1' } }
  await mount(t, createElement(ui.exports.SessionDeleteConfirmDialog, {
    t: translate(en),
    ctx: {
      get: key => key === 'layout' ? layout : undefined,
      sessions: { list: { getSnapshot: () => sessions } },
      uiWorkspace: {
        startSession: () => calls.push('start'),
        openSession: id => calls.push('open ' + id),
      },
    },
    statusStore: {
      subscribe: () => () => {},
      getSnapshot: () => snapshot,
      resolveSessionCwd: () => '/project',
      countSharingSessions: () => 0,
      deleteSession: id => {
        calls.push('delete ' + id)
        return pending.promise
      },
      closeDeleteSession: () => calls.push('close'),
    },
  }))

  await click('[data-modal-autofocus]')
  return { calls, pending }
}

test('deleting the mainView session preserves the plugins panel on success', async t => {
  const { calls, pending } = await mountMainViewDelete(t, 'plugins')
  assert.deepEqual(calls, ['start', 'select plugins', 'delete session1'])
  await act(async () => pending.resolve())
  assert.deepEqual(calls, ['start', 'select plugins', 'delete session1', 'close'])
})

test('failed mainView deletion restores the plugins panel after reopening the session', async t => {
  const { calls, pending } = await mountMainViewDelete(t, 'plugins')
  await act(async () => pending.reject(new Error('Deletion failed')))
  assert.deepEqual(calls, ['start', 'select plugins', 'delete session1', 'open session1', 'select plugins'])
})

test('deleting the mainView session releases and restores it without selecting a panel when none is active', async t => {
  const { calls, pending } = await mountMainViewDelete(t, null)
  assert.deepEqual(calls, ['start', 'delete session1'])
  await act(async () => pending.reject(new Error('Deletion failed')))
  assert.deepEqual(calls, ['start', 'delete session1', 'open session1'])
  assert.equal(find('[role="alert"]').textContent, 'Deletion failed')
})

test('first visible menu is anchored and Enter selects once without a directory flow', async t => {
  const anchor = document.createElement('button')
  anchor.getBoundingClientRect = () => ({ left: 420, top: 160, bottom: 190 })
  const items = Array.from({ length: 8 }, (_, i) => ({ title: 'Project ' + i, path: '/p/' + i, workspaceId: String(i) }))
  const snapshot = { unscopedActive: false }
  const picks = []
  const positions = []
  const onRender = () => {
    const menu = find('[role="menu"]')
    if (menu) positions.push([menu.style.left, menu.style.top])
  }
  await mount(t, createElement(Profiler, { id: 'menu', onRender }, createElement(HeroUnscopedWorkspaceSlot, {
    open: true, anchorRef: { current: anchor }, t: translate(en), onClose() {},
    useDirectoryFlow: select => select(false), useWorkspaces: select => select({ items }),
    controller: {
      subscribe: () => () => {}, getSnapshot: () => snapshot,
      selectWorkspace: async id => picks.push(id),
      activateUnscoped: async () => { picks.push('unscoped') },
    },
  })))
  assert.deepEqual(positions[0], ['420px', '196px'])
  assert.ok(document.activeElement.matches('.dsh-unscoped-search-input'), document.activeElement.outerHTML.slice(0, 200))
  assert.equal(find('.dsh-unscoped-list').children.length, items.length)
  assert.equal(find('.dsh-unscoped-footer').children.length, 1)
  await press('ArrowDown')
  await press('Enter')
  assert.deepEqual(picks, ['0'])
  await press('ArrowUp')
  assert.equal(find('[data-highlighted="true"]').dataset.testid, 'dsh-unscoped-menu-item')
  await press('Enter')
  assert.deepEqual(picks, ['0', 'unscoped'])

  anchor.getBoundingClientRect = () => ({ left: 420, top: window.innerHeight - 260, bottom: window.innerHeight - 230 })
  await act(() => { window.dispatchEvent(new window.Event('resize')) })
  assert.equal(find('[role="menu"]').style.maxHeight, '212px')
  anchor.getBoundingClientRect = () => ({ left: 420, top: window.innerHeight - 80, bottom: window.innerHeight - 50 })
  await act(() => { window.dispatchEvent(new window.Event('resize')) })
  assert.equal(find('[role="menu"]').style.transform, 'translateY(-100%)')
})

const archived = { dirName: 'archive-1', kind: 'archived', sessions: [{ title: 'Research' }], fileCount: 2, bytes: 1024, mtimeMs: 1700000000000 }
const orphan = { dirName: 'orphan-2', kind: 'orphan', sessions: [], fileCount: 0, bytes: 0, mtimeMs: 0 }
const status = { rootDir: '/home/test/dirs', homeDir: '/home/test', summary: { activeDirCount: 0, reclaimableBytes: 1024 }, items: [archived, orphan] }

test('settings show loading, target details, wrapped focus and partial failures after refresh', async t => {
  const pending = Promise.withResolvers()
  const statusStore = {
    fetchFullStatus: () => pending.promise,
    cleanupDirs: async names => {
      assert.deepEqual(names, ['archive-1', 'orphan-2'])
      return { deletedDirs: ['archive-1'], skippedActiveDirs: [], failures: [{ dirName: 'orphan-2', message: 'locked' }] }
    },
  }
  await mount(t, createElement(UnscopedSettingsPanel, { statusStore, t: translate(zh) }))
  assert.equal(find('[role="status"]').textContent, zh['settings.loading'])
  assert.ok(!document.body.textContent.includes(zh['settings.empty']))
  await act(async () => pending.resolve(status))
  assert.equal(find('.dsh-unscoped-settings-root code').textContent, '~/dirs')
  assert.ok(find('.dsh-unscoped-settings-row-meta').textContent.includes(new Date(archived.mtimeMs).toLocaleString()))
  await click('[data-testid="dsh-unscoped-cleanup-item"]')
  const dialog = find('[role="dialog"]')
  assert.equal(dialog.getAttribute('aria-labelledby'), dialog.querySelector('h2').id)
  assert.match(find('.dsh-unscoped-modal-target').textContent, /archive-1.*Research/)
  assert.ok(document.activeElement.matches('[data-modal-autofocus]'), document.activeElement.outerHTML.slice(0, 200))
  await press('Tab')
  assert.ok(document.activeElement.matches('.dsh-unscoped-modal-close'), document.activeElement.outerHTML.slice(0, 200))
  await press('Tab', true)
  assert.ok(document.activeElement.matches('[data-modal-autofocus]'), document.activeElement.outerHTML.slice(0, 200))
  await press('Escape')
  await click('[data-testid="dsh-unscoped-cleanup-all"]')
  assert.equal(find('.dsh-unscoped-modal-target').textContent, '共 2 个目录，关联 1 个会话，可回收 1.0 KB。')
  await click('[data-modal-autofocus]')
  assert.match(find('[role="alert"]').textContent, /已清理 1 个目录.*orphan-2: locked/)
  assert.ok(!find('[role="status"]'))
})

test('settings report cleaned and skipped active directories separately', async t => {
  const statusStore = {
    fetchFullStatus: async () => status,
    cleanupDirs: async () => ({ deletedDirs: ['archive-1'], skippedActiveDirs: ['orphan-2'], failures: [] }),
  }
  await mount(t, createElement(UnscopedSettingsPanel, { statusStore, t: translate(en) }))
  await click('[data-testid="dsh-unscoped-cleanup-all"]')
  await click('[data-modal-autofocus]')
  assert.equal(find('[role="status"]').textContent, 'Directories cleaned: 1. Active directories skipped: 1.')
  assert.ok(!find('[role="alert"]'))
})

test('settings collapse duplicate linked session titles with counts while keeping true batch total', async t => {
  const repeated = {
    dirName: '20261229-100820-93b288',
    kind: 'archived',
    sessions: [
      { sessionId: 'm1', title: 'Mnemon · Idle review', updatedAt: 1 },
      { sessionId: 'm2', title: 'Mnemon · Idle review', updatedAt: 2 },
      { sessionId: 'u1', title: '手机补贴价格调研与选购 (1)', updatedAt: 3 },
      { sessionId: 'm3', title: 'Mnemon · Idle review', updatedAt: 4 },
      { sessionId: 'b1', title: '', updatedAt: 5 },
      { sessionId: 'b2', title: '   ', updatedAt: 6 },
    ],
    fileCount: 61,
    bytes: 2 * 1024 * 1024,
    mtimeMs: 1700000000000,
  }
  const statusStore = {
    fetchFullStatus: async () => ({
      rootDir: '/home/test/unscoped-sessions',
      homeDir: '/home/test',
      summary: { activeDirCount: 1, reclaimableBytes: repeated.bytes },
      items: [repeated, orphan],
    }),
    cleanupDirs: async () => ({ deletedDirs: [], skippedActiveDirs: [], failures: [] }),
  }
  await mount(t, createElement(UnscopedSettingsPanel, { statusStore, t: translate(zh) }))
  const expectedSummary = `Mnemon · Idle review ×3, 手机补贴价格调研与选购 (1), ${zh['session.untitled']} ×2`
  assert.ok(
    find('.dsh-unscoped-settings-row-meta').textContent.startsWith(expectedSummary + ' · '),
    find('.dsh-unscoped-settings-row-meta').textContent,
  )
  await click('[data-testid="dsh-unscoped-cleanup-item"]')
  assert.equal(find('.dsh-unscoped-modal-target strong').textContent, expectedSummary)
  await press('Escape')
  // Batch confirm still reflects all 6 actual linked sessions across the 2 directories
  await click('[data-testid="dsh-unscoped-cleanup-all"]')
  assert.equal(find('.dsh-unscoped-modal-target').textContent, '共 2 个目录，关联 6 个会话，可回收 2.0 MB。')
})

test('session delete hover button and context menu hide when DSH exposes native capabilities.sessionDelete', async t => {
  let wsSnapshot = {}
  const wsListeners = new Set()
  let menuContribution = null
  const statusSnap = {
    ownerAllowed: true,
    deleteRequest: null,
    homeDir: '/Users/alice',
    rootDir: '/Users/alice/.dsh/unscoped-sessions',
    roots: ['/Users/alice/.dsh/unscoped-sessions'],
    loaded: true,
  }
  const sessionsSnap = { byId: { u1: { id: 'u1', blank: false } } }
  const statusStore = {
    subscribe: () => () => {},
    getSnapshot: () => statusSnap,
    isManagedSession: id => id === 'u1',
    requestDeleteSession() {},
  }
  const ctx = {
    sessions: { list: { subscribe: () => () => {}, getSnapshot: () => sessionsSnap } },
    workspaces: {
      list: {
        subscribe: fn => { wsListeners.add(fn); return () => wsListeners.delete(fn) },
        getSnapshot: () => wsSnapshot,
      },
    },
    locale: { bind: () => translate(zh) },
    slots: { inject() {}, register() {} },
    contextMenus: { register: entry => { menuContribution = entry; return () => {} } },
    effect: fn => fn(),
    on: () => () => {},
  }

  installSessionDeleteAndArchiveHooks(ctx, statusStore)
  assert.ok(menuContribution)
  assert.equal(menuContribution.resolve({ sessionId: 'u1' }).length, 1)

  await mount(t, createElement(DeleteSessionRowButton, { ctx, sessionId: 'u1', statusStore, t: translate(zh) }))
  assert.ok(find('[data-testid="dsh-unscoped-row-delete"]'), 'Expected legacy hover delete button on 0.4.0-rc')

  wsSnapshot = { capabilities: { sessionDelete: true } }
  await act(async () => { for (const fn of wsListeners) fn() })
  assert.equal(find('[data-testid="dsh-unscoped-row-delete"]'), null, 'Must hide hover delete button when native sessionDelete is enabled')
  assert.deepEqual(menuContribution.resolve({ sessionId: 'u1' }), [], 'Must not register duplicate context menu delete item on 0.4.1+')
})
