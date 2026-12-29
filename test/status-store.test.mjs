import assert from 'node:assert/strict'
import test from 'node:test'
import { UnscopedStatusStore } from '../lib/status-store.js'

function setup() {
  const rows = { a: { cwd: '/tmp/unscoped-sessions/a', blank: false }, b: { projectionValues: { workingDirectory: '/tmp/unscoped-sessions/a' }, origin: 'fork' }, side: { cwd: '/tmp/unscoped-sessions/a', origin: 'side' }, sub: { cwd: '/tmp/unscoped-sessions/a', origin: 'subagent' }, project: { cwd: '/repo' } }
  return { list: { getSnapshot: () => ({ byId: rows }), subscribe: () => () => {} }, rows }
}

test('refreshMeta stores both canonical and raw roots and notifies', async () => {
  const old = globalThis.fetch
  globalThis.fetch = async () => new Response(JSON.stringify({ rootDir: '/private/tmp/unscoped-sessions', rawRootDir: '/tmp/unscoped-sessions', homeDir: '/Users/alice' }), { status: 200 })
  try { const s = new UnscopedStatusStore(setup()); let n = 0; s.subscribe(() => n++); await s.refreshMeta(); assert.equal(s.getSnapshot().ownerAllowed, true); assert.equal(s.getSnapshot().homeDir, '/Users/alice'); assert.deepEqual(s.getSnapshot().roots, ['/private/tmp/unscoped-sessions', '/tmp/unscoped-sessions']); assert.equal(n, 1) } finally { globalThis.fetch = old }
})

test('403 disables owner features', async () => {
  const old = globalThis.fetch
  globalThis.fetch = async () => new Response('', { status: 403 })
  try { const s = new UnscopedStatusStore(setup()); await s.refreshMeta(); assert.deepEqual(s.getSnapshot(), { loaded: true, ownerAllowed: false, rootDir: '', homeDir: '', roots: [], deleteRequest: null }) } finally { globalThis.fetch = old }
})

test('managed and shared session checks ignore side and subagent rows', () => {
  const f = setup(); const s = new UnscopedStatusStore(f); s['snapshot'] = { loaded: true, ownerAllowed: true, rootDir: '/tmp/unscoped-sessions', roots: ['/tmp/unscoped-sessions'], deleteRequest: null }
  assert.equal(s.resolveSessionCwd('b'), '/tmp/unscoped-sessions/a'); assert.equal(s.isManagedSession('a'), true); assert.equal(s.isManagedCwd('/repo'), false); assert.equal(s.countSharingSessions('a'), 1)
})

test('request and network lifecycle methods notify and send expected requests', async () => {
  const old = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url, init })
    return new Response(JSON.stringify({ ok: true, items: [], summary: {} }), { status: 200 })
  }
  try {
    const s = new UnscopedStatusStore(setup())
    let notifications = 0
    s.subscribe(() => notifications++)
    s.requestDeleteSession('a')
    assert.equal(s.getSnapshot().deleteRequest.sessionId, 'a')
    s.closeDeleteSession()
    assert.equal(s.getSnapshot().deleteRequest, null)
    await s.deleteSession('a')
    await s.fetchFullStatus()
    await s.cleanupDirs(['a'])
    assert.equal(calls[0].url, '/dsh-unscoped/api/delete-session')
    assert.equal(JSON.parse(calls[0].init.body).sessionId, 'a')
    assert.equal(calls[1].url, '/dsh-unscoped/api/status')
    assert.equal(calls[2].url, '/dsh-unscoped/api/cleanup')
    assert.deepEqual(JSON.parse(calls[2].init.body), { dirNames: ['a'] })
    assert.equal(notifications, 2)
  } finally {
    globalThis.fetch = old
  }
})

test('network failures expose server messages', async () => {
  const old = globalThis.fetch
  globalThis.fetch = async () => new Response(JSON.stringify({ message: 'denied' }), { status: 403 })
  try {
    const s = new UnscopedStatusStore(setup())
    await assert.rejects(() => s.deleteSession('a'), /denied/)
    await assert.rejects(() => s.fetchFullStatus(), /Status request failed/)
    await assert.rejects(() => s.cleanupDirs(['a']), /denied/)
  } finally {
    globalThis.fetch = old
  }
})
