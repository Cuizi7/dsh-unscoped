import assert from 'node:assert/strict'
import test from 'node:test'
import { UnscopedDraftController } from '../lib/draft-state.js'
import { zh } from '../lib/locales.js'

function createFakeClientEnv() {
  const sessionMap = new Map()
  const sessionListById = {}
  const sessionIds = []
  let activeMainSessionId
  const openedSessions = []
  const openedWorkspaces = []
  const startSessionCalls = []
  const fetchCalls = []

  function makeClientSession(id, opts = {}) {
    const projections = {
      modelSelection: opts.modelSelection ?? {
        lastUsed: null,
        next: { provider: 'deepseek', model: 'deepseek-chat' },
      },
      plan: opts.plan ?? { active: false, pending: false },
      permissions: opts.permissions ?? { currentValue: 'workspace-write' },
      agentPreset: opts.agentPreset ?? 'standard',
    }
    let blank = opts.blank ?? true
    let subSeq = 0
    const activeEchoes = new Map()
    const promptCalls = []

    const session = {
      sessionId: id,
      promptCalls,
      activeEchoes,
      projections: {
        faceOf(key) {
          return {
            getSnapshot() {
              return projections[key]
            },
          }
        },
      },
      setProjection(key, val) {
        projections[key] = val
      },
      getSnapshot() {
        return { blank }
      },
      setBlank(next) {
        blank = next
      },
      beginSubmission(input) {
        const requestId = `${id}-req-${++subSeq}`
        activeEchoes.set(requestId, { ...input, abandoned: false, accepted: false })
        return {
          requestId,
          abandon() {
            const entry = activeEchoes.get(requestId)
            if (entry) entry.abandoned = true
          },
        }
      },
      async prompt(content, mode, signal, requestId) {
        promptCalls.push({ content, mode, requestId })
        if (opts.failPrompt) {
          if (requestId && activeEchoes.has(requestId)) {
            activeEchoes.get(requestId).abandoned = true
          }
          return { ok: false, error: { code: 'gateway/internal', message: 'target failed' } }
        }
        blank = false
        if (requestId && activeEchoes.has(requestId)) {
          const entry = activeEchoes.get(requestId)
          entry.accepted = true
          entry.onAccept?.()
        }
        return { ok: true, value: { accepted: true } }
      },
    }

    sessionMap.set(id, { session })
    sessionListById[id] = { id, sessionId: id, blank, cwd: opts.cwd ?? '/ws/a' }
    if (!sessionIds.includes(id)) sessionIds.push(id)
    return session
  }

  const workspacesSnapshot = {
    phase: 'ready',
    items: [
      { workspaceId: 'ws-1', sessionIds: ['carrier-1'] },
      { workspaceId: 'ws-2', sessionIds: ['carrier-2'] },
    ],
  }

  const sessions = {
    list: {
      getSnapshot() {
        return { ids: [...sessionIds], byId: { ...sessionListById } }
      },
    },
    binding(id) {
      return sessionMap.get(id)
    },
    retain(id) {
      let binding = sessionMap.get(id)
      if (!binding) {
        makeClientSession(id, { blank: true, cwd: '/dsh/unscoped-sessions/new' })
        binding = sessionMap.get(id)
      }
      return {
        sessionId: id,
        binding,
        ready: Promise.resolve(binding),
        release() {},
      }
    },
  }

  const workspaces = {
    list: {
      getSnapshot() {
        return workspacesSnapshot
      },
    },
  }

  const uiWorkspace = {
    openSession(target) {
      activeMainSessionId = target
      openedSessions.push(target)
    },
    async openWorkspace(workspaceId, beforeOpen) {
      openedWorkspaces.push(workspaceId)
      const ws = workspacesSnapshot.items.find((w) => w.workspaceId === workspaceId)
      const sid = ws?.sessionIds[0]
      if (sid) {
        beforeOpen?.(sid)
        activeMainSessionId = sid
      }
    },
    startSession(workspaceId, options) {
      startSessionCalls.push({ workspaceId, options })
      const targetWs = workspaceId ?? workspacesSnapshot.items[0]?.workspaceId
      const sid = workspacesSnapshot.items.find((w) => w.workspaceId === targetWs)?.sessionIds[0]
      if (sid) activeMainSessionId = sid
    },
  }

  let nextFetchHandler = async (_url, init) => {
    const req = JSON.parse(init.body)
    if (req.mode === 'restore') {
      return {
        ok: true,
        status: 200,
        async json() {
          return { ok: true, mode: 'restore' }
        },
      }
    }
    makeClientSession('unscoped-target-1', {
      blank: true,
      cwd: '/tmp/dsh/unscoped-sessions/20261228-160000-abcdef',
    })
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          ok: true,
          mode: 'materialize',
          sessionId: 'unscoped-target-1',
          cwd: '/tmp/dsh/unscoped-sessions/20261228-160000-abcdef',
          receiptMap: { 'old-rcpt-1': 'new-rcpt-1' },
        }
      },
    }
  }

  const fetchImpl = async (url, init) => {
    fetchCalls.push({ url, body: init?.body ? JSON.parse(init.body) : null })
    return nextFetchHandler(url, init)
  }

  return {
    sessions,
    workspaces,
    workspacesSnapshot,
    uiWorkspace,
    fetchImpl,
    fetchCalls,
    openedSessions,
    openedWorkspaces,
    startSessionCalls,
    makeClientSession,
    getActiveMainSessionId: () => activeMainSessionId,
    setActiveMainSessionId: (id) => {
      activeMainSessionId = id
    },
    setFetchHandler: (fn) => {
      nextFetchHandler = fn
    },
  }
}

