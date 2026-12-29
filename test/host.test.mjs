import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import * as hostPlugin from '../lib/index.js'
import { apply, inject, name } from '../lib/index.js'
import { MATERIALIZE_PATH } from '../lib/shared.js'

function createFakeHost(dshHome) {
  const previousDshHome = process.env.DSH_HOME
  process.env.DSH_HOME = dshHome

  const routes = new Map()
  const effects = []
  const agentsById = new Map()
  const createCalls = []
  const selectModelCalls = []

  function makeAgent(id, opts = {}) {
    const session = {
      id,
      header: { id, cwd: opts.cwd ?? '/workspace/proj', origin: 'user', agentPreset: opts.agentPreset },
      planActive: Boolean(opts.planActive),
      permissionPreset: opts.permissionPreset ?? 'workspace-write',
    }
    const agent = {
      id,
      session,
      turnBoundary: opts.turnBoundary ?? { openTurnStartSeq: null, lastTurn: 0 },
      currentModel: opts.model ?? {
        provider: 'deepseek',
        model: 'deepseek-chat',
      },
      model: {
        current() {
          return agent.currentModel
        },
        select(sel) {
          agent.currentModel = { ...sel }
        },
      },
    }
    agentsById.set(id, agent)
    return agent
  }

  const stagedBySession = new Map()
  let receiptSeq = 0
  const fileUploads = {
    seed(agent, receiptId, stagedAttachment) {
      let map = stagedBySession.get(agent.session)
      if (!map) {
        map = new Map()
        stagedBySession.set(agent.session, map)
      }
      map.set(receiptId, stagedAttachment)
    },
    resolve(agent, receiptId) {
      return stagedBySession.get(agent.session)?.get(receiptId)
    },
    stage(agent, stagedAttachment) {
      let map = stagedBySession.get(agent.session)
      if (!map) {
        map = new Map()
        stagedBySession.set(agent.session, map)
      }
      const id = `restaged-${++receiptSeq}`
      map.set(id, stagedAttachment)
      return id
    },
  }

  const planMode = {
    get(agent) {
      return { active: agent.session.planActive }
    },
    set(agent, active) {
      agent.session.planActive = Boolean(active)
      return 'committed'
    },
  }

  const permissionPresets = {
    defaultPreset: 'workspace-write',
    current(session) {
      return session.permissionPreset
    },
    set(session, presetName) {
      session.permissionPreset = presetName
    },
  }

  let mintedSeq = 0
  const sessionController = {
    async create(req) {
      createCalls.push(req)
      const sessionId = `session-unscoped-${++mintedSeq}`
      makeAgent(sessionId, { cwd: req.cwd, agentPreset: req.agentPreset })
      return { sessionId, ...(req.agentPreset ? { agentPreset: req.agentPreset } : {}) }
    },
    async resolveAgent(sessionId) {
      const agent = agentsById.get(sessionId)
      return agent ? { agent } : { error: new Error(`not found: ${sessionId}`) }
    },
    async selectModel(req) {
      selectModelCalls.push(req)
      const agent = agentsById.get(req.sessionId)
      if (!agent) throw new Error(`missing agent ${req.sessionId}`)
      const selected = {
        provider: req.provider,
        model: req.model,
        ...(req.reasoningEffort ? { reasoningEffort: req.reasoningEffort } : {}),
      }
      agent.currentModel = selected
      return { selected }
    },
  }

  const agents = {
    get(id) {
      return agentsById.get(id)
    },
    turnBoundaryOf(session) {
      const agent = agentsById.get(session.id)
      return agent?.turnBoundary ?? { openTurnStartSeq: null, lastTurn: 0 }
    },
  }

  const services = {
    webServer: {
      register(route) {
        routes.set(route.path, route)
        return () => routes.delete(route.path)
      },
    },
    sessionController,
    agents,
    fileUploads,
    planMode,
    permissionPresets,
  }

  const ctx = {
    ...services,
    get(key) {
      return services[key]
    },
    effect(fn) {
      const cleanup = fn()
      if (typeof cleanup === 'function') effects.push(cleanup)
      return () => {}
    },
  }

  async function invokeHttp({ url = MATERIALIZE_PATH, method = 'POST', body = '{}', peer } = {}) {
    const route = routes.get(url.split('?')[0])
    assert.ok(route, `route ${MATERIALIZE_PATH} not registered`)
    assert.equal(route.kind, 'exact')
    assert.equal(route.auth, 'required')

    const req = new EventEmitter()
    req.url = url
    req.method = method
    req.headers = { 'content-type': 'application/json' }
    req.destroy = () => {}

    let statusCode = 200
    const resHeaders = {}
    let resBody = ''
    const res = {
      headersSent: false,
      writeHead(code, headers = {}) {
        statusCode = code
        for (const [k, v] of Object.entries(headers)) {
          resHeaders[k.toLowerCase()] = v
        }
        this.headersSent = true
      },
      end(chunk = '') {
        resBody += String(chunk)
      },
    }

    const p = Promise.resolve(route.handler(req, res, peer))
    queueMicrotask(() => {
      if (body !== null) {
        req.emit('data', Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8'))
      }
      req.emit('end')
    })
    await p

    return {
      status: statusCode,
      headers: resHeaders,
      json: resBody ? JSON.parse(resBody) : null,
    }
  }

  function restoreEnv() {
    if (previousDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousDshHome
    for (const cleanup of effects.splice(0)) cleanup()
  }

  return {
    ctx,
    services,
    makeAgent,
    agentsById,
    createCalls,
    selectModelCalls,
    fileUploads,
    invokeHttp,
    restoreEnv,
  }
}

test('Host plugin metadata and owner-only HTTP admission gates', async () => {
  assert.equal(name, 'dsh-unscoped')
  assert.deepEqual(inject, ['webServer', 'sessionController', 'workspaceRegistry', 'sessionPersistence'])

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-unscoped-host-'))
  const host = createFakeHost(tmp)
  try {
    apply(host.ctx, {})

    const missingPeer = await host.invokeHttp({ peer: undefined })
    assert.equal(missingPeer.status, 403)
    assert.equal(missingPeer.headers['cache-control'], 'no-store')

    const nonOwner = await host.invokeHttp({ peer: { principal: { kind: 'guest' } } })
    assert.equal(nonOwner.status, 403)

    const wrongMethod = await host.invokeHttp({
      method: 'GET',
      body: null,
      peer: { principal: { kind: 'owner' } },
    })
    assert.equal(wrongMethod.status, 405)
    assert.equal(wrongMethod.headers.allow, 'POST')

    const tooLarge = await host.invokeHttp({
      body: 'x'.repeat(70_000),
      peer: { principal: { kind: 'owner' } },
    })
    assert.equal(tooLarge.status, 413)

    const badJson = await host.invokeHttp({
      body: '{bad',
      peer: { principal: { kind: 'owner' } },
    })
    assert.equal(badJson.status, 400)

    const forbiddenPathField = await host.invokeHttp({
      body: JSON.stringify({ cwd: '/etc' }),
      peer: { principal: { kind: 'owner' } },
    })
    assert.equal(forbiddenPathField.status, 400)
    assert.equal(fs.existsSync(path.join(tmp, 'unscoped-sessions')), false)
  } finally {
    host.restoreEnv()
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('materialize creates 0700 directory and workspace-less session, transfers config & receipts, and restores source baseline', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-unscoped-mat-'))
  const host = createFakeHost(tmp)
  try {
    apply(host.ctx, {})
    const source = host.makeAgent('session-carrier-1', {
      planActive: true,
      permissionPreset: 'danger-full-access',
      model: { provider: 'deepseek', model: 'deepseek-reasoner', reasoningEffort: 'high' },
    })
    host.fileUploads.seed(source, 'rcpt-old-1', {
      type: 'file',
      attachment: { id: 'att-1', name: 'log.txt' },
    })

    const res = await host.invokeHttp({
      peer: { principal: { kind: 'owner' } },
      body: JSON.stringify({
        sourceSessionId: 'session-carrier-1',
        agentPreset: 'standard',
        receiptIds: ['rcpt-old-1'],
        restoreBaseline: {
          modelSelection: { provider: 'deepseek', model: 'deepseek-chat' },
          planActive: false,
          permissionPreset: 'workspace-write',
        },
      }),
    })

    assert.equal(res.status, 200)
    assert.equal(res.json.ok, true)
    assert.equal(res.json.mode, 'materialize')
    assert.equal(host.createCalls.length, 1)
    assert.equal('workspaceId' in host.createCalls[0], false)
    assert.equal(host.createCalls[0].agentPreset, 'standard')
    assert.equal(fs.statSync(res.json.cwd).mode & 0o777, 0o700)

    const target = host.agentsById.get(res.json.sessionId)
    assert.ok(target)
    assert.deepEqual(target.currentModel, {
      provider: 'deepseek',
      model: 'deepseek-reasoner',
      reasoningEffort: 'high',
    })
    assert.equal(target.session.planActive, true)
    assert.equal(target.session.permissionPreset, 'danger-full-access')

    const newReceiptId = res.json.receiptMap['rcpt-old-1']
    assert.ok(newReceiptId)
    assert.deepEqual(host.fileUploads.resolve(target, newReceiptId), {
      type: 'file',
      attachment: { id: 'att-1', name: 'log.txt' },
    })

    // Borrowed carrier blank session restored to baseline
    assert.deepEqual(source.currentModel, {
      provider: 'deepseek',
      model: 'deepseek-chat',
    })
    assert.equal(source.session.planActive, false)
    assert.equal(source.session.permissionPreset, 'workspace-write')
  } finally {
    host.restoreEnv()
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('mode: restore restores blank source session baseline without creating directories, and skips non-blank source sessions', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-unscoped-restore-'))
  const host = createFakeHost(tmp)
  try {
    apply(host.ctx, {})
    const blankSource = host.makeAgent('session-blank', {
      planActive: true,
      permissionPreset: 'danger-full-access',
      model: { provider: 'deepseek', model: 'deepseek-reasoner' },
    })

    const restoreRes = await host.invokeHttp({
      peer: { principal: { kind: 'owner' } },
      body: JSON.stringify({
        mode: 'restore',
        sourceSessionId: 'session-blank',
        restoreBaseline: {
          modelSelection: { provider: 'deepseek', model: 'deepseek-chat' },
          planActive: false,
          permissionPreset: 'workspace-write',
        },
      }),
    })
    assert.equal(restoreRes.status, 200)
    assert.equal(restoreRes.json.mode, 'restore')
    assert.equal(host.createCalls.length, 0)
    assert.equal(fs.existsSync(path.join(tmp, 'unscoped-sessions')), false)
    assert.equal(blankSource.session.planActive, false)
    assert.equal(blankSource.session.permissionPreset, 'workspace-write')
    assert.deepEqual(blankSource.currentModel, { provider: 'deepseek', model: 'deepseek-chat' })

    // Non-blank session must NEVER be mutated by restoreBaseline
    const activeSource = host.makeAgent('session-active', {
      planActive: true,
      permissionPreset: 'danger-full-access',
      turnBoundary: { openTurnStartSeq: null, lastTurn: 1 },
    })
    const matActive = await host.invokeHttp({
      peer: { principal: { kind: 'owner' } },
      body: JSON.stringify({
        sourceSessionId: 'session-active',
        restoreBaseline: {
          planActive: false,
          permissionPreset: 'workspace-write',
        },
      }),
    })
    assert.equal(matActive.status, 200)
    assert.equal(activeSource.session.planActive, true)
    assert.equal(activeSource.session.permissionPreset, 'danger-full-access')
  } finally {
    host.restoreEnv()
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('failed receipt restaging removes newly allocated empty directory so zero orphan folders remain', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-unscoped-rollback-'))
  const host = createFakeHost(tmp)
  try {
    apply(host.ctx, {})
    host.makeAgent('session-carrier-2')

    const res = await host.invokeHttp({
      peer: { principal: { kind: 'owner' } },
      body: JSON.stringify({
        sourceSessionId: 'session-carrier-2',
        receiptIds: ['unknown-foreign-receipt'],
      }),
    })
    assert.equal(res.status, 400)
    assert.equal(res.json.ok, false)
    const unscopedRoot = path.join(tmp, 'unscoped-sessions')
    const remaining = fs.existsSync(unscopedRoot) ? fs.readdirSync(unscopedRoot) : []
    assert.deepEqual(remaining, [])
  } finally {
    host.restoreEnv()
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('materialize handles Cordis proxy missing-service trap, unconfigured default model getter throw, and commands /plan fallback', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-unscoped-isolated-'))
  const host = createFakeHost(tmp)
  try {
    // Remove direct planMode service (simulating preset-level isolate: { planMode: true })
    delete host.ctx.planMode
    const executedCommands = []
    const commandsSvc = {
      async execute(agent, line) {
        executedCommands.push({ id: agent.id, line })
        agent.session.planActive = line.trim() !== '/plan off'
        return { commandId: 'cmd-1', result: { kind: 'success', text: 'ok' } }
      },
    }
    host.ctx.sessionController.projections = async ({ sessionId }) => {
      const a = host.agentsById.get(sessionId)
      return {
        kind: 'sequenced',
        asOfSeq: 0,
        values: { plan: { active: Boolean(a?.session?.planActive), pending: false } },
      }
    }

    const baseServices = {
      webServer: host.ctx.webServer,
      sessionController: host.ctx.sessionController,
      agents: host.ctx.agents,
      fileUploads: host.ctx.fileUploads,
      permissionPresets: host.ctx.permissionPresets,
      commands: commandsSvc,
    }
    // Wrap ctx in a strict Cordis-style Proxy that throws if uninjected property is read directly
    const strictCtx = new Proxy(
      {
        get(key) {
          return baseServices[key]
        },
        effect: host.ctx.effect,
        webServer: host.ctx.webServer,
        sessionController: host.ctx.sessionController,
      },
      {
        get(target, prop, receiver) {
          if (prop in target || typeof prop === 'symbol') {
            return Reflect.get(target, prop, receiver)
          }
          throw new Error(`cannot get property "${String(prop)}" without inject`)
        },
      },
    )

    const origCreate = host.ctx.sessionController.create
    host.ctx.sessionController.create = async (req) => {
      const created = await origCreate(req)
      const target = host.agentsById.get(created.sessionId)
      target.model.current = () => {
        throw new TypeError("Cannot read properties of undefined (reading 'provider')")
      }
      return created
    }

    apply(strictCtx, {})
    const source = host.makeAgent('session-no-provider', { planActive: true })
    source.model.current = () => {
      throw new TypeError("Cannot read properties of undefined (reading 'provider')")
    }

    const res = await host.invokeHttp({
      peer: { principal: { kind: 'owner' } },
      body: JSON.stringify({
        sourceSessionId: 'session-no-provider',
        restoreBaseline: { planActive: false },
      }),
    })
    assert.equal(res.status, 200, JSON.stringify(res.json))
    const target = host.agentsById.get(res.json.sessionId)
    assert.equal(target.session.planActive, true)
    assert.equal(source.session.planActive, false)
    assert.deepEqual(executedCommands, [
      { id: target.id, line: '/plan' },
      { id: 'session-no-provider', line: '/plan off' },
    ])
  } finally {
    host.restoreEnv()
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('Final Review regressions: single Host export form, strict principal check, fail-closed blank check, pre-create receipt check, and resilient post-commit restore', async () => {
  // #14: host-plugin.md forbids mixing named apply() with a default export
  assert.equal('default' in hostPlugin, false)

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-unscoped-final-host-'))
  const host = createFakeHost(tmp)
  try {
    apply(host.ctx, {})

    // #13: explicit non-owner principal must NOT be bypassed by role: 'owner'
    const spoofedRole = await host.invokeHttp({
      peer: { principal: { kind: 'guest' }, role: 'owner' },
    })
    assert.equal(spoofedRole.status, 403)

    // #4: invalid receipt rejects BEFORE allocating directory or calling sessionController.create
    host.makeAgent('carrier-precheck')
    const badReceipt = await host.invokeHttp({
      peer: { principal: { kind: 'owner' } },
      body: JSON.stringify({
        sourceSessionId: 'carrier-precheck',
        receiptIds: ['missing-rcpt'],
      }),
    })
    assert.equal(badReceipt.status, 400)
    assert.equal(host.createCalls.length, 0)
    assert.equal(fs.existsSync(path.join(tmp, 'unscoped-sessions')), false)

    // #4: baseline restore throwing after target creation must NOT delete committed target cwd or fail 500
    const sourceThrowOnRestore = host.makeAgent('carrier-restore-throw', {
      planActive: false,
      permissionPreset: 'workspace-write',
    })
    let throwOnSourceSet = false
    const origPermSet = host.ctx.permissionPresets.set
    host.ctx.permissionPresets.set = (session, preset) => {
      if (throwOnSourceSet && session.id === sourceThrowOnRestore.id) {
        throw new Error('transient restore error')
      }
      return origPermSet(session, preset)
    }
    throwOnSourceSet = true
    const okDespiteRestoreThrow = await host.invokeHttp({
      peer: { principal: { kind: 'owner' } },
      body: JSON.stringify({
        sourceSessionId: 'carrier-restore-throw',
        restoreBaseline: { permissionPreset: 'workspace-write' },
      }),
    })
    throwOnSourceSet = false
    assert.equal(okDespiteRestoreThrow.status, 200)
    assert.equal(fs.existsSync(okDespiteRestoreThrow.json.cwd), true)

    // #6: missing turnBoundaryOf fails closed (does not mutate potentially active source session)
    const unknownBlankSource = host.makeAgent('carrier-no-boundary', {
      planActive: true,
      permissionPreset: 'danger-full-access',
    })
    delete host.ctx.agents.turnBoundaryOf
    const noBoundaryRes = await host.invokeHttp({
      peer: { principal: { kind: 'owner' } },
      body: JSON.stringify({
        mode: 'restore',
        sourceSessionId: 'carrier-no-boundary',
        restoreBaseline: { planActive: false, permissionPreset: 'workspace-write' },
      }),
    })
    assert.equal(noBoundaryRes.status, 200)
    assert.equal(unknownBlankSource.session.planActive, true)
    assert.equal(unknownBlankSource.session.permissionPreset, 'danger-full-access')
  } finally {
    host.restoreEnv()
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('retry reuses only a proven blank direct directory, restages and syncs without minting', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-retry-'))
  const host = createFakeHost(tmp)
  t.after(() => { host.restoreEnv(); fs.rmSync(tmp, { recursive: true, force: true }) })
  apply(host.ctx, {})
  const source = host.makeAgent('source', { planActive: true })
  host.fileUploads.seed(source, 'a', { name: 'file' })
  const send = reuseSessionId => host.invokeHttp({
    peer: { role: 'owner' },
    body: JSON.stringify({ sourceSessionId: 'source', reuseSessionId, agentPreset: 'standard', receiptIds: ['a'] }),
  })
  for (const bad of [' ', 1, null]) assert.equal((await send(bad)).status, 400)
  const { json: first } = await send()
  source.session.planActive = false
  source.session.permissionPreset = 'read-only'
  source.currentModel.model = 'changed'
  const { json: retry } = await send(' ' + first.sessionId + ' ')
  assert.equal(retry.sessionId, first.sessionId)
  assert.equal(retry.cwd, first.cwd)
  assert.notEqual(retry.receiptMap.a, first.receiptMap.a)
  assert.equal(host.createCalls.length, 1)
  const target = host.agentsById.get(first.sessionId)
  assert.equal(target.session.planActive, false)
  assert.equal(target.session.permissionPreset, 'read-only')
  assert.equal(target.currentModel.model, 'changed')
  host.fileUploads.stage = () => { throw new Error('stage failed') }
  assert.equal((await send(first.sessionId)).status, 500)
  assert.ok(fs.existsSync(first.cwd))
})

test('reuse mints a new session when the requested preset differs or is omitted', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-preset-'))
  const host = createFakeHost(tmp)
  t.after(() => { host.restoreEnv(); fs.rmSync(tmp, { recursive: true, force: true }) })
  apply(host.ctx, {})
  const send = (agentPreset, reuseSessionId) => host.invokeHttp({
    peer: { role: 'owner' }, body: JSON.stringify({ agentPreset, reuseSessionId }),
  })
  const { json: first } = await send('standard')
  for (const preset of ['other', undefined]) {
    const { status, json } = await send(preset, first.sessionId)
    assert.equal(status, 200)
    assert.notEqual(json.sessionId, first.sessionId)
    assert.equal(host.createCalls.at(-1).agentPreset, preset)
  }
})

test('reuse falls back to fresh private directories for unsafe or unavailable targets', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-reuse-'))
  const host = createFakeHost(tmp)
  t.after(() => { host.restoreEnv(); fs.rmSync(tmp, { recursive: true, force: true }) })
  apply(host.ctx, {})
  const root = path.join(tmp, 'unscoped-sessions')
  fs.mkdirSync(path.join(root, 'used'), { recursive: true })
  fs.symlinkSync(tmp, path.join(root, 'link'))
  host.makeAgent('used', { cwd: path.join(root, 'used'), turnBoundary: { lastTurn: 1, openTurnStartSeq: null } })
  for (const name of ['link', 'missing']) host.makeAgent(name, { cwd: path.join(root, name) })
  host.makeAgent('outside', { cwd: tmp })
  for (const reuseSessionId of ['used', 'missing', 'unknown', 'link', 'outside']) {
    const res = await host.invokeHttp({ peer: { role: 'owner' }, body: JSON.stringify({ reuseSessionId }) })
    assert.equal(res.status, 200)
    assert.notEqual(res.json.sessionId, reuseSessionId)
    assert.equal(fs.statSync(res.json.cwd).mode & 0o777, 0o700)
  }
  assert.equal(host.createCalls.length, 5)
})

test('managed path helpers match absolute child boundaries across platforms', async () => {
  const { isDirectChildOfUnscopedRoot: direct, findManagedChildDirName: child } = await import('../lib/shared.js')
  const roots = ['/tmp/root/', 'C:\\dsh\\root\\']
  for (const p of ['/tmp/root/a/', 'C:\\dsh\\root\\a', 'C:/dsh/root/a']) {
    assert.equal(direct(p, roots), true)
    assert.equal(child(p, roots), 'a')
  }
  assert.equal(child('/tmp/root/a/nested', roots), 'a')
  assert.equal(direct('/tmp/root/a/nested', roots), false)
  for (const p of [undefined, '/tmp/root', 'tmp/root/a', '/tmp/root-other/a', '/tmp/root/../a', '/tmp/root/a/../b', '/tmp/root/.', '/tmp/root/a\0']) {
    assert.equal(child(p, roots), undefined)
    assert.equal(direct(p, roots), false)
  }
})

test('lifecycle routes enforce owner, method, no-store, POST size and GET metadata options', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-routes-'))
  const host = createFakeHost(tmp)
  t.after(() => { host.restoreEnv(); fs.rmSync(tmp, { recursive: true, force: true }) })
  apply(host.ctx, {})
  const peer = { role: 'owner' }
  for (const endpoint of ['status', 'cleanup', 'delete-session']) {
    const url = '/dsh-unscoped/api/' + endpoint
    const method = endpoint === 'status' ? 'GET' : 'POST'
    const forbidden = await host.invokeHttp({ url, method, peer: { role: 'guest' } })
    assert.equal(forbidden.status, 403)
    assert.equal(forbidden.headers['cache-control'], 'no-store')
    const wrong = await host.invokeHttp({ url, method: 'PUT', peer })
    assert.equal(wrong.status, 405)
    assert.equal(wrong.headers.allow, method)
    if (method === 'POST') {
      assert.equal((await host.invokeHttp({ url, peer, body: 'x'.repeat(65537) })).status, 413)
      assert.equal((await host.invokeHttp({ url, peer, body: '{' })).status, 400)
    } else {
      for (const param of ['1', 'true']) {
        const res = await host.invokeHttp({ url: url + '?metaOnly=' + param, peer, method })
        assert.equal(res.json.metaOnly, true)
        assert.equal(res.json.summary, undefined)
      }
      assert.equal((await host.invokeHttp({ url, peer, method })).json.summary.activeDirCount, 0)
    }
  }
})

test('delete-session, materialize and cleanup share one queue across routes', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-queue-'))
  const host = createFakeHost(tmp)
  t.after(() => { host.restoreEnv(); fs.rmSync(tmp, { recursive: true, force: true }) })
  const root = path.join(tmp, 'unscoped-sessions')
  const headers = ['a', 'b'].map(id => ({ id, cwd: path.join(root, id) }))
  for (const { cwd } of headers) fs.mkdirSync(cwd, { recursive: true })
  const order = []
  const create = host.services.sessionController.create
  host.services.sessionController.create = async req => {
    order.push('create')
    return create(req)
  }
  host.services.sessionPersistence = { list: async () => headers }
  host.services.workspaceRegistry = {
    archivedSessionIds: ['b'],
    async deleteSession(id) {
      order.push('start ' + id)
      if (id === 'a') await new Promise(resolve => setTimeout(resolve, 20))
      order.push('end ' + id)
      return [id]
    },
  }
  apply(host.ctx, {})
  const post = (endpoint, req) => host.invokeHttp({
    url: '/dsh-unscoped/api/' + endpoint, peer: { role: 'owner' }, body: JSON.stringify(req),
  })
  const results = await Promise.all([
    post('delete-session', { sessionId: 'a' }), post('materialize', {}), post('cleanup', { dirNames: ['b'] }),
  ])
  assert.deepEqual(results.map(r => r.status), [200, 200, 200])
  assert.deepEqual(order, ['start a', 'end a', 'create', 'start b', 'end b'])
  assert.deepEqual(fs.readdirSync(root), [path.basename(results[1].json.cwd)])
})
