import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createSerialQueue, executeCleanupDirs, executeDeleteSession, executeStatusQuery } from '../lib/cleanup.js'

function fixture(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-cleanup-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const root = path.join(tmp, 'unscoped-sessions')
  const nowMs = 2_000_000
  const opts = { env: { DSH_HOME: tmp }, nowMs }
  const stored = new Map()
  const live = new Map()
  const archivedSessionIds = new Set()
  const deleted = []
  const services = {
    sessionPersistence: { async list() { return [...stored.values()] } },
    sessions: { list: () => [...live.values()], get: id => live.get(id) },
    workspaceRegistry: {
      archivedSessionIds,
      async deleteSession(id) {
        deleted.push(id)
        live.delete(id)
        stored.delete(id)
        return [id]
      },
    },
    sessionQuery: { getListMetadata: session => ({ blank: session.blank }) },
    sessionProjections: {
      getProjectionsFromCache: header => ({ values: { sessionListMetadata: { blank: header.blank } } }),
    },
  }
  const ctx = new Proxy({ get: key => services[key] }, {
    get(target, key) {
      if (!(key in target)) throw Error('uninjected ' + String(key))
      return target[key]
    },
  })
  function dir(name) {
    const cwd = path.join(root, name)
    fs.mkdirSync(cwd, { recursive: true })
    return cwd
  }
  function add(id, cwd, extra = {}) {
    const header = { id, cwd, createdAt: nowMs - 60_000, ...extra }
    stored.set(id, { header })
    return header
  }
  return {
    tmp, root, services, live, stored, archivedSessionIds, add, dir, deleted, nowMs,
    status: (metaOnly = false) => executeStatusQuery(ctx, {}, { ...opts, metaOnly }),
    cleanup: (dirNames, extra = {}) => executeCleanupDirs(ctx, {}, { dirNames, ...extra }, opts),
    remove: (sessionId, extra = {}) => executeDeleteSession(ctx, {}, { sessionId, ...extra }, opts),
  }
}

test('lifecycle queue spans asynchronous operations and recovers after rejection', async () => {
  const enqueue = createSerialQueue()
  const order = []
  const first = enqueue(async () => {
    order.push(1)
    await new Promise(setImmediate)
    order.push(2)
    throw Error('lock')
  })
  const second = enqueue(async () => { order.push(3); return 'ok' })
  await assert.rejects(first, /lock/)
  assert.equal(await second, 'ok')
  assert.deepEqual(order, [1, 2, 3])
})

test('missing root is never created and metaOnly bypasses session enumeration', async t => {
  const f = fixture(t)
  assert.equal((await f.status()).body.items.length, 0)
  assert.equal((await f.remove('missing')).status, 404)
  assert.deepEqual((await f.cleanup(['missing'])).body, {
    ok: true, deletedDirs: [], deletedSessionIds: [], skippedActiveDirs: [], failures: [],
  })
  assert.equal(fs.existsSync(f.root), false)
  f.dir('exists')
  f.services.sessionPersistence.list = () => { throw Error('scan') }
  assert.deepEqual((await f.status(true)).body, {
    ok: true, metaOnly: true, rawRootDir: f.root, rootDir: fs.realpathSync(f.root),
  })
})

test('status separates active, mixed archived, proven blank and orphan with non-following sizes', async t => {
  const f = fixture(t)
  const shared = f.dir('archived')
  f.add('a', shared, { title: 'archived A' })
  f.archivedSessionIds.add('a')
  f.add('b', shared, { blank: true })
  f.add('recent', f.dir('recent'), { blank: true, createdAt: f.nowMs - 59_999 })
  f.add('old', f.dir('blank'), { blank: true })
  f.add('busy', f.dir('busy'), { blank: false })
  f.add('root', '/outside')
  f.add('side', '/outside', { origin: 'side', parentSession: 'root' })
  f.add('sub', f.dir('nested/subdir'), { origin: 'subagent', parentSession: 'side' })
  f.live.set('running', { header: { id: 'running', cwd: f.dir('live-sub'), origin: 'side', parentSession: 'a' } })
  fs.writeFileSync(path.join(f.dir('orphan/sub'), 'file'), 'hello')
  fs.symlinkSync(f.tmp, path.join(shared, 'do-not-follow'))
  fs.utimesSync(shared, 1, 1)
  const { body } = await f.status()
  assert.deepEqual(body.summary, {
    activeDirCount: 4, archivedDirCount: 1, abandonedBlankDirCount: 1, orphanDirCount: 1, reclaimableBytes: 5,
  })
  assert.deepEqual(body.items.map(i => i.kind).sort(), ['abandoned-blank', 'archived', 'orphan'])
  const archived = body.items.at(-1)
  assert.deepEqual(archived.sessions.map(s => s.sessionId), ['a', 'b'])
  assert.equal(archived.sessions[1].blank, true)
  assert.equal(body.items.find(i => i.kind === 'orphan').fileCount, 1)
  assert.deepEqual((await f.cleanup(['nested', 'live-sub'])).body.skippedActiveDirs, ['nested', 'live-sub'])
})

