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
    tmp, root, ctx, services, live, stored, archivedSessionIds, add, dir, deleted, nowMs,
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
    ok: true, metaOnly: true, rawRootDir: f.root, rootDir: fs.realpathSync(f.root), homeDir: os.homedir(),
  })
})

test('metaOnly canonicalizes a missing root through a symlinked DSH_HOME', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-cleanup-canonical-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const realHome = path.join(tmp, 'real-home')
  const linkHome = path.join(tmp, 'linked-home')
  fs.mkdirSync(realHome, { recursive: true })
  fs.symlinkSync(realHome, linkHome, 'dir')
  const services = { sessionPersistence: { async list() { return [] } } }
  const ctx = { get: (key) => services[key] }
  const result = await executeStatusQuery(ctx, undefined, { env: { DSH_HOME: linkHome }, metaOnly: true })
  assert.equal(result.body.rawRootDir, path.join(linkHome, 'unscoped-sessions'))
  assert.equal(result.body.rootDir, path.join(await fs.promises.realpath(realHome), 'unscoped-sessions'))
})

test('status separates active, mixed archived, proven blank and orphan with non-following sizes', async t => {
  const f = fixture(t)
  f.services.sessionQuery.observeSession = async id => ({ events: ['b', 'old'].includes(id) ? [] : undefined })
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
  f.add('other-archived', '/outside')
  f.archivedSessionIds.add('other-archived')
  f.live.set('running', { header: { id: 'running', cwd: f.dir('live-sub'), origin: 'side', parentSession: 'other-archived' } })
  fs.writeFileSync(path.join(f.dir('orphan/sub'), 'file'), 'hello')
  fs.symlinkSync(f.tmp, path.join(shared, 'do-not-follow'))
  fs.utimesSync(shared, 1, 1)
  const { body } = await f.status()
  assert.equal(body.homeDir, os.homedir())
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

test('a cached blank flag cannot authorize cold deletion without observation', async t => {
  const f = fixture(t)
  const cwd = f.dir('cached')
  f.add('cached', cwd, { blank: true })
  assert.deepEqual((await f.status()).body.items, [])
  assert.deepEqual((await f.cleanup(['cached'])).body.skippedActiveDirs, ['cached'])
  assert.equal((await f.remove('cached', { onlyIfBlank: true })).status, 409)
  assert.deepEqual(f.deleted, [])
  assert.ok(fs.existsSync(cwd))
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

test('delete-session releases live agent leases before registry deletion and emits cold removal', async t => {
  const f = fixture(t)
  const liveCwd = f.dir('live')
  const liveHeader = f.add('live', liveCwd)
  let disposed = false
  let attached = true
  const agent = {
    session: { header: liveHeader },
    cancel() {},
    scope: { async dispose() { disposed = true; attached = false; f.live.delete('live') } },
  }
  f.services.agents = { list: () => attached ? [agent] : [], get: id => id === 'live' && attached ? agent : undefined }
  const removed = []
  f.ctx.emit = (event, id) => removed.push([event, id])
  f.services.workspaceRegistry.deleteSession = async id => {
    assert.equal(disposed, true)
    f.live.delete(id)
    f.stored.delete(id)
    return [id]
  }
  assert.equal((await f.remove('live')).body.directoryRemoved, true)
  const coldCwd = f.dir('cold-delete')
  f.add('cold-delete', coldCwd)
  f.services.agents.get = () => undefined
  f.services.workspaceRegistry.deleteSession = async id => {
    f.stored.delete(id)
    return [id]
  }
  assert.equal((await f.remove('cold-delete')).body.directoryRemoved, true)
  assert.deepEqual(removed, [['api-session/removed', 'cold-delete']])
})

test('delete-session invokes Cordis agentLoop.lifecycle disposer rather than awaiting its wrapper', async t => {
  const f = fixture(t)
  const cwd = f.dir('cordis-live')
  const header = f.add('cordis-live', cwd)
  let attached = true
  let closed = false
  const agent = { session: { header }, cancel() {} }
  const lifecycle = () => {
    closed = true
    attached = false
    f.live.delete('cordis-live')
  }
  lifecycle.then = () => { throw Error('wrapper must be called') }
  lifecycle[Symbol.for('cordis.effect')] = { label: 'agentLoop.lifecycle(cordis-live)' }
  f.services.agents = {
    list: () => attached ? [agent] : [],
    get: (id) => id === 'cordis-live' && attached ? agent : undefined,
  }
  const realOwnerCtx = { fiber: { _disposables: [lifecycle] } }
  const realSessionController = { ctx: realOwnerCtx }
  f.services.sessionController = new Proxy(realSessionController, {
    get(target, property, receiver) {
      if (property === Symbol.for('cordis.original')) return target
      if (property === 'ctx') return f.ctx
      return Reflect.get(target, property, receiver)
    },
  })
  const realAgentLoop = { ctx: realOwnerCtx, runtime: { ctx: realOwnerCtx } }
  f.services.agentLoop = new Proxy(realAgentLoop, {
    get(target, property, receiver) {
      if (property === Symbol.for('cordis.original')) return target
      if (property === 'ctx') return f.ctx
      return Reflect.get(target, property, receiver)
    },
  })
  f.services.workspaceRegistry.deleteSession = async id => {
    assert.equal(closed, true)
    f.stored.delete(id)
    return [id]
  }
  assert.equal((await f.remove('cordis-live')).body.directoryRemoved, true)
})

test('a Cordis wrapper also exposed as the agent scope disposer runs only once', async t => {
  const f = fixture(t)
  const header = f.add('live', f.dir('live'))
  let calls = 0
  const dispose = () => { calls++ }
  dispose[Symbol.for('cordis.effect')] = { label: 'agentLoop.scope(live)' }
  const agent = { session: { header }, scope: { dispose } }
  f.services.agents = { get: () => agent }
  f.services.agentLoop = { ctx: { fiber: { _disposables: [dispose] } } }
  assert.equal((await f.remove('live')).status, 200)
  assert.equal(calls, 1)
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
  f.services.sessionQuery.observeSession = async id => ({ events: id === 'keep' ? [{ type: 'turn/start' }] : [] })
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

test('cleanup rechecks siblings after each deletion when archive or blank state changes', async t => {
  for (const change of ['unarchive', 'turn']) {
    const f = fixture(t)
    f.services.sessionQuery.observeSession = async () => ({ events: [] })
    const cwd = f.dir('shared')
    f.add('first', cwd)
    f.archivedSessionIds.add('first')
    const next = f.add('next', cwd, { blank: change === 'turn' })
    if (change === 'unarchive') f.archivedSessionIds.add('next')
    const remove = f.services.workspaceRegistry.deleteSession
    f.services.workspaceRegistry.deleteSession = async id => {
      const ids = await remove(id)
      f.archivedSessionIds.delete('next')
      next.blank = false
      return ids
    }
    const { body } = await f.cleanup(['shared'])
    assert.deepEqual(body.deletedSessionIds, ['first'])
    assert.deepEqual(body.skippedActiveDirs, ['shared'])
    assert.ok(fs.existsSync(cwd))
  }
})

test('cleanup protects archived roots from cascading deletion of live descendants in other directories', async t => {
  const f = fixture(t)
  const cwd = f.dir('parent')
  f.add('root', cwd)
  f.archivedSessionIds.add('root')
  f.add('child', '/elsewhere', { origin: 'subagent', parentSession: 'root' })
  f.live.set('side', { header: { id: 'side', cwd: f.dir('side'), origin: 'side', parentSession: 'child' } })
  assert.equal((await f.status()).body.summary.activeDirCount, 2)
  assert.deepEqual((await f.cleanup(['parent'])).body.skippedActiveDirs, ['parent'])
  assert.deepEqual(f.deleted, [])
  assert.ok(fs.existsSync(cwd))
})

test('POSIX trailing backslashes cannot redirect session deletion to a different directory', { skip: path.sep !== '/' }, async t => {
  const f = fixture(t)
  const real = f.dir('real')
  f.add('invalid', real + '\\')
  assert.equal((await f.remove('invalid')).body.code, 'not-unscoped-session')
  assert.deepEqual(f.deleted, [])
  assert.ok(fs.existsSync(real))
})

test('alternate spellings and symlink aliases of an active cwd cannot make its real directory an orphan', async t => {
  const f = fixture(t)
  const cwd = f.dir('actual')
  const alias = path.join(f.root, 'alias')
  fs.symlinkSync(cwd, alias)
  f.add('active', alias, { blank: false })
  assert.equal((await f.status()).body.summary.activeDirCount, 1)
  assert.deepEqual((await f.cleanup(['actual'])).body.skippedActiveDirs, ['actual'])
  assert.ok(fs.existsSync(cwd))
  if (fs.existsSync(cwd.toUpperCase())) {
    f.stored.clear()
    f.add('case', path.join(f.root, 'ACTUAL'), { blank: false })
    assert.deepEqual((await f.cleanup(['actual'])).body.skippedActiveDirs, ['actual'])
    assert.ok(fs.existsSync(cwd))
  }
})

test('status limits recursive stats to ten thousand entries per residual directory', async t => {
  const f = fixture(t)
  const dir = f.dir('large')
  const first = path.join(dir, 'first')
  fs.writeFileSync(first, 'x')
  for (let i = 0; i < 10_000; i++) fs.linkSync(first, path.join(dir, String(i)))
  const [item] = (await f.status()).body.items
  assert.equal(item.fileCount, 10_000)
  assert.equal(item.truncated, true)
  assert.equal(item.bytes, 10_000)
})

test('linked session titles and activity timestamps come from DSH live and cold projections', async t => {
  const f = fixture(t)
  const cwd = f.dir('archived')
  f.add('cold', cwd)
  f.live.set('live', { header: { id: 'live', cwd, createdAt: f.nowMs - 100 } })
  f.archivedSessionIds.add('cold')
  f.archivedSessionIds.add('live')
  f.services.sessionProjections = {
    getProjectionsFromCache: () => ({ values: { title: 'Saved', sessionListMetadata: { lastPromptAt: f.nowMs - 50 } } }),
    getProjections: () => ({ values: { title: 'Open', sessionListMetadata: { lastPromptAt: f.nowMs } } }),
  }
  assert.deepEqual((await f.status()).body.items[0].sessions, [
    { sessionId: 'cold', title: 'Saved', updatedAt: f.nowMs - 50 },
    { sessionId: 'live', title: 'Open', updatedAt: f.nowMs },
  ])
})

test('projection errors do not hide a residual proven by a complete observation', async t => {
  const f = fixture(t)
  f.add('empty', f.dir('empty'))
  f.services.sessionProjections.getProjectionsFromCache = () => { throw Error('projection unavailable') }
  f.services.sessionQuery.observeSession = async () => ({ events: [] })
  assert.equal((await f.status()).body.items[0].sessions[0].title, '')
})

test('archive changes during cold observation protect the directory before the first deletion', async t => {
  const f = fixture(t)
  const cwd = f.dir('shared')
  f.add('a', cwd)
  f.archivedSessionIds.add('a')
  f.add('b', cwd)
  f.services.sessionQuery.observeSession = async () => {
    f.archivedSessionIds.delete('a')
    return { events: [] }
  }
  assert.deepEqual((await f.cleanup(['shared'])).body.skippedActiveDirs, ['shared'])
  assert.deepEqual(f.deleted, [])
  assert.ok(fs.existsSync(cwd))
})

test('a first turn during cold sibling observation protects the previously blank root', async t => {
  const f = fixture(t)
  const cwd = f.dir('shared')
  const header = f.add('a', cwd)
  f.live.set('a', { header, blank: true })
  f.add('b', cwd)
  f.services.sessionQuery.observeSession = async () => {
    f.live.get('a').blank = false
    return { events: [] }
  }
  assert.deepEqual((await f.cleanup(['shared'])).body.skippedActiveDirs, ['shared'])
  assert.deepEqual(f.deleted, [])
  assert.ok(fs.existsSync(cwd))
})
