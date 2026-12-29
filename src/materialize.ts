import { lstat, realpath, rm } from 'node:fs/promises'
import path from 'node:path'
import { allocateUnscopedSessionDir, resolveUnscopedRootDir } from './allocator.js'
import { isDirectChildOfUnscopedRoot } from './shared.js'
import type {
  MaterializeRequest,
  ModelSelectionSnapshot,
  RestoreBaseline,
} from './shared.js'

export interface UnscopedHostConfig {
  readonly rootDir?: string
}

const ALLOWED_TOP_KEYS = new Set([
  'mode',
  'sourceSessionId',
  'reuseSessionId',
  'restoreBaseline',
  'agentPreset',
  'receiptIds',
])
const ALLOWED_BASELINE_KEYS = new Set([
  'modelSelection',
  'planActive',
  'permissionPreset',
])
const ALLOWED_MODEL_KEYS = new Set(['provider', 'model', 'reasoningEffort'])
const MAX_RECEIPTS = 64

class BadRequestError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function assertAllowedKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  label: string,
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw new BadRequestError('invalid-request', `Unexpected field "${key}" in ${label}`)
    }
  }
}

function parseModelSelection(raw: unknown): ModelSelectionSnapshot | null | undefined {
  if (raw === undefined || raw === null) return raw
  if (!isPlainObject(raw)) {
    throw new BadRequestError('invalid-request', 'modelSelection must be an object or null')
  }
  assertAllowedKeys(raw, ALLOWED_MODEL_KEYS, 'modelSelection')
  if (typeof raw.provider !== 'string' || raw.provider.trim().length === 0) {
    throw new BadRequestError('invalid-request', 'modelSelection.provider must be a non-empty string')
  }
  if (typeof raw.model !== 'string' || raw.model.trim().length === 0) {
    throw new BadRequestError('invalid-request', 'modelSelection.model must be a non-empty string')
  }
  if (raw.reasoningEffort !== undefined && typeof raw.reasoningEffort !== 'string') {
    throw new BadRequestError('invalid-request', 'modelSelection.reasoningEffort must be a string')
  }
  return {
    provider: raw.provider,
    model: raw.model,
    ...(raw.reasoningEffort !== undefined ? { reasoningEffort: raw.reasoningEffort } : {}),
  }
}

function parseRestoreBaseline(raw: unknown): RestoreBaseline | undefined {
  if (raw === undefined) return undefined
  if (!isPlainObject(raw)) {
    throw new BadRequestError('invalid-request', 'restoreBaseline must be an object')
  }
  assertAllowedKeys(raw, ALLOWED_BASELINE_KEYS, 'restoreBaseline')
  if (raw.planActive !== undefined && typeof raw.planActive !== 'boolean') {
    throw new BadRequestError('invalid-request', 'restoreBaseline.planActive must be a boolean')
  }
  if (
    raw.permissionPreset !== undefined &&
    raw.permissionPreset !== null &&
    typeof raw.permissionPreset !== 'string'
  ) {
    throw new BadRequestError(
      'invalid-request',
      'restoreBaseline.permissionPreset must be a string or null',
    )
  }
  const modelSelection = parseModelSelection(raw.modelSelection)
  return {
    ...(modelSelection !== undefined ? { modelSelection } : {}),
    ...(raw.planActive !== undefined ? { planActive: raw.planActive } : {}),
    ...(raw.permissionPreset !== undefined ? { permissionPreset: raw.permissionPreset } : {}),
  }
}

