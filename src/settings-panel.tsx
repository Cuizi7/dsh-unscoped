import { useEffect, useState } from 'react'
import { LOCALE_NS } from './locales.js'
import {
  abbreviateHome,
  formatBytes,
  UnscopedButton,
  UnscopedModal,
  UnscopedTag,
} from './ui-primitives.js'
import type { FullStatus, UnscopedStatusStore } from './status-store.js'
import type { ResidualDirItem } from './shared.js'

type SettingsProps = {
  readonly view?: 'summary' | 'page'
  readonly statusStore: UnscopedStatusStore
  readonly t: (key: string, params?: Record<string, unknown>) => string
}

function kindKey(kind: string): string {
  if (kind === 'archived') return 'settings.kindArchived'
  if (kind === 'abandoned-blank') return 'settings.kindAbandonedBlank'
  return 'settings.kindOrphan'
}

function kindTone(kind: string): 'warning' | 'info' | 'neutral' {
  if (kind === 'archived') return 'warning'
  if (kind === 'abandoned-blank') return 'info'
  return 'neutral'
}

function formatSessionTitles(
  sessions: ResidualDirItem['sessions'],
  untitledLabel: string,
  emptyLabel: string,
): string {
  if (sessions.length === 0) return emptyLabel
  const counts = new Map<string, number>()
  for (const session of sessions) {
    const label = session.title.trim() || untitledLabel
    counts.set(label, (counts.get(label) ?? 0) + 1)
  }
  return Array.from(counts, ([label, count]) => (count > 1 ? `${label} ×${count}` : label)).join(', ')
}

