import { CLEANUP_PATH, DELETE_SESSION_PATH, STATUS_PATH, findManagedChildDirName, isDirectChildOfUnscopedRoot } from './shared.js'

type Snapshot = { loaded: boolean; ownerAllowed: boolean; rootDir: string; roots: readonly string[]; deleteRequest: { readonly sessionId: string } | null }

export class UnscopedStatusStore {
  private snapshot: Snapshot = { loaded: false, ownerAllowed: true, rootDir: '', roots: [], deleteRequest: null }
  private listeners = new Set<() => void>()
  constructor(private readonly sessions: any) {}
  getSnapshot(): Snapshot { return this.snapshot }
  subscribe(listener: () => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener) }
  private update(patch: Partial<Snapshot>) { this.snapshot = { ...this.snapshot, ...patch }; for (const fn of this.listeners) fn() }
  async refreshMeta(): Promise<void> {
    const res = await fetch(`${STATUS_PATH}?metaOnly=1`, { credentials: 'same-origin' })
    if (res.status === 403) { this.update({ loaded: true, ownerAllowed: false, roots: [] }); return }
    if (!res.ok) throw new Error(`Status request failed (${res.status})`)
    const body = await res.json() as any
    const roots = [...new Set([body.rootDir, body.rawRootDir].filter((x): x is string => typeof x === 'string'))]
    this.update({ loaded: true, ownerAllowed: true, rootDir: body.rootDir ?? '', roots })
  }
  resolveSessionCwd(sessionId: string): string | undefined {
    const row = this.sessions?.list?.getSnapshot?.().byId?.[sessionId]
    return typeof row?.projectionValues?.workingDirectory === 'string' ? row.projectionValues.workingDirectory : row?.cwd
  }
  isManagedCwd(cwd: string | undefined): boolean { return this.snapshot.roots.length > 0 && isDirectChildOfUnscopedRoot(cwd, this.snapshot.roots) }
  isManagedSession(sessionId: string): boolean {
    const row = this.sessions?.list?.getSnapshot?.().byId?.[sessionId]
    return this.snapshot.ownerAllowed && Boolean(row) && !row.blank && this.isManagedCwd(this.resolveSessionCwd(sessionId))
  }
  countSharingSessions(sessionId: string): number {
    const dirName = findManagedChildDirName(this.resolveSessionCwd(sessionId), this.snapshot.roots)
    if (!dirName) return 0
    const rows = this.sessions?.list?.getSnapshot?.().byId ?? {}
    return Object.entries(rows).filter(([otherId, other]: [string, any]) => otherId !== sessionId && other?.origin !== 'subagent' && other?.origin !== 'side' && findManagedChildDirName(this.resolveSessionCwd(otherId), this.snapshot.roots) === dirName).length
  }
  requestDeleteSession(sessionId: string) { this.update({ deleteRequest: { sessionId } }) }
  closeDeleteSession() { this.update({ deleteRequest: null }) }
  async deleteSession(sessionId: string) { const res = await fetch(DELETE_SESSION_PATH, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId }) }); if (!res.ok) throw new Error((await res.json().catch(() => null))?.message ?? `Delete failed (${res.status})`); return res.json() }
  async fetchFullStatus() { const res = await fetch(STATUS_PATH, { credentials: 'same-origin' }); if (!res.ok) throw new Error(`Status request failed (${res.status})`); return res.json() }
  async cleanupDirs(dirNames: readonly string[]) { const res = await fetch(CLEANUP_PATH, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dirNames }) }); if (!res.ok) throw new Error((await res.json().catch(() => null))?.message ?? `Cleanup failed (${res.status})`); return res.json() }
}
