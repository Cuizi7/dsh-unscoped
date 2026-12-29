import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { LOCALE_NS } from './locales.js'
import { TrashIcon } from './ui-primitives.js'
import type { UnscopedStatusStore } from './status-store.js'

export function installUngroupedMenu(ctx: any, statusStore: UnscopedStatusStore) {
  ctx.slots?.inject?.('contextMenu.icon', () => ctx.slots.register({ name: 'contextMenu.icon', key: 'dsh-unscoped.cleanup', locale: LOCALE_NS }, () => <TrashIcon />))
  ctx.contextMenus?.register?.({ id: 'dsh-unscoped.ungrouped-cleanup', target: 'dsh-unscoped:ungrouped', order: 100, observe: () => [ctx.locale, statusStore], resolve: () => statusStore.getSnapshot().ownerAllowed && ctx.get?.('pluginNavigation') !== undefined ? [{ id: 'openCleanup', label: ctx.locale.t?.('ungrouped.manageCleanup') ?? 'Manage temporary folders & cleanup…', run: () => ctx.get?.('pluginNavigation')?.openBundle?.('dsh-unscoped') }] : [] })
  ctx.slots?.inject?.('shell.overlay', () => ctx.slots.register({ name: 'shell.overlay', id: 'dsh-unscoped.ungrouped-enhancer', locale: LOCALE_NS, inject: () => ({ ctx, statusStore }) }, UngroupedRowEnhancer))
}

export function UngroupedRowEnhancer({ ctx, statusStore, t }: any) {
  const [portal, setPortal] = useState<{ node: HTMLElement; content: any } | null>(null)
  useEffect(() => {
    if (!statusStore.getSnapshot().ownerAllowed || ctx.get?.('pluginNavigation') === undefined || typeof document === 'undefined') return
    const root = document.querySelector<HTMLElement>('[data-sidebar-list-area]'); if (!root) { const retry = window.setInterval(() => { const found = document.querySelector<HTMLElement>('[data-sidebar-list-area]'); if (found) window.clearInterval(retry) }, 300); return () => window.clearInterval(retry) }
    const attach = () => { const row = root.querySelector<HTMLElement>('[data-row-key="workspace:"]'); if (!row || row.dataset.dshUnscopedBound) return; row.dataset.dshUnscopedBound = 'true'; const open = (e: Event) => { e.preventDefault(); e.stopPropagation(); ctx.contextMenus?.open?.({ kind: 'dsh-unscoped:ungrouped', value: {} }, { x: (e as MouseEvent).clientX ?? 0, y: (e as MouseEvent).clientY ?? 0 }, { opener: 'dsh-unscoped-ungrouped' }) }; row.addEventListener('contextmenu', open); row.addEventListener('keydown', (e) => { const k = e as KeyboardEvent; if (k.key === 'ContextMenu' || (k.key === 'F10' && k.shiftKey)) open(k) }); const node = row.querySelector<HTMLElement>(':scope > span:last-child'); const rendered = ctx.slots?.renderFactorySlot?.('contextMenu.button', { target: { kind: 'dsh-unscoped:ungrouped', value: {} }, label: t?.('ungrouped.actionsAria') ?? 'Actions for Ungrouped', size: 'row', opener: 'dsh-unscoped-ungrouped' }); if (node && rendered) setPortal({ node, content: rendered }); const off = ctx.contextMenus?.opener?.subscribe?.((opener: string) => { row.toggleAttribute('data-dsh-unscoped-menu-open', opener === 'dsh-unscoped-ungrouped') }); return () => { off?.(); row.removeEventListener('contextmenu', open); row.dataset.dshUnscopedBound = ''; setPortal(null) } }
    const cleanup = attach(); const observer = new MutationObserver(attach); observer.observe(root, { childList: true }); return () => { observer.disconnect(); cleanup?.() }
  }, [ctx, statusStore])
  return portal && typeof document !== 'undefined' ? createPortal(portal.content, portal.node) : null
}