for (const kind of ['ungrouped', 'archived']) {
  test(`activateUnscoped replaces a blank ${kind} session with a live workspace carrier`, async () => {
    const env = createFakeClientEnv()
    env.makeClientSession('carrier-1')
    const blank = env.makeClientSession('blank')
    if (kind === 'archived') {
      env.workspacesSnapshot.items[0].sessionIds.push('blank')
      env.workspacesSnapshot.archivedSessionIds = ['blank']
    }
    const ctrl = new UnscopedDraftController(env)
    ctrl.syncActiveSession(blank.sessionId)
    await ctrl.activateUnscoped(blank.sessionId)
    assert.deepEqual(env.openedWorkspaces, ['ws-1'])
    assert.equal(env.getActiveMainSessionId(), 'carrier-1')
    assert.equal(ctrl.getSnapshot().carrierSessionId, 'carrier-1')
    ctrl.dispose()
  })
}

test('clearing an archived active Ungrouped session reopens an editable unscoped draft', async () => {
  const env = createFakeClientEnv()
  env.makeClientSession('carrier-1')
  env.makeClientSession('chat', { blank: false })
  const panels = []
  const ctrl = new UnscopedDraftController({
    ...env, getActivePanelId: () => null, selectPanel: id => panels.push(id),
  })
  ctrl.syncActiveSession('chat')
  env.workspacesSnapshot.archivedSessionIds = ['chat']
  ctrl.syncActiveSession(undefined)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(panels, [])
  assert.deepEqual(env.openedWorkspaces, ['ws-1'])
  assert.equal(env.getActiveMainSessionId(), 'carrier-1')
  assert.equal(ctrl.getSnapshot().unscopedActive, true)
  assert.equal(ctrl.getSnapshot().carrierSessionId, 'carrier-1')
  ctrl.dispose()
})

