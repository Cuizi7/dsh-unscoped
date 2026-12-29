import assert from 'node:assert/strict'
import test from 'node:test'
import { UnscopedStatusStore } from '../lib/status-store.js'

function setup() {
  const rows = { a: { cwd: '/tmp/unscoped-sessions/a', blank: false }, b: { projectionValues: { workingDirectory: '/tmp/unscoped-sessions/a' }, origin: 'fork' }, side: { cwd: '/tmp/unscoped-sessions/a', origin: 'side' }, sub: { cwd: '/tmp/unscoped-sessions/a', origin: 'subagent' }, project: { cwd: '/repo' } }
  return { list: { getSnapshot: () => ({ byId: rows }), subscribe: () => () => {} }, rows }
}

test('refreshMeta stores both canonical and raw roots and notifies', async () => {
  const old = globalThis.fetch
  globalThis.fetch = async () => new Response(JSON.stringify({ rootDir: '/private/tmp/unscoped-sessions', rawRootDir: '/tmp/unscoped-sessions' }), { status: 200 })
  try { const s = new UnscopedStatusStore(setup()); let n = 0; s.subscribe(() => n++); await s.refreshMeta(); assert.equal(s.getSnapshot().ownerAllowed, true); assert.deepEqual(s.getSnapshot().roots, ['/private/tmp/unscoped-sessions', '/tmp/unscoped-sessions']); assert.equal(n, 1) } finally { globalThis.fetch = old }
})

test('403 disables owner features', async () => {
  const old = globalThis.fetch
  globalThis.fetch = async () => new Response('', { status: 403 })
  try { const s = new UnscopedStatusStore(setup()); await s.refreshMeta(); assert.deepEqual(s.getSnapshot(), { loaded: true, ownerAllowed: false, rootDir: '', roots: [], deleteRequest: null }) } finally { globalThis.fetch = old }
})

test('managed and shared session checks ignore side and subagent rows', () => {
  const f = setup(); const s = new UnscopedStatusStore(f); s['snapshot'] = { loaded: true, ownerAllowed: true, rootDir: '/tmp/unscoped-sessions', roots: ['/tmp/unscoped-sessions'], deleteRequest: null }
  assert.equal(s.resolveSessionCwd('b'), '/tmp/unscoped-sessions/a'); assert.equal(s.isManagedSession('a'), true); assert.equal(s.isManagedCwd('/repo'), false); assert.equal(s.countSharingSessions('a'), 1)
})
