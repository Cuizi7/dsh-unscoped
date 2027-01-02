import { en, type LocaleKey } from './locales.js'
import {
  DELETE_SESSION_PATH,
  MATERIALIZE_PATH,
  type MaterializeRequest,
  type MaterializeResponse,
  type ModelSelectionSnapshot,
  type RestoreBaseline,
} from './shared.js'

export interface DraftControllerDeps {
  readonly sessions: {
    readonly list: {
      subscribe?(listener: () => void): () => void
      getSnapshot(): {
        readonly ids: readonly string[]
        readonly byId: Record<string, any>
      }
    }
    binding(sessionId: string): { readonly session: any } | undefined
    retain?(
      sessionId: string,
      options: { readonly source: string },
    ): {
      readonly binding: { readonly session: any }
      readonly ready?: Promise<unknown>
      release(): void
    }
  }
  readonly workspaces: {
    readonly list: {
      getSnapshot(): {
        readonly phase: string
        readonly archivedSessionIds?: readonly string[]
        readonly items: readonly {
          readonly workspaceId: string
          readonly sessionIds: readonly string[]
        }[]
      }
    }
  }
  readonly uiWorkspace: {
    openSession(target: string): void
    openWorkspace(
      workspaceId: string,
      beforeOpen?: (sessionId: string) => void,
      options?: { readonly agentPreset?: string },
    ): Promise<void>
    startSession(workspaceId?: string, options?: Record<string, unknown>): void
  }
  readonly listSyncTimeoutMs?: number
  readonly getActivePanelId?: () => string | null
  readonly selectPanel?: (panelId: string) => void
  readonly onNotifyError?: (message: string) => void
  readonly t?: (key: LocaleKey) => string
  readonly fetchImpl?: typeof fetch
}

export interface UnscopedDraftSnapshot {
  readonly unscopedActive: boolean
  readonly materializing: boolean
  readonly carrierSessionId?: string
}

interface RecordedSubmission {
  readonly input: Record<string, any>
  readonly handle: { readonly requestId: string; abandon(): void }
}

function readProjection(session: any, key: string): any {
  try {
    return session?.projections?.faceOf?.(key)?.getSnapshot?.()
  } catch {
    return undefined
  }
}

function captureSessionBaseline(session: any): RestoreBaseline {
  const modelProj = readProjection(session, 'modelSelection')
  const rawModel = modelProj?.next ?? modelProj?.lastUsed ?? null
  const modelSelection: ModelSelectionSnapshot | null =
    rawModel && typeof rawModel.provider === 'string' && typeof rawModel.model === 'string'
      ? {
          provider: rawModel.provider,
          model: rawModel.model,
          ...(typeof rawModel.reasoningEffort === 'string'
            ? { reasoningEffort: rawModel.reasoningEffort }
            : {}),
        }
      : null

  const planProj = readProjection(session, 'plan')
  const planActive =
    typeof planProj?.pending === 'boolean'
      ? planProj.pending
        ? !Boolean(planProj.active)
        : Boolean(planProj.active)
      : Boolean(planProj?.active ?? false)

  const permProj = readProjection(session, 'permissions')
  const permissionPreset =
    typeof permProj?.currentValue === 'string' ? permProj.currentValue : null

  return {
    modelSelection,
    planActive,
    permissionPreset,
  }
}

function readSessionAgentPreset(session: any): string | undefined {
  const raw = readProjection(session, 'agentPreset')
  if (typeof raw === 'string' && raw.trim().length > 0) return raw.trim()
  if (typeof raw?.currentValue === 'string' && raw.currentValue.trim().length > 0) {
    return raw.currentValue.trim()
  }
  return undefined
}

function sameBaseline(a: RestoreBaseline | undefined, b: RestoreBaseline | undefined): boolean {
  if (!a || !b) return a === b
  const ma = a.modelSelection ?? null
  const mb = b.modelSelection ?? null
  const sameModel =
    ma === mb ||
    (ma !== null &&
      mb !== null &&
      ma.provider === mb.provider &&
      ma.model === mb.model &&
      (ma.reasoningEffort ?? undefined) === (mb.reasoningEffort ?? undefined))
  return (
    sameModel &&
    Boolean(a.planActive) === Boolean(b.planActive) &&
    (a.permissionPreset ?? null) === (b.permissionPreset ?? null)
  )
}

