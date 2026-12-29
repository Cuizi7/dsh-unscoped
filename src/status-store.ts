import {
  CLEANUP_PATH,
  DELETE_SESSION_PATH,
  STATUS_PATH,
  type CleanupResponse,
  type StatusResponse,
  findManagedChildDirName,
  isDirectChildOfUnscopedRoot,
} from './shared.js'

type DeleteRequest = { readonly sessionId: string }
export type FullStatus = Exclude<StatusResponse, { metaOnly: true }>
export type UnscopedStatusSnapshot = {
  readonly loaded: boolean
  readonly ownerAllowed: boolean
  readonly rootDir: string
  readonly homeDir: string
  readonly roots: readonly string[]
  readonly deleteRequest: DeleteRequest | null
}

export class UnscopedStatusStore {
  private snapshot: UnscopedStatusSnapshot = {
    loaded: false,
    ownerAllowed: true,
    rootDir: '',
    homeDir: '',
    roots: [],
    deleteRequest: null,
  }
  private readonly listeners = new Set<() => void>()

  constructor(private readonly sessions: any) {}

  getSnapshot(): UnscopedStatusSnapshot {
    return this.snapshot
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private update(patch: Partial<UnscopedStatusSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch }
    for (const listener of this.listeners) listener()
  }

  async refreshMeta(): Promise<void> {
    const response = await fetch(`${STATUS_PATH}?metaOnly=1`, { credentials: 'same-origin' })
    if (response.status === 403) {
      this.update({ loaded: true, ownerAllowed: false, rootDir: '', homeDir: '', roots: [] })
      return
    }
    if (!response.ok) throw new Error(`Status request failed (${response.status})`)
    const body = await response.json() as StatusResponse
    const roots = [...new Set([body.rootDir, body.rawRootDir].filter((value): value is string => typeof value === 'string'))]
    this.update({ loaded: true, ownerAllowed: true, rootDir: body.rootDir, homeDir: body.homeDir, roots })
  }

  resolveSessionCwd(sessionId: string): string | undefined {
    const row = this.sessions?.list?.getSnapshot?.().byId?.[sessionId]
    return typeof row?.projectionValues?.workingDirectory === 'string'
      ? row.projectionValues.workingDirectory
      : row?.cwd
  }

  isManagedCwd(cwd: string | undefined): boolean {
    return this.snapshot.roots.length > 0 && isDirectChildOfUnscopedRoot(cwd, this.snapshot.roots)
  }

  isManagedSession(sessionId: string): boolean {
    const row = this.sessions?.list?.getSnapshot?.().byId?.[sessionId]
    return this.snapshot.ownerAllowed && Boolean(row) && !row.blank && this.isManagedCwd(this.resolveSessionCwd(sessionId))
  }

  countSharingSessions(sessionId: string): number {
    const dirName = findManagedChildDirName(this.resolveSessionCwd(sessionId), this.snapshot.roots)
    if (!dirName) return 0
    const rows = this.sessions?.list?.getSnapshot?.().byId ?? {}
    return Object.entries(rows).filter(([otherId, other]: [string, any]) => (
      otherId !== sessionId &&
      other?.origin !== 'subagent' &&
      other?.origin !== 'side' &&
      findManagedChildDirName(this.resolveSessionCwd(otherId), this.snapshot.roots) === dirName
    )).length
  }

  requestDeleteSession(sessionId: string): void {
    this.update({ deleteRequest: { sessionId } })
  }

  closeDeleteSession(): void {
    this.update({ deleteRequest: null })
  }

  async deleteSession(sessionId: string): Promise<unknown> {
    const response = await fetch(DELETE_SESSION_PATH, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId }),
    })
    if (!response.ok) throw new Error((await response.json().catch(() => null))?.message ?? `Delete failed (${response.status})`)
    void this.sessions?.refresh?.()?.catch?.(() => {})
    return response.json()
  }

  async fetchFullStatus(): Promise<FullStatus> {
    const response = await fetch(STATUS_PATH, { credentials: 'same-origin' })
    if (!response.ok) throw new Error(`Status request failed (${response.status})`)
    return response.json()
  }

  async cleanupDirs(dirNames: readonly string[]): Promise<CleanupResponse> {
    const response = await fetch(CLEANUP_PATH, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ dirNames }),
    })
    if (!response.ok) throw new Error((await response.json().catch(() => null))?.message ?? `Cleanup failed (${response.status})`)
    void this.sessions?.refresh?.()?.catch?.(() => {})
    return response.json()
  }
}