test('cold cache misses require inspectable events and dispose every observation exactly once', async t => {
  const f = fixture(t)
  for (const id of ['missing', 'message', 'turn', 'empty', 'throws']) f.add(id, f.dir(id))
  assert.equal((await f.status()).body.summary.activeDirCount, 5)
  const disposed = []
  f.services.sessionQuery.observeSession = async id => {
    if (id === 'throws') throw Error('cannot open')
    const events = { message: [{ type: 'user/message' }], turn: [{ type: 'turn/start' }], empty: [] }[id]
    return { events, [Symbol.dispose]() { disposed.push(id) }, dispose() { throw Error('double dispose') } }
  }
  assert.deepEqual((await f.status()).body.items.map(i => i.dirName), ['empty'])
  assert.deepEqual(disposed.sort(), ['empty', 'message', 'missing', 'turn'])
  assert.deepEqual((await f.cleanup(['message', 'throws'])).body.skippedActiveDirs, ['message', 'throws'])
  assert.equal((await f.remove('turn', { onlyIfBlank: true })).status, 409)
  assert.deepEqual(f.deleted, [])
})

test('live headers override stored copies and unknown live blank never uses a cold cache hit', async t => {
  const f = fixture(t)
  const header = f.add('live', f.dir('old'), { blank: true })
  f.live.set('live', { header: { ...header, cwd: f.dir('new') } })
  assert.deepEqual((await f.status()).body.items.map(i => i.dirName), ['old'])
  assert.equal((await f.remove('live', { onlyIfBlank: true })).body.code, 'session-not-blank')
  f.services.agents = { turnBoundaryOf: () => ({ openTurnStartSeq: null, lastTurn: 0 }) }
  assert.equal((await f.remove('live', { onlyIfBlank: true })).body.directoryRemoved, true)
  assert.equal(fs.existsSync(header.cwd), true)
})

test('delete-session preserves nested forks and removes only the last exclusive direct directory', async t => {
  const f = fixture(t)
  const shared = f.dir('shared')
  f.add('a', shared)
  f.stored.set('b', { id: 'b', cwd: path.join(shared, 'sub') })
  assert.deepEqual((await f.remove('a')).body, {
    ok: true, deletedSessionIds: ['a'], directoryRemoved: false, reason: 'shared-cwd',
  })
  assert.ok(fs.existsSync(shared))
  assert.equal((await f.remove('b')).body.code, 'not-unscoped-session')
  f.stored.get('b').cwd = shared
  assert.equal((await f.remove('b')).body.directoryRemoved, true)
  assert.equal(fs.existsSync(shared), false)
})

test('reject invalid requests, real projects, symlinks and traversal before deleting sessions', async t => {
  const f = fixture(t)
  const real = f.dir('real')
  const link = path.join(f.root, 'link')
  fs.symlinkSync(real, link)
  for (const names of [[], ['x', '..'], ['.'], ['a/b'], ['a\\b'], ['a\0'], [1], 'dir', Array(501).fill('x')]) {
    assert.equal((await f.cleanup(names)).body.code, 'invalid-request')
  }
  assert.equal((await f.cleanup(['real'], { extra: true })).status, 400)
  for (const [id, extra] of [[' ', {}], ['s', { onlyIfBlank: 1 }], ['s', { cwd: real }]]) {
    assert.equal((await f.remove(id, extra)).body.code, 'invalid-request')
  }
  for (const cwd of [f.tmp, link, link + '/', real + '/../real']) {
    f.add('project', cwd)
    assert.equal((await f.remove('project')).body.code, 'not-unscoped-session')
  }
  assert.deepEqual(f.deleted, [])
  assert.equal((await f.status()).body.items.some(i => i.dirName === 'link'), false)
  assert.equal((await f.cleanup(['link'])).body.failures.length, 1)
  assert.ok(fs.existsSync(real))
})

test('cleanup revalidates archive status, deduplicates and removes linked sessions before disk', async t => {
  const f = fixture(t)
  const keep = f.dir('keep')
  f.add('keep', keep)
  f.archivedSessionIds.add('keep')
  assert.equal((await f.status()).body.summary.archivedDirCount, 1)
  f.archivedSessionIds.clear()
  const shared = f.dir('mixed')
  f.add('a', shared)
  f.archivedSessionIds.add('a')
  f.add('b', shared, { blank: true })
  f.add('gone', path.join(f.root, 'gone'), { blank: true })
  f.dir('orphan')
  const { body } = await f.cleanup(['keep', 'mixed', 'mixed', 'orphan', 'gone', 'absent'])
  assert.deepEqual(body, {
    ok: true, skippedActiveDirs: ['keep'], deletedDirs: ['mixed', 'orphan'],
    deletedSessionIds: ['a', 'b', 'gone'], failures: [],
  })
  assert.deepEqual(fs.readdirSync(f.root), ['keep'])
})

test('failed session deletion and new references preserve disk', async t => {
  const f = fixture(t)
  const cwd = f.dir('protected')
  f.add('a', cwd)
  f.archivedSessionIds.add('a')
  f.services.workspaceRegistry.deleteSession = async () => { throw Error('locked') }
  assert.equal((await f.remove('a')).status, 409)
  assert.equal((await f.cleanup(['protected'])).body.failures[0].message, 'locked')
  assert.ok(fs.existsSync(cwd))
  f.services.workspaceRegistry.deleteSession = async () => {
    f.add('new', cwd)
    return ['a']
  }
  assert.deepEqual((await f.cleanup(['protected'])).body.skippedActiveDirs, ['protected'])
  assert.ok(fs.existsSync(cwd))
})

test('root symlinks fail closed for status and cleanup', async t => {
  const f = fixture(t)
  fs.symlinkSync(f.tmp, f.root)
  await assert.rejects(f.status(), /root/i)
  await assert.rejects(f.cleanup(['x']), /root/i)
})