export class UnscopedDraftController {
  private readonly deps: DraftControllerDeps
  private readonly listeners = new Set<() => void>()
  private readonly patchedSessions = new Map<
    any,
    {
      readonly beginSubmission: any
      readonly prompt: any
    }
  >()
  private readonly recordedSubmissions = new Map<string, RecordedSubmission>()
  private readonly originalStartSession: DraftControllerDeps['uiWorkspace']['startSession']

  private snapshot: UnscopedDraftSnapshot = {
    unscopedActive: false,
    materializing: false,
    carrierSessionId: undefined,
  }
  private activeSessionId: string | undefined
  private activeWasUngrouped = false
  private capturedBaseline: RestoreBaseline | undefined
  private pendingInheritUnscoped = false
  private pendingMaterialized?: {
    readonly carrierSessionId: string
    readonly sessionId: string
    readonly cwd: string
  }
  private materializeAbort?: AbortController
  private promptingTarget = false
  private deferredActiveSessionId?: string
  private inFlightMaterialize = false
  private disposed = false

  constructor(deps: DraftControllerDeps) {
    this.deps = deps
    const uiWorkspace = deps.uiWorkspace
    const origStart = uiWorkspace.startSession
    this.originalStartSession = origStart

    uiWorkspace.startSession = (workspaceId?: string, options?: Record<string, unknown>) => {
      if (this.disposed) {
        origStart.call(uiWorkspace, workspaceId, options)
        return
      }
      if (workspaceId !== undefined) {
        this.pendingInheritUnscoped = false
        if (this.snapshot.unscopedActive) {
          void this.restoreCarrierBaselineIfDirty()
          this.leaveUnscoped()
        }
      } else if (this.activeWasUngrouped || (this.activeSessionId && this.isNonBlankUngrouped(this.activeSessionId))) {
        this.pendingInheritUnscoped = true
      } else if (!this.snapshot.unscopedActive) {
        this.pendingInheritUnscoped = false
      }
      origStart.call(uiWorkspace, workspaceId, options)
    }
  }

