import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { LOCALE_NS } from './locales.js'
import {
  UnscopedButton,
  UnscopedModal,
  UnscopedTooltip,
  TrashIcon,
  abbreviateHome,
} from './ui-primitives.js'
import type { UnscopedStatusStore } from './status-store.js'

function hasNativeSessionDelete(ctx: any): boolean {
  return Boolean(ctx?.workspaces?.list?.getSnapshot?.()?.capabilities?.sessionDelete)
}

export function DeleteSessionRowButton({ ctx, sessionId, statusStore, t }: any) {
  const status = useSyncExternalStore(
    statusStore.subscribe.bind(statusStore),
    () => statusStore.getSnapshot(),
    () => statusStore.getSnapshot(),
  )
  useSyncExternalStore(
    (listener) => ctx.sessions.list.subscribe?.(listener) ?? (() => {}),
    () => ctx.sessions.list.getSnapshot(),
    () => ctx.sessions.list.getSnapshot(),
  )
  useSyncExternalStore(
    (listener) => ctx.workspaces?.list?.subscribe?.(listener) ?? (() => {}),
    () => ctx.workspaces?.list?.getSnapshot?.(),
    () => ctx.workspaces?.list?.getSnapshot?.(),
  )
  if (hasNativeSessionDelete(ctx) || !status.ownerAllowed || !statusStore.isManagedSession(sessionId)) return null
  return (
    <UnscopedTooltip content={t('session.delete')} delayMs={500}>
      <button
        type="button"
        className="dsh-unscoped-row-icon-btn"
        data-testid="dsh-unscoped-row-delete"
        aria-label={t('session.delete')}
        onClick={(event) => {
          event.stopPropagation()
          statusStore.requestDeleteSession(sessionId)
        }}
      >
        <TrashIcon size={14} />
      </button>
    </UnscopedTooltip>
  )
}

export function SessionDeleteConfirmDialog({ ctx, statusStore, t }: any) {
  const snapshot = useSyncExternalStore(
    statusStore.subscribe.bind(statusStore),
    () => statusStore.getSnapshot(),
    () => statusStore.getSnapshot(),
  )
  const sessionId = snapshot.deleteRequest?.sessionId
  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const frozenTarget = useRef<{ sessionId: string; title: string; cwd: string; shared: boolean } | null>(null)
  useSyncExternalStore(
    (listener) => ctx.sessions.list.subscribe?.(listener) ?? (() => {}),
    () => ctx.sessions.list.getSnapshot(),
    () => ctx.sessions.list.getSnapshot(),
  )
  useEffect(() => {
    setError(null)
    setDeleting(false)
  }, [sessionId])
  if (!sessionId) frozenTarget.current = null
  if (!sessionId) return null
  const row = ctx.sessions.list.getSnapshot().byId[sessionId]
  if (row) {
    frozenTarget.current = {
      sessionId,
      title: row.title || row.displayTitle || t('session.untitled'),
      cwd: statusStore.resolveSessionCwd(sessionId) ?? '',
      shared: statusStore.countSharingSessions(sessionId) > 0,
    }
  }
  const target = frozenTarget.current?.sessionId === sessionId ? frozenTarget.current : null
  const shared = row ? statusStore.countSharingSessions(sessionId) > 0 : target?.shared ?? false
  const confirm = async () => {
    const wasMainView = (row?.retainedBy?.mainView ?? 0) > 0
    const prevPanelId = ctx.get?.('layout')?.panelInfo?.getSnapshot?.()?.activePanelId ?? null
    const restorePanelIfNeeded = () => {
      if (prevPanelId !== null) ctx.get?.('layout')?.selectPanel?.(prevPanelId)
    }
    setDeleting(true)
    setError(null)
    if (wasMainView) {
      ctx.uiWorkspace.startSession()
      restorePanelIfNeeded()
    }
    try {
      await statusStore.deleteSession(sessionId)
      statusStore.closeDeleteSession()
    } catch (cause) {
      if (wasMainView) {
        ctx.uiWorkspace.openSession?.(sessionId)
        restorePanelIfNeeded()
      }
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setDeleting(false)
    }
  }
  return (
    <UnscopedModal
      tone="warning"
      busy={deleting}
      data-testid="dsh-unscoped-delete-modal"
      title={t('session.deleteConfirmTitle')}
      closeLabel={t('common.close')}
      onClose={() => !deleting && statusStore.closeDeleteSession()}
      footer={
        <div className="dsh-unscoped-modal-footer">
          <UnscopedButton disabled={deleting} onClick={() => statusStore.closeDeleteSession()}>
            {t('common.cancel')}
          </UnscopedButton>
          <UnscopedButton
            variant="primary"
            danger
            disabled={deleting}
            data-modal-autofocus
            onClick={confirm}
          >
            {deleting ? t('session.deletePending') : t('session.deleteConfirmAction')}
          </UnscopedButton>
        </div>
      }
    >
      <div className="dsh-unscoped-modal-target">
        <strong>{target?.title ?? t('session.untitled')}</strong>
        <code>{abbreviateHome(target?.cwd ?? '', snapshot.homeDir)}</code>
      </div>
      <p>{shared ? t('session.deleteConfirmShared') : t('session.deleteConfirmExclusive')}</p>
      {error && <p role="alert">{error}</p>}
    </UnscopedModal>
  )
}

export function installSessionDeleteAndArchiveHooks(
  ctx: any,
  statusStore: UnscopedStatusStore,
): void {
  ctx.slots?.inject?.('contextMenu.icon', () =>
    ctx.slots.register(
      { name: 'contextMenu.icon', key: 'dsh-unscoped.delete', locale: LOCALE_NS },
      () => <TrashIcon />,
    ),
  )
  ctx.slots?.inject?.('sidebar.workspaces.session.row.action', () =>
    ctx.slots.register(
      {
        name: 'sidebar.workspaces.session.row.action',
        id: 'dsh-unscoped.delete',
        order: 300,
        locale: LOCALE_NS,
        inject: () => ({ statusStore, ctx }),
      },
      DeleteSessionRowButton,
    ),
  )
  ctx.slots?.inject?.('shell.overlay', () =>
    ctx.slots.register(
      {
        name: 'shell.overlay',
        id: 'dsh-unscoped.delete-confirm',
        locale: LOCALE_NS,
        inject: () => ({ statusStore, ctx }),
      },
      SessionDeleteConfirmDialog,
    ),
  )
  const t = ctx.locale.bind(LOCALE_NS)
  ctx.effect?.(
    () =>
      ctx.contextMenus?.register?.({
        id: 'dsh-unscoped.session-delete',
        target: 'session',
        order: 650,
        observe: () => [ctx.sessions.list, ctx.workspaces?.list, ctx.locale, statusStore].filter(Boolean),
        resolve: ({ sessionId }: any) =>
          !hasNativeSessionDelete(ctx) && statusStore.isManagedSession(sessionId)
            ? [{
                id: 'delete',
                label: t('session.delete'),
                icon: { key: 'dsh-unscoped.delete' },
                danger: true,
                afterContent: true,
                run: () => statusStore.requestDeleteSession(sessionId),
              }]
            : [],
      }),
    'dsh-unscoped: session delete menu',
  )
  ctx.effect?.(
    () =>
      ctx.on?.(
        'workspace/archive-notice',
        async (sessionId: string, next: () => unknown) =>
          statusStore.isManagedSession(sessionId)
            ? { text: t('toast.archivedResidual'), tone: 'warning' }
            : next(),
      ),
    'dsh-unscoped: archive notice',
  )
}