test('background archive recovery restores Plugins after opening the unscoped carrier', async () => {
  const env = createFakeClientEnv()
  env.makeClientSession('carrier-1')
  env.makeClientSession('chat', { blank: false })
  let activePanelId = 'plugins'
  const openWorkspace = env.uiWorkspace.openWorkspace
  env.uiWorkspace.openWorkspace = async (...args) => {
    await openWorkspace(...args)
    activePanelId = null
  }
  const ctrl = new UnscopedDraftController({
    ...env,
    getActivePanelId: () => activePanelId,
    selectPanel: id => { activePanelId = id },
  })
  ctrl.syncActiveSession('chat')
  env.workspacesSnapshot.archivedSessionIds = ['chat']
  ctrl.syncActiveSession(undefined)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(env.getActiveMainSessionId(), 'carrier-1')
  assert.equal(ctrl.getSnapshot().unscopedActive, true)
  assert.equal(ctrl.getSnapshot().carrierSessionId, 'carrier-1')
  assert.equal(activePanelId, 'plugins')
  ctrl.dispose()
})

test('failed archive recovery does not turn the next ordinary workspace draft unscoped', async () => {
  const env = createFakeClientEnv()
  env.makeClientSession('chat', { blank: false })
  env.makeClientSession('carrier-1')
  env.uiWorkspace.openWorkspace = async () => { throw new Error('create failed') }
  const ctrl = new UnscopedDraftController(env)
  ctrl.syncActiveSession('chat')
  ctrl.syncActiveSession(undefined)
  await new Promise(resolve => setImmediate(resolve))
  ctrl.syncActiveSession('carrier-1')
  assert.equal(ctrl.getSnapshot().unscopedActive, false)
  ctrl.dispose()
})

test('an active unscoped draft replaces a detached blank and exits if all workspaces disappear', async () => {
  const env = createFakeClientEnv()
  env.makeClientSession('carrier-1')
  env.makeClientSession('carrier-2')
  env.makeClientSession('detached')
  const ctrl = new UnscopedDraftController(env)
  await ctrl.activateUnscoped('carrier-2')
  ctrl.syncActiveSession('detached')
  assert.deepEqual(env.openedWorkspaces, ['ws-1'])
  assert.equal(ctrl.getSnapshot().carrierSessionId, 'carrier-1')
  env.workspacesSnapshot.items = []
  ctrl.syncActiveSession(undefined)
  assert.equal(ctrl.getSnapshot().unscopedActive, false)
  assert.equal(ctrl.getSnapshot().carrierSessionId, undefined)
  ctrl.dispose()
})

test('activateUnscoped keeps non-turn slash commands in Hero draft, then materializes on first prompt with optimistic echo handoff', async () => {
  const env = createFakeClientEnv()
  const carrier = env.makeClientSession('carrier-1')
  env.setActiveMainSessionId('carrier-1')

  const ctrl = new UnscopedDraftController(env)
  ctrl.syncActiveSession('carrier-1')
  await ctrl.activateUnscoped('carrier-1')

  assert.equal(ctrl.getSnapshot().unscopedActive, true)
  assert.equal(ctrl.getSnapshot().carrierSessionId, 'carrier-1')

  // Simulate /plan command toggling plan projection without starting a turn: zero materialize calls!
  carrier.setProjection('plan', { active: true, pending: false })
  assert.equal(env.fetchCalls.length, 0)
  assert.equal(ctrl.getSnapshot().unscopedActive, true)

  // Now simulate ConversationController.sendSession: beginSubmission + prompt
  let composerDraftCleared = false
  const sub = carrier.beginSubmission({
    mode: 'queue',
    text: 'hello unscoped',
    attachments: [{ type: 'file', value: { id: 'f1', name: 'a.txt' } }],
    onAccept: () => {
      composerDraftCleared = true
    },
  })
  const res = await carrier.prompt(
    [
      { type: 'file', receiptId: 'old-rcpt-1' },
      { type: 'text', text: 'hello unscoped' },
    ],
    'queue',
    undefined,
    sub.requestId,
  )

  assert.equal(res.ok, true)
  assert.equal(composerDraftCleared, true)
  assert.equal(ctrl.getSnapshot().unscopedActive, false)
  assert.deepEqual(env.openedSessions, ['unscoped-target-1'])

  // Carrier stayed 100% blank and its temporary echo was abandoned, never accepted on carrier!
  assert.equal(carrier.getSnapshot().blank, true)
  assert.equal(carrier.promptCalls.length, 0)
  assert.equal(carrier.activeEchoes.get(sub.requestId).abandoned, true)
  assert.equal(carrier.activeEchoes.get(sub.requestId).accepted, false)

  // Target received rewritten receiptId and prompt
  const target = env.sessions.binding('unscoped-target-1').session
  assert.equal(target.promptCalls.length, 1)
  assert.deepEqual(target.promptCalls[0].content, [
    { type: 'file', receiptId: 'new-rcpt-1' },
    { type: 'text', text: 'hello unscoped' },
  ])

  // Two-phase: materialize first, then restore carrier baseline after targetSession.prompt succeeds!
  assert.equal(env.fetchCalls.length, 2)
  assert.deepEqual(env.fetchCalls[0].body, {
    mode: 'materialize',
    sourceSessionId: 'carrier-1',
    agentPreset: 'standard',
    receiptIds: ['old-rcpt-1'],
  })
  assert.deepEqual(env.fetchCalls[1].body, {
    mode: 'restore',
    sourceSessionId: 'carrier-1',
    restoreBaseline: {
      modelSelection: { provider: 'deepseek', model: 'deepseek-chat' },
      planActive: false,
      permissionPreset: 'workspace-write',
    },
  })

  ctrl.dispose()
})

