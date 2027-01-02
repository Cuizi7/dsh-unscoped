import { lstat, opendir, readdir, realpath, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { resolveUnscopedRootDir } from './allocator.js'
import { getService, type UnscopedHostConfig } from './materialize.js'
import {
  findManagedChildDirName,
  isDirectChildOfUnscopedRoot,
  isValidManagedDirName,
  type CleanupResponse,
  type DeleteSessionResponse,
  type ResidualDirItem,
  type ResidualLinkedSession,
  type StatusResponse,
} from './shared.js'

const ABANDONED_BLANK_GRACE_MS = 60_000
const MAX_ENTRIES = 10_000
const MAX_PREFETCHED_DIRS = 1_000
type Context = Record<string, any>
type Options = {
  env?: NodeJS.ProcessEnv
  nowMs?: number
  explicitDeleteIds?: Set<string>
}
type Root = { exists: boolean; rootDir: string; rawRootDir: string }
type Header = {
  id: string
  cwd?: string
  origin?: string
  parentSession?: string
  createdAt?: number | string
  updatedAt?: number | string
  title?: string
}
type Catalog = {
  headers: Map<string, Header>
  live: Map<string, any>
  archived: Set<string>
  rootsWithLiveChildren: Set<string>
  aliasTargets: Set<string>
  byDir: Map<string, Header[]>
}

export function createSerialQueue(): <T>(fn: () => Promise<T>) => Promise<T> {
  let tail = Promise.resolve()
  return fn => {
    const result = tail.then(fn)
    tail = result.then(() => {}, () => {})
    return result
  }
}

function failure(status: number, code: string, message: string) {
  return { status, body: { ok: false as const, code, message } }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function resolveRoot(config: UnscopedHostConfig | undefined, options: Options): Promise<Root> {
  const rawRootDir = resolveUnscopedRootDir(config?.rootDir, options.env)
  const st = await statIfPresent(rawRootDir)
  if (!st) return { exists: false, rootDir: await canonicalizeNonExistentPath(rawRootDir), rawRootDir }
  if (!st.isDirectory() || st.isSymbolicLink()) throw new Error('Unscoped root must be a non-symlink directory')
  return { exists: true, rootDir: await realpath(rawRootDir), rawRootDir }
}

async function canonicalizeNonExistentPath(targetPath: string): Promise<string> {
  const missing: string[] = []
  let current = targetPath
  while (true) {
    try {
      const ancestor = await realpath(current)
      return path.join(ancestor, ...missing.reverse())
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error
      const parent = path.dirname(current)
      if (parent === current) throw error
      missing.push(path.basename(current))
      current = parent
    }
  }
}

function liveSession(ctx: Context, id: string) {
  return getService(ctx, 'sessions')?.get?.(id) ?? getService(ctx, 'agents')?.get?.(id)?.session
}

function emitSessionRemoved(ctx: Context, sessionId: string): void {
  try {
    const emit = ctx.emit
    if (typeof emit === 'function') emit.call(ctx, 'api-session/removed', sessionId)
  } catch {
    // Some test and host proxies intentionally omit optional emitters.
  }
}

async function collectCatalog(ctx: Context, root: Root, excluded = new Set<string>()): Promise<Catalog> {
  const headers = new Map<string, Header>()
  const live = new Map<string, any>()
  const byDir = new Map<string, Header[]>()
  for (const item of await getService(ctx, 'sessionPersistence')?.list?.() ?? []) {
    const header = item?.header ?? item
    if (header?.id) headers.set(header.id, header)
  }
  for (const agent of getService(ctx, 'agents')?.list?.() ?? []) {
    if (agent?.session?.header) live.set(agent.session.header.id, agent.session)
  }
  for (const session of getService(ctx, 'sessions')?.list?.() ?? []) {
    const header = session?.header ?? session
    if (header?.id) live.set(header.id, session)
  }
  for (const [id, session] of live) headers.set(id, session.header ?? session)
  for (const id of excluded) headers.delete(id)

  const roots = [root.rootDir, root.rawRootDir]
  const rootsWithLiveChildren = new Set<string>()
  const aliasTargets = new Set<string>()
  const canonicalNames = new Map<string, string | undefined>()
  for (const header of headers.values()) {
    // DSH deletes side and subagent descendants together with their root,
    // even when they run outside the root session's working directory.
    if (isChild(header) && (live.has(header.id) || liveSession(ctx, header.id))) {
      const ancestor = rootAncestor(header, headers)
      if (ancestor) rootsWithLiveChildren.add(ancestor.id)
    }
    if (!header.cwd || !path.isAbsolute(header.cwd)) continue
    const lexical = findManagedChildDirName(header.cwd, roots)
    if (root.exists && !canonicalNames.has(header.cwd)) {
      const canonical = await realpath(header.cwd).catch(() => undefined)
      canonicalNames.set(header.cwd, findManagedChildDirName(canonical, roots))
    }
    const resolved = canonicalNames.get(header.cwd)
    // A symlink or alternate case inside the root can point at a different
    // entry. Protect the destination without treating it as the alias owner.
    if (lexical && resolved && lexical !== resolved) aliasTargets.add(resolved)
    const name = lexical ?? resolved
    if (!name) continue
    const group = byDir.get(name) ?? []
    group.push(header)
    byDir.set(name, group)
  }
  const archived = new Set<string>(getService(ctx, 'workspaceRegistry')?.archivedSessionIds ?? [])
  return { headers, live, archived, rootsWithLiveChildren, aliasTargets, byDir }
}

async function isSessionPositivelyBlank(ctx: Context, header: Header, listedSession?: any): Promise<boolean> {
  const session = liveSession(ctx, header.id) ?? listedSession
  const query = getService(ctx, 'sessionQuery')
  if (session) {
    try {
      const meta = query?.getListMetadata?.(session)
      if (typeof meta?.blank === 'boolean') return meta.blank
    } catch {
      // A live turn boundary is an independent proof when metadata is unavailable.
    }
    try {
      const boundary = getService(ctx, 'agents')?.turnBoundaryOf?.(session)
      return boundary?.openTurnStartSeq === null && boundary.lastTurn === 0
    } catch {
      return false
    }
  }

  if (typeof query?.observeSession !== 'function') return false
  try {
    const cached = getService(ctx, 'sessionProjections')?.getProjectionsFromCache?.(header, ['sessionListMetadata'])
    if (cached?.values?.sessionListMetadata?.blank === false) return false
  } catch {
    // A cache read failure still permits direct read-only observation.
  }
  let obs
  try {
    obs = await query.observeSession(header.id, { projectionMode: 'none' })
    return Array.isArray(obs?.events) && !obs.events.some(
      (event: any) => event?.type === 'turn/start' || event?.type === 'user/message',
    )
  } catch {
    return false
  } finally {
    if (typeof obs?.[Symbol.dispose] === 'function') obs[Symbol.dispose]()
    else obs?.dispose?.()
  }
}

function isChild(header: Header): boolean {
  return header.origin === 'subagent' || header.origin === 'side'
}

function rootAncestor(header: Header, headers: Map<string, Header>): Header | undefined {
  const seen = new Set<string>()
  let current: Header | undefined = header
  while (current && isChild(current)) {
    if (seen.has(current.id) || !current.parentSession) return undefined
    seen.add(current.id)
    current = headers.get(current.parentSession)
  }
  return current
}

const CORDIS_EFFECT_SYMBOL = Symbol.for('cordis.effect')
const CORDIS_ORIGINAL_SYMBOL = Symbol.for('cordis.original')
const CORDIS_ROOT_SYMBOL = Symbol.for('cordis.root')

function unwrapCordis<T>(value: T): any {
  return (value as any)?.[CORDIS_ORIGINAL_SYMBOL] ?? value
}

function findEffectWrapper(fiber: any, label: string): (() => unknown) | undefined {
  if (!fiber?._disposables) return undefined
  try {
    for (const wrapper of fiber._disposables as Iterable<unknown>) {
      if (typeof wrapper === 'function' && (wrapper as any)[CORDIS_EFFECT_SYMBOL]?.label === label) return wrapper as () => unknown
    }
  } catch {
    return undefined
  }
  return undefined
}

async function disposeLiveAgentByEffect(ctx: Context, memberId: string): Promise<boolean> {
  const fibers: any[] = []
  const addFiber = (fiber: any) => { if (fiber && !fibers.includes(fiber)) fibers.push(fiber) }
  const sessionController = getService(ctx, 'sessionController')
  const agentLoop = getService(ctx, 'agentLoop')
  addFiber(unwrapCordis(sessionController)?.ctx?.fiber)
  addFiber(unwrapCordis(agentLoop)?.ctx?.fiber)
  addFiber(unwrapCordis(agentLoop)?.runtime?.ctx?.fiber)
  try { for (const runtime of ctx?.registry?.values?.() ?? []) for (const fiber of runtime?.fibers ?? []) addFiber(fiber) } catch { /* optional registry */ }
  try { addFiber((ctx as any)?.[CORDIS_ROOT_SYMBOL]?.fiber) } catch { /* optional root */ }
  try { addFiber(ctx?.fiber) } catch { /* optional context fiber */ }
  try { addFiber(ctx?.fiber?.parent?.fiber) } catch { /* optional parent fiber */ }
  try { addFiber(sessionController?.ctx?.fiber) } catch { /* optional context chain */ }
  try { addFiber(agentLoop?.ctx?.fiber) } catch { /* optional context chain */ }

  const agents = getService(ctx, 'agents')
  const invoked = new Set<Function>()
  for (const kind of ['lifecycle', 'scope']) {
    const label = `agentLoop.${kind}(${memberId})`
    const wrapper = fibers.map(fiber => findEffectWrapper(fiber, label)).find(Boolean)
    if (!wrapper || invoked.has(wrapper)) continue
    invoked.add(wrapper)
    await wrapper()
    if (!agents?.get?.(memberId)) return true
  }
  const agent = agents?.get?.(memberId)
  if (!agent) return false
  const owner = typeof agent.scope?.dispose === 'function' ? agent.scope : agent
  const dispose = owner.dispose
  if (typeof dispose === 'function' && !invoked.has(dispose)) await dispose.call(owner)
  return agents?.get?.(memberId) === undefined
}

async function releaseLiveDeletionTree(ctx: Context, catalog: Catalog, rootId: string): Promise<Set<string>> {
  const children = new Map<string, Header[]>()
  for (const header of catalog.headers.values()) {
    if (!isChild(header) || !header.parentSession) continue
    const siblings = children.get(header.parentSession) ?? []
    siblings.push(header)
    children.set(header.parentSession, siblings)
  }
  const ordered: string[] = []
  const visiting = new Set<string>()
  const visit = (id: string) => {
    if (visiting.has(id)) return
    visiting.add(id)
    for (const child of children.get(id) ?? []) visit(child.id)
    ordered.push(id)
  }
  visit(rootId)
  const agents = getService(ctx, 'agents')
  for (const memberId of ordered) {
    agents?.get?.(memberId)?.cancel?.({ kind: 'disposed' })
  }
  const disposedLiveIds = new Set<string>()
  for (const memberId of ordered) {
    const liveAgent = agents?.get?.(memberId)
    const liveSessionEntry = getService(ctx, 'sessions')?.get?.(memberId)
    if (!liveAgent && !liveSessionEntry) continue
    if (await disposeLiveAgentByEffect(ctx, memberId)) disposedLiveIds.add(memberId)
  }
  return disposedLiveIds
}

function timestamp(value: number | string | undefined, fallback: number): number {
  const ms = typeof value === 'number' ? value : Date.parse(value ?? '')
  return Number.isFinite(ms) ? ms : fallback
}

async function classify(ctx: Context, catalog: Catalog, name: string, now: number) {
  if (catalog.aliasTargets.has(name)) return undefined
  const archived: ResidualLinkedSession[] = []
  const abandoned: ResidualLinkedSession[] = []
  for (const header of catalog.byDir.get(name) ?? []) {
    const { id } = header
    if (catalog.rootsWithLiveChildren.has(id)) return undefined
    if (isChild(header)) {
      const ancestor = rootAncestor(header, catalog.headers)
      if (catalog.live.has(id) || liveSession(ctx, id) || (ancestor && !catalog.archived.has(ancestor.id))) {
        return undefined
      }
      continue
    }
    const created = timestamp(header.createdAt, now)
    const linked = { sessionId: id, title: header.title ?? '', updatedAt: timestamp(header.updatedAt, created) }
    if (catalog.archived.has(id)) {
      archived.push(linked)
    } else if (now - created >= ABANDONED_BLANK_GRACE_MS &&
               await isSessionPositivelyBlank(ctx, header, catalog.live.get(id))) {
      abandoned.push({ ...linked, blank: true })
    } else {
      return undefined
    }
  }
  const kind = archived.length ? 'archived' : abandoned.length ? 'abandoned-blank' : 'orphan'
  return { kind, sessions: [...archived, ...abandoned] } as const
}

function sessionDetails(ctx: Context, catalog: Catalog, linked: ResidualLinkedSession): ResidualLinkedSession {
  const projections = getService(ctx, 'sessionProjections')
  const session = catalog.live.get(linked.sessionId)
  const keys = ['title', 'sessionListMetadata']
  let values
  try {
    values = session
      ? projections?.getProjections?.(session, keys)?.values
      : projections?.getProjectionsFromCache?.(catalog.headers.get(linked.sessionId), keys)?.values
  } catch {
    // Display metadata is optional and independent of the completed blank proof.
    return linked
  }
  return {
    ...linked,
    title: typeof values?.title === 'string' ? values.title : linked.title,
    updatedAt: Math.max(linked.updatedAt, values?.sessionListMetadata?.lastPromptAt ?? 0),
  }
}

async function measure(directory: string) {
  const pending = [directory]
  let bytes = 0
  let fileCount = 0
  let visited = 0
  while (pending.length) {
    const current = pending.pop()!
    const st = await statIfPresent(current)
    if (!st?.isDirectory() || st.isSymbolicLink()) continue
    for await (const entry of await opendir(current)) {
      if (++visited > MAX_ENTRIES) return { bytes, fileCount, truncated: true }
      const file = path.join(current, entry.name)
      const info = await statIfPresent(file)
      if (!info || info.isSymbolicLink()) continue
      if (info.isDirectory()) pending.push(file)
      if (info.isFile()) {
        fileCount++
        bytes += info.size
      }
    }
  }
  return { bytes, fileCount, truncated: false }
}

export async function executeStatusQuery(
  ctx: Context, config: UnscopedHostConfig | undefined, options: Options & { metaOnly?: boolean } = {},
): Promise<{ status: number; body: StatusResponse }> {
  const root = await resolveRoot(config, options)
  const { rootDir, rawRootDir } = root
  const homeDir = os.homedir()
  if (options.metaOnly) return { status: 200, body: { ok: true, metaOnly: true, rootDir, rawRootDir, homeDir } }
  const summary = {
    activeDirCount: 0, archivedDirCount: 0, abandonedBlankDirCount: 0, orphanDirCount: 0, reclaimableBytes: 0,
  }
  const items: ResidualDirItem[] = []
  if (root.exists) {
    const catalog = await collectCatalog(ctx, root)
    const now = options.nowMs ?? Date.now()
    for (const entry of await readdir(rootDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.isSymbolicLink() || !isValidManagedDirName(entry.name)) continue
      const dir = path.join(rootDir, entry.name)
      const st = await statIfPresent(dir)
      if (!st?.isDirectory() || st.isSymbolicLink()) continue
      const residual = await classify(ctx, catalog, entry.name, now)
      if (!residual) {
        summary.activeDirCount++
        continue
      }
      if (residual.kind === 'archived') summary.archivedDirCount++
      else if (residual.kind === 'abandoned-blank') summary.abandonedBlankDirCount++
      else summary.orphanDirCount++
      const size = await measure(dir)
      summary.reclaimableBytes += size.bytes
      const sessions = residual.sessions.map(item => sessionDetails(ctx, catalog, item))
      items.push({ dirName: entry.name, path: dir, kind: residual.kind, sessions, ...size, mtimeMs: st.mtimeMs })
    }
    items.sort((a, b) => b.mtimeMs - a.mtimeMs)
  }
  return { status: 200, body: { ok: true, rootDir, rawRootDir, homeDir, summary, items } }
}

async function statIfPresent(file: string) {
  try {
    return await lstat(file)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

const UNSAFE_TARGET = 'Refusing to remove non-directory or symbolic link'

async function checkedDirectory(root: Root, name: string) {
  const target = path.join(root.rootDir, name)
  const st = await statIfPresent(target)
  if (!st) return undefined
  if (!st.isDirectory() || st.isSymbolicLink()) throw new Error(UNSAFE_TARGET)
  if (await realpath(path.dirname(target)) !== root.rootDir || await realpath(target) !== target) {
    throw new Error('Managed directory path changed')
  }
  return st
}

async function removeDirectory(root: Root, name: string, original: Awaited<ReturnType<typeof checkedDirectory>>) {
  if (!original) return false
  const current = await checkedDirectory(root, name)
  if (!current) return false
  if (current.dev !== original.dev || current.ino !== original.ino) throw new Error('Managed directory replaced')
  await rm(path.join(root.rootDir, name), { recursive: true, force: true })
  return true
}

async function directDirectoryName(root: Root, cwd: string | undefined) {
  if (!cwd || !path.isAbsolute(cwd) || cwd.split(/[/\\]/).some(part => part === '..' || part === '.')) return
  const roots = [root.rootDir, root.rawRootDir]
  const candidate = path.resolve(cwd)
  if (!isValidManagedDirName(path.basename(candidate))) return
  const st = await statIfPresent(candidate)
  if (st && (!st.isDirectory() || st.isSymbolicLink())) return
  if (isDirectChildOfUnscopedRoot(cwd, roots)) return path.basename(candidate)
  if (!st) return
  const canonical = await realpath(candidate)
  if (isDirectChildOfUnscopedRoot(canonical, roots)) return path.basename(canonical)
}

function validRequest(value: unknown, keys: string[]): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) &&
    Object.keys(value).every(key => keys.includes(key))
}

function hasNativeSessionDelete(registry: any): boolean {
  return typeof registry?.canDeleteSessions === 'boolean'
}

async function deleteSessionThroughRegistry(
  ctx: Context,
  catalog: Catalog,
  id: string,
  options: {
    precondition?: () => Promise<boolean>
    explicitDeleteIds?: Set<string>
  } = {},
): Promise<readonly string[]> {
  const registry = getService(ctx, 'workspaceRegistry')
  const explicit = options.explicitDeleteIds
  explicit?.add(id)
  try {
    if (hasNativeSessionDelete(registry)) {
      return await registry.deleteSession(
        id,
        options.precondition ? { precondition: options.precondition } : undefined,
      )
    }
    const disposedLiveIds = await releaseLiveDeletionTree(ctx, catalog, id)
    const deletedSessionIds: readonly string[] = await registry.deleteSession(id)
    for (const deletedId of deletedSessionIds) {
      if (!disposedLiveIds.has(deletedId)) emitSessionRemoved(ctx, deletedId)
    }
    return deletedSessionIds
  } finally {
    explicit?.delete(id)
  }
}

export function installHostDeletionHooks(
  ctx: Context,
  config: UnscopedHostConfig | undefined,
  withLifecycleLock: <T>(fn: () => Promise<T>) => Promise<T>,
  explicitDeleteIds: Set<string>,
  options: Options = {},
): void {
  let on: unknown
  try {
    on = ctx?.on
  } catch {
    return
  }
  if (typeof on !== 'function') return
  const registerEvent = (event: string, listener: (...args: any[]) => unknown, label: string) => {
    if (typeof ctx.effect === 'function') {
      ctx.effect(() => (on as Function).call(ctx, event, listener), label)
    } else {
      (on as Function).call(ctx, event, listener)
    }
  }
  const prefetchedDirs = new Map<string, string>()

  const rememberDir = (sessionId: string, dirName: string) => {
    prefetchedDirs.delete(sessionId)
    prefetchedDirs.set(sessionId, dirName)
    while (prefetchedDirs.size > MAX_PREFETCHED_DIRS) {
      const oldest = prefetchedDirs.keys().next().value
      if (oldest === undefined) break
      prefetchedDirs.delete(oldest)
    }
  }

  const readHeader = async (sessionId: string): Promise<Header | undefined> => {
    const live = liveSession(ctx, sessionId)?.header
    if (live) return live
    const persistence = getService(ctx, 'sessionPersistence')
    if (typeof persistence?.stat === 'function') {
      const snapshot = await persistence.stat(sessionId).catch(() => undefined)
      const header = snapshot?.header ?? snapshot
      if (header?.id) return header
    }
    return undefined
  }

  const onSessionStop = async (request: { readonly sessionIds?: readonly string[] } | undefined) => {
    const sessionIds = request?.sessionIds
    if (!Array.isArray(sessionIds) || sessionIds.length === 0) return
    if (explicitDeleteIds.has(sessionIds[0])) return
    try {
      const root = await resolveRoot(config, options)
      if (!root.exists) return
      for (const sessionId of sessionIds) {
        if (typeof sessionId !== 'string' || !sessionId || explicitDeleteIds.has(sessionId)) continue
        const header = await readHeader(sessionId)
        const dirName = await directDirectoryName(root, header?.cwd)
        if (dirName) rememberDir(sessionId, dirName)
      }
    } catch {
      // Prefetch is best-effort; never block DSH's session-stop lifecycle.
    }
  }

  const onSessionUnarchiving = (request: { readonly sessionId?: string } | undefined) => {
    if (typeof request?.sessionId === 'string') prefetchedDirs.delete(request.sessionId)
  }

  const onSessionDeleted = async (request: { readonly sessionIds?: readonly string[] } | undefined) => {
    const sessionIds = request?.sessionIds
    if (!Array.isArray(sessionIds) || sessionIds.length === 0) return
    const isExplicit = explicitDeleteIds.has(sessionIds[0])
    const candidateDirs = new Set<string>()
    for (const sessionId of sessionIds) {
      const dirName = prefetchedDirs.get(sessionId)
      prefetchedDirs.delete(sessionId)
      if (!isExplicit && !explicitDeleteIds.has(sessionId) && dirName) {
        candidateDirs.add(dirName)
      }
    }
    if (candidateDirs.size === 0) return

    await withLifecycleLock(async () => {
      try {
        const root = await resolveRoot(config, options)
        if (!root.exists) return
        const remaining = await collectCatalog(ctx, root, new Set(sessionIds))
        for (const dirName of candidateDirs) {
          if (remaining.byDir.has(dirName) || remaining.aliasTargets.has(dirName)) continue
          try {
            const original = await checkedDirectory(root, dirName)
            await removeDirectory(root, dirName, original)
          } catch {
            // Preserve partial progress across sibling directories; residual panel remains the fallback.
          }
        }
      } catch {
        // Never reject DSH's fire-and-forget workspace/session-deleted broadcast.
      }
    })
  }

  registerEvent('workspace/session-stop', onSessionStop, 'dsh-unscoped: session-stop prefetch')
  registerEvent('workspace/session-unarchiving', onSessionUnarchiving, 'dsh-unscoped: unarchiving clear')
  registerEvent('workspace/session-deleted', onSessionDeleted, 'dsh-unscoped: session-deleted cleanup')
  ctx.effect?.(() => () => { prefetchedDirs.clear() }, 'dsh-unscoped: clear prefetched dirs')
}

export async function executeDeleteSession(
  ctx: Context, config: UnscopedHostConfig | undefined, raw: unknown, options: Options = {},
) {
  if (!validRequest(raw, ['sessionId', 'onlyIfBlank']) ||
      typeof raw.sessionId !== 'string' || !raw.sessionId.trim() ||
      (raw.onlyIfBlank !== undefined && typeof raw.onlyIfBlank !== 'boolean')) {
    return failure(400, 'invalid-request', 'Expected a sessionId and optional onlyIfBlank boolean')
  }
  const id = raw.sessionId.trim()
  const root = await resolveRoot(config, options)
  const catalog = await collectCatalog(ctx, root)
  const header = liveSession(ctx, id)?.header ?? catalog.headers.get(id)
  if (!header) return failure(404, 'session-not-found', 'Session not found')
  const name = await directDirectoryName(root, header.cwd)
  if (!name) return failure(400, 'not-unscoped-session', 'Session working directory is not a managed unscoped directory')
  const original = await checkedDirectory(root, name)
  if (raw.onlyIfBlank && !await isSessionPositivelyBlank(ctx, header, catalog.live.get(id))) {
    return failure(409, 'session-not-blank', 'Session is no longer blank')
  }

  let deletedSessionIds: readonly string[]
  try {
    deletedSessionIds = await deleteSessionThroughRegistry(ctx, catalog, id, {
      explicitDeleteIds: options.explicitDeleteIds,
      ...(raw.onlyIfBlank
        ? { precondition: async () => isSessionPositivelyBlank(ctx, header) }
        : {}),
    })
  } catch (error) {
    const message = messageOf(error)
    const conflict = /lock|timeout|timed out|origin|busy/i.test(String(error))
    return failure(conflict ? 409 : 500, 'delete-session-failed', message)
  }
  if (raw.onlyIfBlank && deletedSessionIds.length === 0) {
    return failure(409, 'session-not-blank', 'Session is no longer blank')
  }
  const remaining = await collectCatalog(ctx, root, new Set(deletedSessionIds))
  const shared = remaining.byDir.has(name) || remaining.aliasTargets.has(name)
  const body: DeleteSessionResponse = {
    ok: true, deletedSessionIds,
    directoryRemoved: !shared && await removeDirectory(root, name, original),
    ...(shared ? { reason: 'shared-cwd' } : {}),
  }
  return { status: 200, body }
}

export async function executeCleanupDirs(
  ctx: Context, config: UnscopedHostConfig | undefined, raw: unknown, options: Options = {},
) {
  if (!validRequest(raw, ['dirNames']) || !Array.isArray(raw.dirNames) ||
      !raw.dirNames.length || raw.dirNames.length > 500 || !raw.dirNames.every(isValidManagedDirName)) {
    return failure(400, 'invalid-request', 'Expected 1 to 500 managed directory names')
  }
  const root = await resolveRoot(config, options)
  const deletedDirs: string[] = []
  const deleted = new Set<string>()
  const skippedActiveDirs: string[] = []
  const failures: { dirName: string; message: string }[] = []
  if (root.exists) {
    directories: for (const dirName of new Set<string>(raw.dirNames)) {
      try {
        const original = await checkedDirectory(root, dirName)
        let catalog = await collectCatalog(ctx, root, deleted)
        const residual = await classify(ctx, catalog, dirName, options.nowMs ?? Date.now())
        if (!residual) {
          skippedActiveDirs.push(dirName)
          continue
        }
        for (const [index, { sessionId, blank }] of residual.sessions.entries()) {
          if (deleted.has(sessionId)) continue
          if (index > 0) {
            // A sibling can be unarchived or receive its first turn while DSH
            // is stopping the previous session and reserving its write locks.
            catalog = await collectCatalog(ctx, root, deleted)
            const latest = await classify(ctx, catalog, dirName, options.nowMs ?? Date.now())
            if (!latest?.sessions.some(item => item.sessionId === sessionId)) {
              skippedActiveDirs.push(dirName)
              continue directories
            }
          }
          const registry = getService(ctx, 'workspaceRegistry')
          // Checking a cold sibling can yield after this candidate's original
          // proof. Recheck the reason for deleting this exact session last.
          const header = catalog.headers.get(sessionId)
          const checkEligible = async (forPrecondition: boolean): Promise<boolean> => {
            if (blank) {
              const targetHeader = header
              if (!targetHeader) return false
              return isSessionPositivelyBlank(ctx, targetHeader, forPrecondition ? undefined : catalog.live.get(sessionId))
            }
            return new Set(registry.archivedSessionIds).has(sessionId)
          }
          if (!await checkEligible(false)) {
            skippedActiveDirs.push(dirName)
            continue directories
          }
          const ids = await deleteSessionThroughRegistry(ctx, catalog, sessionId, {
            explicitDeleteIds: options.explicitDeleteIds,
            precondition: () => checkEligible(true),
          })
          if (ids.length === 0) {
            skippedActiveDirs.push(dirName)
            continue directories
          }
          for (const id of ids) deleted.add(id)
        }
        if (!original) continue
        const remaining = await collectCatalog(ctx, root, deleted)
        if (remaining.byDir.has(dirName) || remaining.aliasTargets.has(dirName)) {
          skippedActiveDirs.push(dirName)
          continue
        }
        if (await removeDirectory(root, dirName, original)) deletedDirs.push(dirName)
      } catch (error) {
        failures.push({ dirName, message: messageOf(error) })
      }
    }
  }
  const body: CleanupResponse = {
    ok: true, deletedDirs, deletedSessionIds: [...deleted], skippedActiveDirs, failures,
  }
  return { status: 200, body }
}