function parseMaterializeRequest(raw: unknown): Required<Pick<MaterializeRequest, 'mode'>> & MaterializeRequest {
  if (!isPlainObject(raw)) {
    throw new BadRequestError('invalid-request', 'Request body must be a JSON object')
  }
  assertAllowedKeys(raw, ALLOWED_TOP_KEYS, 'request')

  const mode = raw.mode ?? 'materialize'
  if (mode !== 'materialize' && mode !== 'restore') {
    throw new BadRequestError('invalid-request', 'mode must be "materialize" or "restore"')
  }

  let sourceSessionId: string | undefined
  if (raw.sourceSessionId !== undefined) {
    if (typeof raw.sourceSessionId !== 'string' || raw.sourceSessionId.trim().length === 0) {
      throw new BadRequestError('invalid-request', 'sourceSessionId must be a non-empty string')
    }
    sourceSessionId = raw.sourceSessionId.trim()
  }

  let reuseSessionId: string | undefined
  if (raw.reuseSessionId !== undefined) {
    if (typeof raw.reuseSessionId !== 'string' || !raw.reuseSessionId.trim()) {
      throw new BadRequestError('invalid-request', 'reuseSessionId must be a non-empty string')
    }
    reuseSessionId = raw.reuseSessionId.trim()
  }

  let agentPreset: string | undefined
  if (raw.agentPreset !== undefined) {
    if (typeof raw.agentPreset !== 'string' || raw.agentPreset.trim().length === 0) {
      throw new BadRequestError('invalid-request', 'agentPreset must be a non-empty string')
    }
    agentPreset = raw.agentPreset.trim()
  }

  let receiptIds: string[] | undefined
  if (raw.receiptIds !== undefined) {
    if (!Array.isArray(raw.receiptIds) || raw.receiptIds.length > MAX_RECEIPTS) {
      throw new BadRequestError('invalid-request', `receiptIds must be an array of at most ${MAX_RECEIPTS} items`)
    }
    receiptIds = raw.receiptIds.map((item) => {
      if (typeof item !== 'string' || item.trim().length === 0) {
        throw new BadRequestError('invalid-request', 'Each receiptId must be a non-empty string')
      }
      return item.trim()
    })
  }

  const restoreBaseline = parseRestoreBaseline(raw.restoreBaseline)
  return {
    mode,
    ...(sourceSessionId !== undefined ? { sourceSessionId } : {}),
    ...(reuseSessionId !== undefined ? { reuseSessionId } : {}),
    ...(agentPreset !== undefined ? { agentPreset } : {}),
    ...(receiptIds !== undefined ? { receiptIds } : {}),
    ...(restoreBaseline !== undefined ? { restoreBaseline } : {}),
  }
}

export function getService(ctx: Record<string, any> | undefined, key: string): any {
  return ctx?.get?.(key)
}

function getAgentService(ctx: Record<string, any>, agent: any, key: string): any {
  return getService(agent?.ctx, key) ?? getService(ctx, key)
}

async function readAgentPlanActive(ctx: Record<string, any>, agent: any): Promise<boolean> {
  const planMode = getAgentService(ctx, agent, 'planMode')
  if (typeof planMode?.get === 'function') {
    const state = planMode.get(agent)
    return Boolean(state?.pending ?? state?.active)
  }
  const sessionController = getService(ctx, 'sessionController')
  if (typeof sessionController?.projections === 'function') {
    try {
      const proj = await sessionController.projections(
        { sessionId: agent.id },
        new AbortController().signal,
      )
      const planView = proj?.values?.plan
      if (planView && typeof planView === 'object') {
        return typeof planView.pending === 'boolean'
          ? planView.pending
            ? !Boolean(planView.active)
            : Boolean(planView.active)
          : Boolean(planView.active)
      }
    } catch {
      return false
    }
  }
  return false
}

async function writeAgentPlanActive(
  ctx: Record<string, any>,
  agent: any,
  wanted: boolean,
): Promise<void> {
  const planMode = getAgentService(ctx, agent, 'planMode')
  if (typeof planMode?.set === 'function') {
    planMode.set(agent, wanted)
    return
  }
  const current = await readAgentPlanActive(ctx, agent)
  if (current === wanted) return
  const commands = getAgentService(ctx, agent, 'commands')
  if (typeof commands?.execute === 'function') {
    await commands.execute(
      agent,
      wanted ? '/plan' : '/plan off',
      [],
      new AbortController().signal,
    )
  }
}

async function resolveLiveAgent(ctx: Record<string, any>, sessionId: string): Promise<any | undefined> {
  const agents = getService(ctx, 'agents')
  const live = agents?.get?.(sessionId)
  if (live !== undefined) return live
  const sessionController = getService(ctx, 'sessionController')
  if (typeof sessionController?.resolveAgent === 'function') {
    const resolved = await sessionController.resolveAgent(sessionId)
    if (resolved && 'agent' in resolved && resolved.agent) return resolved.agent
  }
  return undefined
}