test('failed materialize rolls back cleanly without clearing draft or attachments and keeps unscopedActive = true', async () => {
  const env = createFakeClientEnv()
  const carrier = env.makeClientSession('carrier-1')
  env.setFetchHandler(async () => ({
    ok: false,
    status: 500,
    async json() {
      return { ok: false, message: 'disk full' }
    },
  }))

  const ctrl = new UnscopedDraftController(env)
  ctrl.syncActiveSession('carrier-1')
  await ctrl.activateUnscoped('carrier-1')

  let draftCleared = false
  const sub = carrier.beginSubmission({
    mode: 'queue',
    text: 'important long draft',
    attachments: [],
    onAccept: () => {
      draftCleared = true
    },
  })
  await assert.rejects(
    carrier.prompt([{ type: 'text', text: 'important long draft' }], 'queue', undefined, sub.requestId),
    { name: 'Error', message: 'disk full' },
  )
  assert.equal(draftCleared, false)
  assert.equal(ctrl.getSnapshot().unscopedActive, true)
  assert.deepEqual(env.openedSessions, [])
  assert.equal(carrier.activeEchoes.get(sub.requestId).abandoned, true)

  ctrl.dispose()
})

test('Review Focus #1, #3, #5 & Ungrouped startSession inheritance', async () => {
  const env = createFakeClientEnv()
  const carrier1 = env.makeClientSession('carrier-1')
  env.makeClientSession('carrier-2')
  env.makeClientSession('ungrouped-existing', { blank: false, cwd: '/tmp/unscoped-1' })

  const origStart = env.uiWorkspace.startSession
  const origPrompt = carrier1.prompt
  const ctrl = new UnscopedDraftController(env)

  // Review Focus #1: activate unscoped, mutate permissions/plan, then cancel by picking ws-2
  ctrl.syncActiveSession('carrier-1')
  await ctrl.activateUnscoped('carrier-1')
  carrier1.setProjection('permissions', { currentValue: 'danger-full-access' })
  let heroPicked
  await ctrl.selectWorkspace('ws-2', (wsId) => {
    heroPicked = wsId
  })
  assert.equal(heroPicked, 'ws-2')
  assert.equal(ctrl.getSnapshot().unscopedActive, false)
  assert.equal(env.fetchCalls.length, 1)
  assert.equal(env.fetchCalls[0].body.mode, 'restore')
  assert.equal(env.fetchCalls[0].body.sourceSessionId, 'carrier-1')

  // Ungrouped context inheritance on global New Session (startSession without workspaceId)
  ctrl.syncActiveSession('ungrouped-existing')
  assert.equal(ctrl.getSnapshot().unscopedActive, false)
  env.uiWorkspace.startSession(undefined)
  ctrl.syncActiveSession(env.getActiveMainSessionId())
  assert.equal(ctrl.getSnapshot().unscopedActive, true)

  // Explicit workspace New Session clears unscopedActive
  env.uiWorkspace.startSession('ws-1')
  assert.equal(ctrl.getSnapshot().unscopedActive, false)

  // Review Focus #3: double-Enter single-flight guard
  await ctrl.activateUnscoped('carrier-1')
  let releaseFetch
  env.setFetchHandler(
    () =>
      new Promise((resolve) => {
        releaseFetch = () => {
          env.makeClientSession('unscoped-target-2', { blank: true })
          resolve({
            ok: true,
            status: 200,
            async json() {
              return {
                ok: true,
                mode: 'materialize',
                sessionId: 'unscoped-target-2',
                cwd: '/tmp/u2',
                receiptMap: {},
              }
            },
          })
        }
      }),
  )
  const beforeCount = env.fetchCalls.length
  const p1 = carrier1.prompt([{ type: 'text', text: 'first' }], 'queue')
  const p2 = carrier1.prompt([{ type: 'text', text: 'duplicate' }], 'queue')
  await assert.rejects(p2, { message: 'Unscoped session creation is already in progress' })
  releaseFetch()
  const r1 = await p1
  assert.equal(r1.ok, true)
  assert.equal(env.fetchCalls.length - beforeCount, 1)

  // Review Focus #5: dispose restores all patched methods
  ctrl.dispose()
  assert.equal(env.uiWorkspace.startSession, origStart)
  assert.equal(carrier1.prompt, origPrompt)
})