export function UnscopedSettingsPanel({ view, statusStore, t }: SettingsProps) {
  const [data, setData] = useState<FullStatus | null>(null)
  const [busy, setBusy] = useState(true)
  const [targetDirs, setTargetDirs] = useState<readonly ResidualDirItem[] | null>(null)
  const [result, setResult] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const updatePanel = async (action: 'refresh' | 'cleanup') => {
    setBusy(true)
    setResult(null)
    setError(null)
    try {
      if (action === 'cleanup' && targetDirs) {
        const { deletedDirs, skippedActiveDirs, failures } = await statusStore.cleanupDirs(targetDirs.map(item => item.dirName))
        setTargetDirs(null)
        const cleaned = t('settings.resultBanner', { count: deletedDirs.length })
        if (failures.length) {
          const details = failures.map(({ dirName, message }) => `${dirName}: ${message}`).join(' · ')
          setError(`${cleaned} ${t('settings.cleanupFailed', { details })}`)
        } else {
          const skipped = skippedActiveDirs.length ? t('settings.skippedActive', { count: skippedActiveDirs.length }) : ''
          setResult(`${cleaned} ${skipped}`.trim())
        }
      }
      setData(await statusStore.fetchFullStatus())
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause)
      setError(previous => previous ? `${previous} ${message}` : message)
      setTargetDirs(null)
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    if (view !== 'summary') void updatePanel('refresh')
  }, [view, statusStore])

  if (view === 'summary') return <span>{t('settings.summary')}</span>

  const items = data?.items ?? []
  const sessionTitles = (item: ResidualDirItem) =>
    formatSessionTitles(item.sessions, t('session.untitled'), t('settings.noLinkedSession'))

  return (
    <div className="dsh-unscoped-settings" data-testid="dsh-unscoped-settings-panel">
      <div className="dsh-unscoped-settings-header">
        <div className="dsh-unscoped-settings-heading">
          <h2>{t('settings.title')}</h2>
          {data && (
            <>
              <p className="dsh-unscoped-settings-root">
                {t('settings.rootLabel')}: <code>{abbreviateHome(data.rootDir, data.homeDir ?? statusStore.getSnapshot().homeDir)}</code>
              </p>
              <p className="dsh-unscoped-settings-metrics">
                {t('settings.activeCount')}: {data.summary.activeDirCount} ·{' '}
                {t('settings.residualCount')}: {items.length} ·{' '}
                {t('settings.reclaimableSize')}: {formatBytes(data.summary.reclaimableBytes)}
              </p>
            </>
          )}
        </div>
        <div className="dsh-unscoped-settings-toolbar">
          <UnscopedButton size="sm" disabled={busy} onClick={() => void updatePanel('refresh')}>
            {t('settings.refresh')}
          </UnscopedButton>
          <UnscopedButton
            variant="primary"
            size="sm"
            disabled={items.length === 0 || busy}
            data-testid="dsh-unscoped-cleanup-all"
            onClick={() => setTargetDirs(items)}
          >
            {t('settings.cleanupAll')}
          </UnscopedButton>
        </div>
      </div>
      {!data && busy && <div className="dsh-unscoped-settings-notice" role="status">{t('settings.loading')}</div>}
      {error && <div className="dsh-unscoped-settings-notice" role="alert">{error}</div>}
      {result && <div className="dsh-unscoped-settings-notice" role="status">{result}</div>}
      {data && (items.length === 0 ? (
        <div className="dsh-unscoped-settings-notice">{t('settings.empty')}</div>
      ) : (
        <div className="dsh-unscoped-settings-list">
          {items.map(item => (
            <div
              key={item.dirName}
              className="dsh-unscoped-settings-row"
              data-testid="dsh-unscoped-residual-row"
              data-dir-name={item.dirName}
              data-residual-kind={item.kind}
            >
              <div className="dsh-unscoped-settings-row-main">
                <div className="dsh-unscoped-settings-row-title">
                  <code title={item.path}>{item.dirName}</code>
                  <UnscopedTag tone={kindTone(item.kind)}>{t(kindKey(item.kind))}</UnscopedTag>
                </div>
                <div className="dsh-unscoped-settings-row-meta">
                  {sessionTitles(item)}{' · '}
                  {item.fileCount}{' '}{t(item.truncated ? 'settings.filesCountTruncated' : 'settings.filesCount')}{' · '}
                  {formatBytes(item.bytes)}
                  {Number.isFinite(item.mtimeMs) && item.mtimeMs > 0 &&
                    <> · {t('settings.modified', { time: new Date(item.mtimeMs).toLocaleString() })}</>}
                </div>
              </div>
              <UnscopedButton
                size="sm"
                disabled={busy}
                data-testid="dsh-unscoped-cleanup-item"
                onClick={() => setTargetDirs([item])}
              >
                {t('settings.cleanupItem')}
              </UnscopedButton>
            </div>
          ))}
        </div>
      ))}
      <UnscopedModal
        open={targetDirs !== null}
        tone="warning"
        data-testid="dsh-unscoped-cleanup-confirm"
        title={targetDirs?.length === 1 ? t('settings.confirmSingleTitle') : t('settings.confirmBatchTitle')}
        closeLabel={t('common.close')}
        busy={busy}
        onClose={() => !busy && setTargetDirs(null)}
        footer={
          <div className="dsh-unscoped-modal-footer">
            <UnscopedButton disabled={busy} onClick={() => setTargetDirs(null)}>{t('common.cancel')}</UnscopedButton>
            <UnscopedButton
              variant="primary"
              danger
              disabled={busy}
              data-testid="dsh-unscoped-cleanup-confirm-btn"
              data-modal-autofocus
              onClick={() => void updatePanel('cleanup')}
            >
              {busy ? t('settings.cleaning') : t('settings.confirmAction')}
            </UnscopedButton>
          </div>
        }
      >
        {targetDirs && (
          <>
            <div className="dsh-unscoped-modal-target">
              {targetDirs.length === 1 ? (
                <>
                  <code>{targetDirs[0].dirName}</code>
                  <strong>{sessionTitles(targetDirs[0])}</strong>
                </>
              ) : t('settings.batchSummary', {
                dirs: targetDirs.length,
                sessions: targetDirs.reduce((sum, item) => sum + item.sessions.length, 0),
                size: formatBytes(targetDirs.reduce((sum, item) => sum + item.bytes, 0)),
              })}
            </div>
            <p>{targetDirs.some(item => item.sessions.length)
              ? t('settings.confirmWithSessionsDesc')
              : t('settings.confirmOrphanDesc')}</p>
          </>
        )}
      </UnscopedModal>
    </div>
  )
}

export function installSettingsPanel(ctx: any, statusStore: UnscopedStatusStore): void {
  ctx.slots?.inject?.('plugins.bundle.config', () =>
    ctx.slots.register(
      {
        name: 'plugins.bundle.config',
        key: 'dsh-unscoped',
        locale: LOCALE_NS,
        inject: () => ({ statusStore }),
      },
      UnscopedSettingsPanel,
    ),
  )
}
