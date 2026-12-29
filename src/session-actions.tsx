import { useState, useSyncExternalStore } from 'react'
import { LOCALE_NS } from './locales.js'
import { UnscopedModal, UnscopedButton, UnscopedTooltip, TrashIcon, abbreviateHome } from './ui-primitives.js'
import type { UnscopedStatusStore } from './status-store.js'

export function DeleteSessionRowButton({ ctx, sessionId, statusStore, t }: any) {
  const snap = useSyncExternalStore(statusStore.subscribe.bind(statusStore), () => statusStore.getSnapshot(), () => statusStore.getSnapshot())
  useSyncExternalStore(ctx.sessions.list.subscribe, () => ctx.sessions.list.getSnapshot(), () => ctx.sessions.list.getSnapshot())
  if (!snap.ownerAllowed || !statusStore.isManagedSession(sessionId)) return null
  return <UnscopedTooltip content={t('session.delete')} delayMs={500}><button type="button" className="dsh-unscoped-row-icon-btn" data-testid="dsh-unscoped-row-delete" aria-label={t('session.delete')} onClick={(e) => { e.stopPropagation(); statusStore.requestDeleteSession(sessionId) }}><TrashIcon/></button></UnscopedTooltip>
}

export function SessionDeleteConfirmDialog({ ctx, statusStore, t }: any) {
  const snap = useSyncExternalStore(statusStore.subscribe.bind(statusStore), () => statusStore.getSnapshot(), () => statusStore.getSnapshot())
  const [error, setError] = useState<string | null>(null)
  const id = snap.deleteRequest?.sessionId
  if (!id) return null
  const row = ctx.sessions.list.getSnapshot().byId[id] ?? {}
  const shared = statusStore.countSharingSessions(id) > 0
  const confirm = async () => { try { const wasMain = (row.retainedBy?.mainView ?? 0) > 0; await statusStore.deleteSession(id); statusStore.closeDeleteSession(); if (wasMain) ctx.uiWorkspace.startSession() } catch (e) { setError(e instanceof Error ? e.message : String(e)) } }
  return <UnscopedModal tone="warning" data-testid="dsh-unscoped-delete-modal" title={t('session.deleteConfirmTitle')} onClose={() => statusStore.closeDeleteSession()} footer={<div className="dsh-unscoped-modal-footer"><UnscopedButton onClick={() => statusStore.closeDeleteSession()}>{t('common.cancel')}</UnscopedButton><UnscopedButton variant="primary" danger data-modal-autofocus onClick={confirm}>{t('session.deleteConfirmAction')}</UnscopedButton></div>}><p>{row.title || t('session.untitled')} · {abbreviateHome(statusStore.resolveSessionCwd(id) ?? '')}</p><p>{shared ? t('session.deleteConfirmShared') : t('session.deleteConfirmExclusive')}</p>{error && <p role="alert">{error}</p>}</UnscopedModal>
}
export function installSessionDeleteAndArchiveHooks(ctx: any, statusStore: UnscopedStatusStore) {
  ctx.slots?.inject?.('contextMenu.icon', () => ctx.slots.register({ name: 'contextMenu.icon', key: 'dsh-unscoped.delete', locale: LOCALE_NS }, () => <TrashIcon />))
  ctx.slots?.inject?.('sidebar.workspaces.session.row.action', () => ctx.slots.register({ name: 'sidebar.workspaces.session.row.action', id: 'dsh-unscoped.delete', order: 300, locale: LOCALE_NS, inject: () => ({ statusStore, ctx }) }, DeleteSessionRowButton))
  ctx.slots?.inject?.('shell.overlay', () => ctx.slots.register({ name: 'shell.overlay', id: 'dsh-unscoped.delete-confirm', locale: LOCALE_NS, inject: () => ({ statusStore, ctx }) }, SessionDeleteConfirmDialog))
  ctx.contextMenus?.register?.({ id: 'dsh-unscoped.session-delete', target: 'session', order: 650, observe: () => [ctx.sessions.list, ctx.locale, statusStore], resolve: ({ sessionId }: any) => statusStore.isManagedSession(sessionId) ? [{ id: 'delete', label: ctx.locale.t?.('session.delete') ?? 'Delete session', danger: true, afterContent: true, run: () => statusStore.requestDeleteSession(sessionId) }] : [] })
  ctx.effect?.(() => ctx.on?.('workspace/archive-notice', async (sessionId: string, next: () => unknown) => statusStore.isManagedSession(sessionId) ? { text: ctx.locale.t?.('toast.archivedResidual') ?? '', tone: 'warning' } : next()), 'dsh-unscoped: archive notice')
}