test('Final Review regressions: blank-to-blank carrier switch (#1), sidebar non-blank baseline restore (#3), post-send Ungrouped inheritance (#5), image receipt rewrite (#7), zero-workspace no-empty-dir (#10), and two-phase restore on prompt failure (#11)', async () => {
  const env = createFakeClientEnv()
  const carrier1 = env.makeClientSession('carrier-1')
  const carrier2 = env.makeClientSession('carrier-2')
  const existingChat = env.makeClientSession('existing-ws-chat', { blank: false })
  env.workspacesSnapshot.items[0].sessionIds.push('existing-ws-chat')

  const ctrl = new UnscopedDraftController(env)

  // #1: Switch from carrier-1 (dirty baseline) to carrier-2 while unscopedActive === true
  ctrl.syncActiveSession('carrier-1')
  await ctrl.activateUnscoped('carrier-1')
  carrier1.setProjection('plan', { active: true, pending: false })
  ctrl.syncActiveSession('carrier-2')

  // Must update carrierSessionId to carrier-2 and restore carrier-1's dirty baseline!
  assert.equal(ctrl.getSnapshot().unscopedActive, true)
  assert.equal(ctrl.getSnapshot().carrierSessionId, 'carrier-2')
  assert.equal(
    env.fetchCalls.some((c) => c.body?.mode === 'restore' && c.body?.sourceSessionId === 'carrier-1'),
    true,
  )

  // #3: Mutate carrier-2 baseline, then click an existing non-blank session in sidebar -> must restore carrier-2 baseline!
  carrier2.setProjection('permissions', { currentValue: 'danger-full-access' })
  ctrl.syncActiveSession(existingChat.sessionId)
  assert.equal(ctrl.getSnapshot().unscopedActive, false)
  assert.equal(
    env.fetchCalls.some((c) => c.body?.mode === 'restore' && c.body?.sourceSessionId === 'carrier-2'),
    true,
  )

  // #11: If targetSession.prompt() fails AFTER materialize returns 200, carrier baseline must NOT have been restored yet!
  env.fetchCalls.length = 0
  ctrl.syncActiveSession('carrier-1')
  await ctrl.activateUnscoped('carrier-1')
  env.setFetchHandler(async (_url, init) => {
    const body = JSON.parse(init.body)
    if (body.mode === 'restore') {
      return { ok: true, status: 200, async json() { return { ok: true, mode: 'restore' } } }
    }
    env.makeClientSession('unscoped-fail-prompt', { blank: true, failPrompt: true })
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          ok: true,
          mode: 'materialize',
          sessionId: 'unscoped-fail-prompt',
          cwd: '/tmp/u-fail',
          receiptMap: {},
        }
      },
    }
  })
  await assert.rejects(carrier1.prompt([{ type: 'text', text: 'will fail on target' }], 'queue'), /target failed/)
  assert.equal(ctrl.getSnapshot().unscopedActive, true)
  assert.equal(env.fetchCalls.length, 1)
  assert.equal(env.fetchCalls[0].body.restoreBaseline, undefined)

  // #7 & #5: Image receiptId part rewritten + activeSessionId updated on send so immediate startSession() inherits unscoped!
  env.fetchCalls.length = 0
  env.setFetchHandler(async (_url, init) => {
    const body = JSON.parse(init.body)
    if (body.mode === 'restore') {
      return { ok: true, status: 200, async json() { return { ok: true, mode: 'restore' } } }
    }
    const target = env.makeClientSession('unscoped-ok-3', { blank: true })
    env.sessions.list.getSnapshot() // ensure registered
    // keep sessionListById in sync when target prompt runs
    const origTargetPrompt = target.prompt.bind(target)
    target.prompt = async (...args) => {
      const r = await origTargetPrompt(...args)
      return r
    }
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          ok: true,
          mode: 'materialize',
          sessionId: 'unscoped-ok-3',
          cwd: '/tmp/u-ok-3',
          receiptMap: { 'img-rcpt-1': 'img-rcpt-new-1' },
        }
      },
    }
  })
  const okSend = await carrier1.prompt(
    [{ type: 'image', receiptId: 'img-rcpt-1' }, { type: 'text', text: 'with image receipt' }],
    'queue',
  )
  assert.equal(okSend.ok, true)
  const target3 = env.sessions.binding('unscoped-ok-3').session
  assert.deepEqual(target3.promptCalls[0].content[0], { type: 'image', receiptId: 'img-rcpt-new-1' })

  // Immediately invoke global New Session WITHOUT manual syncActiveSession('unscoped-ok-3') (#5)
  env.uiWorkspace.startSession(undefined)
  ctrl.syncActiveSession(env.getActiveMainSessionId())
  assert.equal(ctrl.getSnapshot().unscopedActive, true)

  // #10: Zero-workspace fallback must NOT call materialize to create an empty dir + inert session
  const emptyEnv = createFakeClientEnv()
  emptyEnv.workspacesSnapshot.items.length = 0
  const notices = []
  const emptyCtrl = new UnscopedDraftController({
    ...emptyEnv, t: key => zh[key], onNotifyError: message => notices.push(message),
  })
  await emptyCtrl.activateUnscoped(undefined)
  assert.equal(emptyEnv.fetchCalls.length, 0)
  assert.deepEqual(notices, [zh['error.addWorkspaceFirst']])
  emptyCtrl.dispose()

  ctrl.dispose()
})