function isAgentSessionBlank(ctx: Record<string, any>, agent: any): boolean {
  if (!agent?.session) return false
  const blank = getService(ctx, 'sessionQuery')?.getListMetadata?.(agent.session)?.blank
  if (typeof blank === 'boolean') return blank
  const agents = getService(ctx, 'agents')
  if (typeof agents?.turnBoundaryOf === 'function') {
    const boundary = agents.turnBoundaryOf(agent.session)
    return boundary.openTurnStartSeq === null && boundary.lastTurn === 0
  }
  return false
}

async function reusableTarget(
  ctx: Record<string, any>, config: UnscopedHostConfig | undefined, sessionId: string, requestedPreset?: string,
) {
  const rawRoot = resolveUnscopedRootDir(config?.rootDir)
  const root = await realpath(rawRoot).catch(() => rawRoot)
  const agent = await resolveLiveAgent(ctx, sessionId)
  if ((agent?.session?.header?.agentPreset ?? undefined) !== (requestedPreset ?? undefined)) return
  const cwd: string | undefined = agent?.session?.header?.cwd
  if (!cwd || !isDirectChildOfUnscopedRoot(cwd, [root, rawRoot])) return
  const dir = path.normalize(cwd).replace(/[\\/]+$/, '')
  const stat = await lstat(dir).catch(() => undefined)
  if (!stat?.isDirectory() || stat.isSymbolicLink()) return
  if (await realpath(path.dirname(dir)).catch(() => undefined) !== root) return
  if (isAgentSessionBlank(ctx, agent)) return { sessionId, cwd, agent }
}

function readAgentModelSelection(agent: any): ModelSelectionSnapshot | undefined {
  let raw: any
  try {
    raw =
      agent?.model?.recordedSelection?.() ??
      agent?.model?.current?.() ??
      agent?.model?.currentSelection?.() ??
      agent?.model?.selection
  } catch {
    raw = undefined
  }
  if (!raw || typeof raw.provider !== 'string' || typeof raw.model !== 'string') {
    return undefined
  }
  return {
    provider: raw.provider,
    model: raw.model,
    ...(typeof raw.reasoningEffort === 'string' ? { reasoningEffort: raw.reasoningEffort } : {}),
  }
}

async function writeAgentModelSelection(
  ctx: Record<string, any>,
  agent: any,
  selection: ModelSelectionSnapshot,
): Promise<void> {
  const current = readAgentModelSelection(agent)
  if (
    current &&
    current.provider === selection.provider &&
    current.model === selection.model &&
    (current.reasoningEffort ?? undefined) === (selection.reasoningEffort ?? undefined)
  ) {
    return
  }
  if (typeof agent?.model?.select === 'function') {
    agent.model.select(selection)
    return
  }
  const sessionController = getService(ctx, 'sessionController')
  if (typeof sessionController?.selectModel === 'function') {
    await sessionController.selectModel({
      sessionId: agent.id,
      ...selection,
    })
  }
}

async function applyBaselineToBlankSource(
  ctx: Record<string, any>,
  sourceAgent: any,
  baseline: RestoreBaseline | undefined,
): Promise<void> {
  if (!sourceAgent || !baseline || !isAgentSessionBlank(ctx, sourceAgent)) return

  if (baseline.modelSelection) {
    await writeAgentModelSelection(ctx, sourceAgent, baseline.modelSelection)
  }
  if (typeof baseline.planActive === 'boolean') {
    await writeAgentPlanActive(ctx, sourceAgent, baseline.planActive)
  }
  const permissionPresets = getAgentService(ctx, sourceAgent, 'permissionPresets')
  if (
    typeof baseline.permissionPreset === 'string' &&
    baseline.permissionPreset.length > 0 &&
    baseline.permissionPreset !== 'custom' &&
    typeof permissionPresets?.set === 'function'
  ) {
    permissionPresets.set(sourceAgent.session, baseline.permissionPreset)
  }
}

