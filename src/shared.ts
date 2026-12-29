export const PLUGIN_NAME = 'dsh-unscoped'
export const MATERIALIZE_PATH = '/dsh-unscoped/api/materialize'

export interface ModelSelectionSnapshot {
  readonly provider: string
  readonly model: string
  readonly reasoningEffort?: string
}

export interface RestoreBaseline {
  readonly modelSelection?: ModelSelectionSnapshot | null
  readonly planActive?: boolean
  readonly permissionPreset?: string | null
}

export interface MaterializeRequest {
  readonly mode?: 'materialize' | 'restore'
  readonly sourceSessionId?: string
  readonly reuseSessionId?: string
  readonly restoreBaseline?: RestoreBaseline
  readonly agentPreset?: string
  readonly receiptIds?: readonly string[]
}

export type MaterializeResponse =
  | {
      readonly ok: true
      readonly mode: 'materialize'
      readonly sessionId: string
      readonly cwd: string
      readonly receiptMap: Readonly<Record<string, string>>
    }
  | {
      readonly ok: true
      readonly mode: 'restore'
    }

export const STATUS_PATH = '/dsh-unscoped/api/status'
export const DELETE_SESSION_PATH = '/dsh-unscoped/api/delete-session'
export const CLEANUP_PATH = '/dsh-unscoped/api/cleanup'

export function isValidManagedDirName(name: string): boolean {
  return typeof name === 'string' && name !== '' && name !== '.' && name !== '..' && !/[/\\\0]/.test(name)
}

// Shared with the browser. Keep POSIX backslashes literal and reject traversal
// before normalization so a path cannot escape and re-enter a managed root.
function absolutePath(value: string | undefined): string | undefined {
  if (typeof value !== 'string' || value.includes('\0')) return undefined
  const windows = /^[a-z]:[/\\]/i.test(value) || value.startsWith('\\\\')
  if (!windows && !value.startsWith('/')) return undefined
  const normalized = windows ? value.replaceAll('\\', '/') : value
  if (normalized.split('/').some(part => part === '.' || part === '..')) return undefined
  return normalized.replace(/\/+$/, '')
}

function managedRelativePath(candidate: string | undefined, roots: readonly string[]): string | undefined {
  const full = absolutePath(candidate)
  if (!full) return undefined
  for (const root of roots) {
    const base = absolutePath(root)
    if (base !== undefined && full.startsWith(base + '/')) return full.slice(base.length + 1)
  }
  return undefined
}

export function isDirectChildOfUnscopedRoot(candidate: string | undefined, roots: readonly string[]): boolean {
  const relative = managedRelativePath(candidate, roots)
  return relative !== undefined && isValidManagedDirName(relative)
}

export function findManagedChildDirName(candidate: string | undefined, roots: readonly string[]): string | undefined {
  const name = managedRelativePath(candidate, roots)?.split('/', 1)[0]
  return name !== undefined && isValidManagedDirName(name) ? name : undefined
}

export type ResidualDirKind = 'archived' | 'abandoned-blank' | 'orphan'

export interface ResidualLinkedSession {
  readonly sessionId: string
  readonly title: string
  readonly updatedAt: number
  readonly blank?: boolean
}

export interface ResidualDirItem {
  readonly dirName: string
  readonly path: string
  readonly kind: ResidualDirKind
  readonly bytes: number
  readonly fileCount: number
  readonly truncated: boolean
  readonly mtimeMs: number
  readonly sessions: readonly ResidualLinkedSession[]
}

export interface UnscopedStatusSummary {
  readonly activeDirCount: number
  readonly archivedDirCount: number
  readonly abandonedBlankDirCount: number
  readonly orphanDirCount: number
  readonly reclaimableBytes: number
}

export type StatusResponse =
  | { readonly ok: true; readonly metaOnly: true; readonly rootDir: string; readonly rawRootDir: string; readonly homeDir: string }
  | {
      readonly ok: true
      readonly metaOnly?: false
      readonly rootDir: string
      readonly rawRootDir: string
      readonly homeDir: string
      readonly summary: UnscopedStatusSummary
      readonly items: readonly ResidualDirItem[]
    }

export interface DeleteSessionRequest {
  readonly sessionId: string
  readonly onlyIfBlank?: boolean
}

export interface DeleteSessionResponse {
  readonly ok: true
  readonly deletedSessionIds: readonly string[]
  readonly directoryRemoved: boolean
  readonly reason?: 'shared-cwd'
}

export interface CleanupRequest {
  readonly dirNames: readonly string[]
}

export interface CleanupResponse {
  readonly ok: true
  readonly deletedDirs: readonly string[]
  readonly deletedSessionIds: readonly string[]
  readonly skippedActiveDirs: readonly string[]
  readonly failures: readonly { readonly dirName: string; readonly message: string }[]
}