async function pendingDraft(options = {}) {
  const env = createFakeClientEnv()
  const carrier = env.makeClientSession('carrier-1')
  const original = { prompt: carrier.prompt, begin: carrier.beginSubmission }
  const listeners = new Set()
  env.sessions.list.subscribe = (fn) => {
    listeners.add(fn)
    return () => listeners.delete(fn)
  }
  env.setFetchHandler(async () => ({
    ok: true,
    json: async () => ({ ok: true, mode: 'materialize', sessionId: 'target', cwd: '/tmp/u', receiptMap: {} }),
  }))
  const ctrl = new UnscopedDraftController({ ...env, ...options })
  await ctrl.activateUnscoped('carrier-1')
  return { env, ctrl, carrier, original, listeners }
}

test('HTTP before catalog notification waits before retain, ignores unrelated updates and unsubscribes', async () => {
  const { env, ctrl, carrier, listeners, original } = await pendingDraft()
  const send = carrier.prompt([], 'queue')
  await new Promise(setImmediate)
  assert.equal(listeners.size, 1)
  for (const notify of listeners) notify()
  assert.equal(env.sessions.binding('target'), undefined)
  assert.deepEqual(env.openedSessions, [])
  env.makeClientSession('target')
  for (const notify of listeners) notify()
  assert.equal((await send).ok, true)
  assert.equal(listeners.size, 0)
  assert.deepEqual(env.openedSessions, ['target'])
  assert.equal(carrier.prompt, original.prompt)
  ctrl.dispose()
  assert.equal(env.fetchCalls.length, 1)
})