export async function executeMaterializeOrRestore(
  ctx: Record<string, any>,
  config: UnscopedHostConfig | undefined,
  rawRequest: unknown,
): Promise<{ status: number; body: Record<string, unknown> }> {
  let req: Required<Pick<MaterializeRequest, 'mode'>> & MaterializeRequest
  try {
    req = parseMaterializeRequest(rawRequest)
  } catch (err: unknown) {
    if (err instanceof BadRequestError) {
      return { status: 400, body: { ok: false, code: err.code, message: err.message } }
    }
    throw err
  }

  const sourceAgent = req.sourceSessionId
    ? await resolveLiveAgent(ctx, req.sourceSessionId)
    : undefined
  const sourceIsBlank = sourceAgent !== undefined && isAgentSessionBlank(ctx, sourceAgent)

  if (req.mode === 'restore') {
    if (sourceIsBlank) {
      await applyBaselineToBlankSource(ctx, sourceAgent, req.restoreBaseline)
    }
    return { status: 200, body: { ok: true, mode: 'restore' } }
  }

  const uniqueReceiptIds = req.receiptIds ? [...new Set(req.receiptIds)] : []
  const fileUploads = getService(ctx, 'fileUploads')
  const resolvedAttachments = new Map<string, unknown>()

  if (uniqueReceiptIds.length > 0) {
    if (!sourceAgent || !sourceIsBlank || typeof fileUploads?.resolve !== 'function') {
      return {
        status: 400,
        body: {
          ok: false,
          code: 'invalid-receipt',
          message: 'Staged attachments require a live blank source session',
        },
      }
    }
    for (const receiptId of uniqueReceiptIds) {
      const staged = fileUploads.resolve(sourceAgent, receiptId)
      if (staged === undefined) {
        return {
          status: 400,
          body: {
            ok: false,
            code: 'invalid-receipt',
            message: `Receipt "${receiptId}" is not staged on the source session`,
          },
        }
      }
      resolvedAttachments.set(receiptId, staged)
    }
  }

  const existing = req.reuseSessionId
    ? await reusableTarget(ctx, config, req.reuseSessionId, req.agentPreset)
    : undefined
  const sessionController = getService(ctx, 'sessionController')
  if (!existing && typeof sessionController?.create !== 'function') {
    return {
      status: 500,
      body: {
        ok: false,
        code: 'materialize-failed',
        message: 'sessionController.create is unavailable',
      },
    }
  }

  const cwd = existing?.cwd ?? await allocateUnscopedSessionDir({ rootDir: config?.rootDir })
  let committed = false
  try {
    // A retry already has a composed agent. Creating again can mint a second session.
    const created = existing ?? await sessionController.create({
      cwd,
      ...(req.agentPreset !== undefined ? { agentPreset: req.agentPreset } : {}),
    })
    const targetSessionId: string = created.sessionId
    const targetAgent = existing?.agent ?? await resolveLiveAgent(ctx, targetSessionId)

    const receiptMap: Record<string, string> = {}
    if (uniqueReceiptIds.length > 0) {
      if (!targetAgent || typeof fileUploads?.stage !== 'function') {
        throw new Error('fileUploads.stage is unavailable for target session')
      }
      for (const [oldId, staged] of resolvedAttachments.entries()) {
        receiptMap[oldId] = fileUploads.stage(targetAgent, staged)
      }
    }

    if (sourceIsBlank && targetAgent) {
      const sourceModel = readAgentModelSelection(sourceAgent)
      if (sourceModel) {
        await writeAgentModelSelection(ctx, targetAgent, sourceModel)
      }

      const planWanted = await readAgentPlanActive(ctx, sourceAgent)
      if (planWanted || existing) {
        await writeAgentPlanActive(ctx, targetAgent, planWanted)
      }

      const sourcePerms = getAgentService(ctx, sourceAgent, 'permissionPresets')
      const targetPerms = getAgentService(ctx, targetAgent, 'permissionPresets')
      if (
        typeof sourcePerms?.current === 'function' &&
        typeof targetPerms?.set === 'function'
      ) {
        const preset = sourcePerms.current(sourceAgent.session)
        if (typeof preset === 'string' && preset.length > 0 && preset !== 'custom') {
          targetPerms.set(targetAgent.session, preset)
        }
      }
    }

    committed = true

    if (sourceIsBlank && req.restoreBaseline) {
      await applyBaselineToBlankSource(ctx, sourceAgent, req.restoreBaseline).catch(() => {})
    }

    return {
      status: 200,
      body: {
        ok: true,
        mode: 'materialize',
        sessionId: targetSessionId,
        cwd,
        receiptMap,
      },
    }
  } catch (err: unknown) {
    if (!existing && !committed) {
      await rm(cwd, { recursive: true, force: true }).catch(() => {})
    }
    if (err instanceof BadRequestError) {
      return { status: 400, body: { ok: false, code: err.code, message: err.message } }
    }
    const message = err instanceof Error ? err.message : String(err)
    return { status: 500, body: { ok: false, code: 'materialize-failed', message } }
  }
}
