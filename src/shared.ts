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