test('client materialization and sync failures use the selected locale', async () => {
  const { ctrl, env, carrier } = await pendingDraft({ t: key => zh[key], listSyncTimeoutMs: 5 })
  await assert.rejects(carrier.prompt([], 'queue'), { message: zh['error.syncTimeout'] })
  env.setFetchHandler(async () => new Response('', { status: 503 }))
  await assert.rejects(carrier.prompt([], 'queue'), { message: `${zh['error.materializeFailed']} (HTTP 503)` })
  ctrl.dispose()
})

test('catalog timeout rejects for failSink, abandons echo and retries the same session', async () => {
  const { env, ctrl, carrier, listeners } = await pendingDraft({ listSyncTimeoutMs: 5 })
  const sub = carrier.beginSubmission({ text: 'keep' })
  await assert.rejects(carrier.prompt([], 'queue', undefined, sub.requestId), {
    message: 'Timed out waiting for new session to sync. Check your connection and try again.',
  })
  assert.equal(carrier.activeEchoes.get(sub.requestId).abandoned, true)
  assert.equal(ctrl.getSnapshot().materializing, false)
  assert.equal(listeners.size, 0)
  env.makeClientSession('target')
  assert.equal((await carrier.prompt([], 'queue')).ok, true)
  assert.equal(env.fetchCalls[1].body.reuseSessionId, 'target')
  ctrl.dispose()
  assert.equal(env.fetchCalls.length, 2)
})

for (const exit of ['select', 'start', 'blank', 'nonblank', 'dispose']) {
  test('aborting catalog wait releases listeners and cleans pending blank once on ' + exit, async () => {
    const { env, ctrl, carrier, listeners, original } = await pendingDraft()
    const abort = new AbortController()
    const send = carrier.prompt([], 'queue', abort.signal)
    await new Promise(setImmediate)
    if (exit === 'dispose') ctrl.dispose()
    else abort.abort()
    await assert.rejects(send, /abort|disposed/i)
    assert.equal(listeners.size, 0)
    if (exit === 'select') await ctrl.selectWorkspace('ws-2', () => {})
    if (exit === 'start') env.uiWorkspace.startSession('ws-2')
    if (exit === 'blank' || exit === 'nonblank') {
      env.makeClientSession('carrier-2', { blank: exit === 'blank' })
      ctrl.syncActiveSession('carrier-2')
    }
    assert.equal(carrier.prompt, original.prompt)
    assert.equal(carrier.beginSubmission, original.begin)
    ctrl.dispose()
    assert.deepEqual(env.fetchCalls.slice(1), [{
      url: '/dsh-unscoped/api/delete-session', body: { sessionId: 'target', onlyIfBlank: true },
    }])
  })
}

