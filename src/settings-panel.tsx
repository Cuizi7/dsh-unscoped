import { useEffect, useState } from 'react'
import { LOCALE_NS } from './locales.js'
import {
  abbreviateHome,
  formatBytes,
  UnscopedButton,
  UnscopedModal,
  UnscopedTag,
} from './ui-primitives.js'
import type { UnscopedStatusStore } from './status-store.js'

type SettingsProps = {
  readonly view?: 'summary' | 'page'
  readonly statusStore: UnscopedStatusStore
  readonly t: (key: string) => string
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

export function UnscopedSettingsPanel({ view, statusStore, t }: SettingsProps) {
  const [data, setData] = useState<any>(null)
  const [busy, setBusy] = useState(false)
  const [targetDirs, setTargetDirs] = useState<any[] | null>(null)
  const [result, setResult] = useState<string | null>(null)

  const refresh = async () => {
    setBusy(true)
    try {
      setData(await statusStore.fetchFullStatus())
      setResult(null)
    } catch (cause) {
      setResult(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    void refresh()
  }, [])

  if (view === 'summary') return <span>{t('settings.summary')}</span>

  const items = data?.items ?? []
  const confirmCleanup = async () => {
    if (!targetDirs) return
    setBusy(true)
    try {
      await statusStore.cleanupDirs(targetDirs.map((item) => item.dirName))
      setTargetDirs(null)
      await refresh()
      setResult(t('settings.resultBanner'))
    } catch (cause) {
      setResult(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="dsh-unscoped-settings" data-testid="dsh-unscoped-settings-panel">
      <div className="dsh-unscoped-settings-header">
        <div className="dsh-unscoped-settings-heading">
          <h2>{t('settings.title')}</h2>
          {data && (
            <>
              <p className="dsh-unscoped-settings-root">
                {t('settings.rootLabel')}: <code>{abbreviateHome(data.rootDir)}</code>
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
          <UnscopedButton size="sm" disabled={busy} onClick={() => void refresh()}>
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
      {result && <div className="dsh-unscoped-settings-notice" role="status">{result}</div>}
      {items.length === 0 ? (
        <div className="dsh-unscoped-settings-notice">{t('settings.empty')}</div>
      ) : (
        <div className="dsh-unscoped-settings-list">
          {items.map((item: any) => (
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
                  {item.sessions?.length
                    ? item.sessions.map((session: any) => session.title || t('session.untitled')).join(', ')
                    : t('settings.noLinkedSession')}{' · '}
                  {item.fileCount}{' '}{t(item.truncated ? 'settings.filesCountTruncated' : 'settings.filesCount')}{' · '}
                  {formatBytes(item.bytes)}
                </div>
              </div>
              <UnscopedButton
                size="sm"
                data-testid="dsh-unscoped-cleanup-item"
                onClick={() => setTargetDirs([item])}
              >
                {t('settings.cleanupItem')}
              </UnscopedButton>
            </div>
          ))}
        </div>
      )}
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
              onClick={() => void confirmCleanup()}
            >
              {busy ? t('settings.cleaning') : t('settings.confirmAction')}
            </UnscopedButton>
          </div>
        }
      >
        {targetDirs && (
          <p>
            {targetDirs.length} {t('settings.residualCount')} · {formatBytes(targetDirs.reduce((sum, item) => sum + item.bytes, 0))} {t('settings.reclaimableSize')}<br />
            {targetDirs.some((item) => item.sessions?.length)
              ? t('settings.confirmWithSessionsDesc')
              : t('settings.confirmOrphanDesc')}
          </p>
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