  getSnapshot(): UnscopedDraftSnapshot {
    return this.snapshot
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  syncActiveSession(sessionId: string | undefined): void {
    if (this.disposed) return
    const prevWasUngrouped =
      this.activeWasUngrouped || Boolean(this.activeSessionId && this.isNonBlankUngrouped(this.activeSessionId))
    this.activeSessionId = sessionId
    if (this.inFlightMaterialize) {
      this.deferredActiveSessionId = sessionId
      return
    }
    this.activeWasUngrouped = Boolean(sessionId && this.isNonBlankUngrouped(sessionId))
    if (!sessionId) {
      if (
        (this.pendingInheritUnscoped || prevWasUngrouped || this.snapshot.unscopedActive) &&
        this.deps.workspaces.list.getSnapshot().items.length > 0
      ) {
        this.recoverUnscoped()
      } else if (this.snapshot.unscopedActive) {
        this.leaveUnscoped()
      }
      return
    }

    if (!this.isSessionBlank(sessionId)) {
      this.pendingInheritUnscoped = false
      if (this.snapshot.unscopedActive) {
        void this.restoreCarrierBaselineIfDirty()
        this.leaveUnscoped()
      }
      return
    }

    if (this.pendingInheritUnscoped) {
      this.recoverUnscoped(sessionId)
      return
    }

    if (this.snapshot.unscopedActive) {
      if (!this.isWorkspaceBackedBlank(sessionId)) {
        this.recoverUnscoped()
        return
      }
      this.bindCarrierSession(sessionId)
      this.updateSnapshot({
        unscopedActive: true,
        materializing: this.inFlightMaterialize,
        carrierSessionId: sessionId,
      })
    }
  }

  private recoverUnscoped(sessionId?: string): void {
    const prevPanelId = this.deps.getActivePanelId?.() ?? null
    this.pendingInheritUnscoped = false
    void this.activateUnscoped(sessionId).then(() => {
      // openWorkspace reveals Conversation after beforeOpen, so restore the panel once it settles.
      if (!this.disposed && prevPanelId !== null) this.deps.selectPanel?.(prevPanelId)
    }, () => {
      // DSH already reports creation failures. Don't carry the failed choice into the next draft.
      if (!this.pendingInheritUnscoped) return
      this.pendingInheritUnscoped = false
      if (this.snapshot.unscopedActive) this.leaveUnscoped()
    })
  }

  private t(key: LocaleKey): string {
    return this.deps.t?.(key) ?? en[key]
  }

  async activateUnscoped(currentSessionId?: string): Promise<void> {
    if (this.disposed || this.inFlightMaterialize) return
    const wsSnapshot = this.deps.workspaces.list.getSnapshot()
    const targetCarrier = currentSessionId ?? this.activeSessionId

    if (targetCarrier && this.isWorkspaceBackedBlank(targetCarrier)) {
      this.bindCarrierSession(targetCarrier)
      this.updateSnapshot({
        unscopedActive: true,
        materializing: this.inFlightMaterialize,
        carrierSessionId: targetCarrier,
      })
      return
    }

    const firstWorkspaceId = wsSnapshot.items[0]?.workspaceId
    if (!firstWorkspaceId) {
      this.deps.onNotifyError?.(this.t('error.addWorkspaceFirst'))
    } else {
      this.pendingInheritUnscoped = true
      await this.deps.uiWorkspace.openWorkspace(firstWorkspaceId, (sid) => {
        if (this.disposed || this.inFlightMaterialize) return
        this.pendingInheritUnscoped = false
        this.bindCarrierSession(sid)
        this.updateSnapshot({
          unscopedActive: true,
          materializing: false,
          carrierSessionId: sid,
        })
      })
    }
  }

  async selectWorkspace(
    workspaceId: string,
    pickInHero: (workspaceId: string) => void,
  ): Promise<void> {
    if (this.disposed || this.inFlightMaterialize) return
    this.pendingInheritUnscoped = false
    const wasUnscoped = this.snapshot.unscopedActive
    if (wasUnscoped) {
      await this.restoreCarrierBaselineIfDirty()
    }
    if (this.disposed || this.inFlightMaterialize) return

    this.leaveUnscoped()
    pickInHero(workspaceId)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.activeWasUngrouped = false
    this.deps.uiWorkspace.startSession = this.originalStartSession
    this.listeners.clear()
    this.leaveUnscoped()
  }

  private unpatchSession(session: any): void {
    const originals = this.patchedSessions.get(session)
    if (!originals) return
    if (originals.beginSubmission !== undefined) session.beginSubmission = originals.beginSubmission
    session.prompt = originals.prompt
    this.patchedSessions.delete(session)
    this.recordedSubmissions.clear()
  }

  private abandonPendingMaterialized(): void {
    if (!this.pendingMaterialized) return
    const targetId = this.pendingMaterialized.sessionId
    this.pendingMaterialized = undefined
    const fetchFn = this.deps.fetchImpl ?? globalThis.fetch
    void fetchFn(DELETE_SESSION_PATH, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: targetId, onlyIfBlank: true }),
    }).catch(() => {})
  }

  private leaveUnscoped(): void {
    this.materializeAbort?.abort()
    // An in-flight target may still accept the first turn. Wait for its result
    // before deciding whether the blank target can be reclaimed.
    if (!this.promptingTarget) this.abandonPendingMaterialized()
    for (const session of this.patchedSessions.keys()) this.unpatchSession(session)
    this.capturedBaseline = undefined
    this.updateSnapshot({ unscopedActive: false, materializing: false, carrierSessionId: undefined })
  }

  private async waitForSessionCatalogued(sessionId: string, signal: AbortSignal): Promise<void> {
    const list = this.deps.sessions.list
    const present = () => list.getSnapshot().byId[sessionId] !== undefined
    signal.throwIfAborted()
    if (this.disposed) throw new Error(this.t('error.syncAborted'))
    if (present() || typeof list.subscribe !== 'function') return

    let unsubscribe: (() => void) | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    const subscribe = list.subscribe.bind(list)
    let abort: () => void
    try {
      await new Promise<void>((resolve, reject) => {
        abort = () => reject(new Error(this.t('error.syncAborted')))
        signal.addEventListener('abort', abort, { once: true })
        timer = setTimeout(() => reject(new Error(
          this.t('error.syncTimeout'),
        )), this.deps.listSyncTimeoutMs ?? 8_000)
        const check = () => { if (present()) resolve() }
        unsubscribe = subscribe(check)
        check()
      })
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort!)
      unsubscribe?.()
    }
  }

  private updateSnapshot(next: UnscopedDraftSnapshot): void {
    if (
      this.snapshot.unscopedActive === next.unscopedActive &&
      this.snapshot.materializing === next.materializing &&
      this.snapshot.carrierSessionId === next.carrierSessionId
    ) {
      return
    }
    this.snapshot = next
    for (const listener of [...this.listeners]) {
      listener()
    }
  }

  private isSessionBlank(sessionId: string): boolean {
    const binding = this.deps.sessions.binding(sessionId)
    const snap = binding?.session?.getSnapshot?.()
    if (typeof snap?.blank === 'boolean') return snap.blank
    const summary = this.deps.sessions.list.getSnapshot().byId[sessionId]
    return typeof summary?.blank === 'boolean' ? summary.blank : true
  }

  private isWorkspaceBackedBlank(sessionId: string): boolean {
    const wsSnapshot = this.deps.workspaces.list.getSnapshot()
    return this.isSessionBlank(sessionId) &&
      !(wsSnapshot.archivedSessionIds ?? []).includes(sessionId) &&
      wsSnapshot.items.some((ws) => ws.sessionIds.includes(sessionId))
  }

  private isNonBlankUngrouped(sessionId: string): boolean {
    if (this.isSessionBlank(sessionId)) return false
    const items = this.deps.workspaces.list.getSnapshot().items
    return !items.some((ws) => ws.sessionIds.includes(sessionId))
  }

  private bindCarrierSession(sessionId: string): void {
    if (this.snapshot.carrierSessionId && this.snapshot.carrierSessionId !== sessionId) {
      void this.restoreCarrierBaselineIfDirty()
      this.abandonPendingMaterialized()
      this.capturedBaseline = undefined
    }
    const binding = this.deps.sessions.binding(sessionId)
    const session = binding?.session
    for (const old of this.patchedSessions.keys()) {
      if (old !== session) this.unpatchSession(old)
    }
    if (!session) return

    if (this.snapshot.carrierSessionId !== sessionId || this.capturedBaseline === undefined) {
      this.capturedBaseline = captureSessionBaseline(session)
    }
    this.ensureSessionPatched(sessionId, session)
  }

  private async restoreCarrierBaselineIfDirty(): Promise<void> {
    const carrierId = this.snapshot.carrierSessionId
    const baseline = this.capturedBaseline
    if (!carrierId || !baseline) return
    const session = this.deps.sessions.binding(carrierId)?.session
    if (session && sameBaseline(captureSessionBaseline(session), baseline)) {
      return
    }
    await this.postMaterialize({
      mode: 'restore',
      sourceSessionId: carrierId,
      restoreBaseline: baseline,
    }).catch(() => {})
  }

  private async postMaterialize(
    payload: MaterializeRequest,
    signal?: AbortSignal,
  ): Promise<MaterializeResponse> {
    const fetchFn = this.deps.fetchImpl ?? globalThis.fetch
    const response = await fetchFn(MATERIALIZE_PATH, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      ...(signal ? { signal } : {}),
    })
    let body: any = null
    try {
      body = await response.json()
    } catch {
      body = null
    }
    if (!response.ok || !body?.ok) {
      throw new Error(body?.message ?? `${this.t('error.materializeFailed')} (HTTP ${response.status})`)
    }
    return body as MaterializeResponse
  }

  private ensureSessionPatched(sessionId: string, session: any): void {
    if (this.patchedSessions.has(session)) return
    const origBeginSubmission =
      typeof session.beginSubmission === 'function'
        ? session.beginSubmission.bind(session)
        : undefined
    const origPrompt = session.prompt.bind(session)

    this.patchedSessions.set(session, {
      beginSubmission: session.beginSubmission,
      prompt: session.prompt,
    })

    if (origBeginSubmission) {
      session.beginSubmission = (input: Record<string, any>) => {
        const handle = origBeginSubmission(input)
        if (
          !this.disposed &&
          this.snapshot.unscopedActive &&
          this.snapshot.carrierSessionId === sessionId &&
          session.getSnapshot?.()?.blank !== false
        ) {
          this.recordedSubmissions.set(handle.requestId, { input, handle })
        }
        return handle
      }
    }

    session.prompt = async (
      content: readonly Record<string, any>[],
      mode: 'queue' | 'steer',
      signal?: AbortSignal,
      requestId?: string,
    ) => {
      const shouldIntercept =
        !this.disposed &&
        this.snapshot.unscopedActive &&
        this.snapshot.carrierSessionId === sessionId &&
        session.getSnapshot?.()?.blank !== false

      if (!shouldIntercept) {
        return origPrompt(content, mode, signal, requestId)
      }

      const recorded = requestId ? this.recordedSubmissions.get(requestId) : undefined
      if (requestId) this.recordedSubmissions.delete(requestId)

      if (this.inFlightMaterialize) {
        recorded?.handle.abandon()
        throw new Error(this.t('error.materializing'))
      }

      const cancellation = new AbortController()
      this.materializeAbort = cancellation
      const syncSignal = signal ? AbortSignal.any([signal, cancellation.signal]) : cancellation.signal
      this.inFlightMaterialize = true
      this.updateSnapshot({ ...this.snapshot, materializing: true })

      let targetSub: { requestId: string; abandon?(): void } | undefined
      let retainedRef: { release(): void; binding: { session: any }; ready?: Promise<unknown> } | undefined
      try {
        const receiptIds = content
          .filter((part) => typeof part.receiptId === 'string' && part.receiptId.length > 0)
          .map((part) => part.receiptId as string)
        const agentPreset = readSessionAgentPreset(session)
        const baseline = this.capturedBaseline

        const mat = await this.postMaterialize(
          {
            mode: 'materialize',
            ...(this.pendingMaterialized?.carrierSessionId === sessionId
              ? { reuseSessionId: this.pendingMaterialized.sessionId }
              : {}),
            sourceSessionId: sessionId,
            ...(agentPreset ? { agentPreset } : {}),
            ...(receiptIds.length > 0 ? { receiptIds } : {}),
          },
          signal,
        )
        if (mat.mode !== 'materialize') {
          throw new Error(this.t('error.materializeFailed'))
        }

        this.pendingMaterialized = { carrierSessionId: sessionId, sessionId: mat.sessionId, cwd: mat.cwd }
        if (cancellation.signal.aborted) this.abandonPendingMaterialized()
        await this.waitForSessionCatalogued(mat.sessionId, syncSignal)
        syncSignal.throwIfAborted()

        const rewrittenContent = content.map((part) =>
          typeof part.receiptId === 'string' && mat.receiptMap[part.receiptId]
            ? { ...part, receiptId: mat.receiptMap[part.receiptId] }
            : part,
        )

        if (typeof this.deps.sessions.retain === 'function') {
          retainedRef = this.deps.sessions.retain(mat.sessionId, {
            source: 'workspaceOperation',
          })
        }
        const targetSession =
          retainedRef?.binding?.session ?? this.deps.sessions.binding(mat.sessionId)?.session
        if (!targetSession) {
          throw new Error(`${this.t('error.bindingUnavailable')} (${mat.sessionId})`)
        }

        let switched = false
        const commitSwitchAndClearSource = () => {
          if (switched) return
          switched = true
          this.pendingMaterialized = undefined
          if (cancellation.signal.aborted) {
            recorded?.handle.abandon()
            recorded?.input.onAccept?.()
            return
          }
          this.unpatchSession(session)
          if (baseline && !sameBaseline(captureSessionBaseline(session), baseline)) {
            void this.postMaterialize({
              mode: 'restore',
              sourceSessionId: sessionId,
              restoreBaseline: baseline,
            }).catch(() => {})
          }
          this.capturedBaseline = undefined
          this.activeSessionId = mat.sessionId
          this.updateSnapshot({
            unscopedActive: false,
            materializing: false,
            carrierSessionId: undefined,
          })
          recorded?.handle.abandon()
          recorded?.input.onAccept?.()
          this.deps.uiWorkspace.openSession(mat.sessionId)
        }

        if (recorded && typeof targetSession.beginSubmission === 'function') {
          targetSub = targetSession.beginSubmission({
            mode: recorded.input.mode,
            text: recorded.input.text,
            attachments: recorded.input.attachments,
            onAccept: () => {
              commitSwitchAndClearSource()
            },
            onRetire: recorded.input.onRetire,
          })
        }

        this.promptingTarget = true
        const result = await targetSession.prompt(rewrittenContent, mode, signal, targetSub?.requestId)
        if (!result?.ok) {
          throw new Error(result?.error?.message || result?.error?.code || this.t('error.sendFailed'))
        }
        commitSwitchAndClearSource()
        return result
      } catch (err: unknown) {
        targetSub?.abandon?.()
        recorded?.handle.abandon()
        this.updateSnapshot({ ...this.snapshot, materializing: false })
        throw new Error(err instanceof Error ? err.message : String(err))
      } finally {
        this.promptingTarget = false
        this.materializeAbort = undefined
        this.inFlightMaterialize = false
        if (cancellation.signal.aborted) this.abandonPendingMaterialized()
        const deferred = this.deferredActiveSessionId
        this.deferredActiveSessionId = undefined
        retainedRef?.release()
        if (deferred && this.snapshot.unscopedActive) this.syncActiveSession(deferred)
      }
    }
  }
}