test('target prompt rejection abandons both echoes and retries with reuseSessionId', async () => {
  const { env, ctrl, carrier } = await pendingDraft()
  const target = env.makeClientSession('target')
  const original = target.prompt
  target.prompt = async () => { throw new Error('socket disconnected') }
  const sub = carrier.beginSubmission({ text: 'keep' })
  await assert.rejects(carrier.prompt([], 'queue', undefined, sub.requestId), /socket disconnected/)
  assert.equal(carrier.activeEchoes.get(sub.requestId).abandoned, true)
  assert.equal([...target.activeEchoes.values()][0].abandoned, true)
  target.prompt = original
  assert.equal((await carrier.prompt([], 'queue')).ok, true)
  assert.equal(env.fetchCalls[1].body.reuseSessionId, 'target')
  ctrl.dispose()
})

test('activation without workspace or carrier notifies without materializing', async () => {
  const env = createFakeClientEnv()
  env.workspacesSnapshot.items = []
  const notices = []
  const ctrl = new UnscopedDraftController({ ...env, onNotifyError: msg => notices.push(msg) })
  await ctrl.activateUnscoped()
  assert.match(notices[0], /workspace/i)
  assert.equal(env.fetchCalls.length, 0)
  ctrl.dispose()
})

for (const outcome of ['success', 'failure']) {
  test('leaving during target prompt defers cleanup until ' + outcome + ' without reopening the target', async () => {
    const { env, ctrl, carrier } = await pendingDraft()
    const target = env.makeClientSession('target')
    const pending = Promise.withResolvers()
    target.prompt = () => pending.promise
    let accepted = 0
    const sub = carrier.beginSubmission({ text: 'keep', onAccept: () => accepted++ })
    const send = carrier.prompt([], 'queue', undefined, sub.requestId)
    await new Promise(setImmediate)
    if (outcome === 'success') env.uiWorkspace.startSession('ws-2')
    else ctrl.dispose()
    assert.equal(env.fetchCalls.length, 1)
    pending.resolve({ ok: outcome === 'success' })
    if (outcome === 'success') {
      assert.equal((await send).ok, true)
      assert.equal(accepted, 1)
      assert.equal(env.fetchCalls.length, 1)
    } else {
      await assert.rejects(send, /Failed to send message/)
      assert.equal(accepted, 0)
      assert.deepEqual(env.fetchCalls[1].body, { sessionId: 'target', onlyIfBlank: true })
    }
    assert.equal(carrier.activeEchoes.get(sub.requestId).abandoned, true)
    assert.deepEqual(env.openedSessions, [])
    ctrl.dispose()
  })
}

test('failure reconciles a carrier change received while waiting for catalog sync', async () => {
  const { env, ctrl, carrier, original } = await pendingDraft()
  env.makeClientSession('carrier-2')
  const abort = new AbortController()
  const send = carrier.prompt([], 'queue', abort.signal)
  await new Promise(setImmediate)
  ctrl.syncActiveSession('carrier-2')
  abort.abort()
  await assert.rejects(send, /abort/i)
  assert.equal(ctrl.getSnapshot().carrierSessionId, 'carrier-2')
  assert.equal(carrier.prompt, original.prompt)
  assert.deepEqual(env.fetchCalls[1].body, { sessionId: 'target', onlyIfBlank: true })
  ctrl.dispose()
})

test('deleting the active ungrouped session still recovers unscoped draft even when sessions.list already dropped it', async () => {
  const env = createFakeClientEnv()
  env.makeClientSession('ungrouped-1', { blank: false })
  const ctrl = new UnscopedDraftController(env)

  ctrl.syncActiveSession('ungrouped-1')
  assert.equal(ctrl.getSnapshot().unscopedActive, false)

  // Simulate DSH 0.4.1 native delete dropping the session row before clearing mainView.
  const snap = env.sessions.list.getSnapshot()
  delete snap.byId['ungrouped-1']
  env.sessions.binding = () => undefined
  ctrl.syncActiveSession(undefined)
  await new Promise(setImmediate)

  assert.equal(ctrl.getSnapshot().unscopedActive, true)
  assert.ok(ctrl.getSnapshot().carrierSessionId, 'Expected recovered workspace-backed blank carrier')
  ctrl.dispose()
})
