import { useEffect, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { LOCALE_NS } from './locales.js'
import { TrashIcon } from './ui-primitives.js'
import type { UnscopedStatusStore } from './status-store.js'

const UNGROUPED_OPENER_ID = 'dsh-unscoped-ungrouped'

export function installUngroupedMenu(ctx: any, statusStore: UnscopedStatusStore): void {
  const t = ctx.locale.bind(LOCALE_NS)
  ctx.slots?.inject?.('contextMenu.icon', () =>
    ctx.slots.register(
      { name: 'contextMenu.icon', key: 'dsh-unscoped.cleanup', locale: LOCALE_NS },
      () => <TrashIcon />,
    ),
  )
  ctx.effect?.(
    () =>
      ctx.contextMenus?.register?.({
        id: 'dsh-unscoped.ungrouped-cleanup',
        target: 'dsh-unscoped:ungrouped',
        order: 100,
        observe: () => [ctx.locale, statusStore],
        resolve: () =>
          statusStore.getSnapshot().ownerAllowed
            ? [{
                id: 'openCleanup',
                label: t('ungrouped.manageCleanup'),
                icon: { key: 'dsh-unscoped.cleanup' },
                run: () => {
                  const navigation = ctx.get?.('pluginNavigation')
                  if (navigation?.openBundle) navigation.openBundle('dsh-unscoped')
                  else ctx.get?.('layout')?.selectPanel?.('plugins')
                },
              }]
            : [],
      }),
    'dsh-unscoped: ungrouped menu',
  )
  ctx.slots?.inject?.('shell.overlay', () =>
    ctx.slots.register(
      {
        name: 'shell.overlay',
        id: 'dsh-unscoped.ungrouped-enhancer',
        locale: LOCALE_NS,
        inject: () => ({ ctx, statusStore }),
      },
      UngroupedRowEnhancer,
    ),
  )
}

export function UngroupedRowEnhancer({
  ctx,
  statusStore,
  renderFactorySlot,
  t,
}: any) {
  const snapshot = useSyncExternalStore(
    statusStore.subscribe.bind(statusStore),
    () => statusStore.getSnapshot(),
    () => statusStore.getSnapshot(),
  )
  const [portalHost, setPortalHost] = useState<HTMLElement | null>(null)

  useEffect(() => {
    if (!snapshot.ownerAllowed || typeof document === 'undefined') {
      setPortalHost(null)
      return
    }
    let boundRow: HTMLElement | null = null
    let detachRow: (() => void) | null = null
    let area: HTMLElement | null = null
    const sync = () => {
      if (!area) {
        area = document.querySelector('[data-sidebar-list-area]')
        if (!area) return
        observer.disconnect()
        observer.observe(area, { childList: true, subtree: true })
      }
      const row = area.querySelector<HTMLElement>('[data-row-key="workspace:"]')
      if (row === boundRow) return
      detachRow?.()
      detachRow = null
      boundRow = null
      setPortalHost(null)
      if (!row) return
      boundRow = row
      const onContextMenu = (event: MouseEvent) => {
        event.preventDefault()
        event.stopPropagation()
        const rect = row.getBoundingClientRect()
        const x = event.clientX || rect.left
        const y = event.clientY || rect.bottom
        ctx.contextMenus?.open?.(
          { kind: 'dsh-unscoped:ungrouped', value: {} },
          { x, y },
          { opener: UNGROUPED_OPENER_ID },
        )
      }
      const onKeyDown = (event: KeyboardEvent) => {
        if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) return
        event.preventDefault()
        event.stopPropagation()
        const rect = row.getBoundingClientRect()
        ctx.contextMenus?.open?.(
          { kind: 'dsh-unscoped:ungrouped', value: {} },
          { x: rect.left, y: rect.bottom },
          { opener: UNGROUPED_OPENER_ID },
        )
      }
      row.addEventListener('contextmenu', onContextMenu)
      row.addEventListener('keydown', onKeyDown)
      const unsubscribe = ctx.contextMenus?.opener?.subscribe?.((opener: string) => {
        row.toggleAttribute('data-dsh-unscoped-menu-open', opener === UNGROUPED_OPENER_ID)
      })
      detachRow = () => {
        unsubscribe?.()
        row.removeEventListener('contextmenu', onContextMenu)
        row.removeEventListener('keydown', onKeyDown)
        row.removeAttribute('data-dsh-unscoped-menu-open')
      }
      setPortalHost(row.querySelector<HTMLElement>(':scope > span:last-child'))
    }
    const observer = new MutationObserver(sync)
    sync()
    const root = document.querySelector('#root')
    if (!area && root) observer.observe(root, { childList: true, subtree: true })
    return () => {
      observer.disconnect()
      detachRow?.()
      setPortalHost(null)
    }
  }, [ctx, snapshot.ownerAllowed, statusStore])

  if (!portalHost) return null
  return createPortal(
    renderFactorySlot('contextMenu.button', {
      target: { kind: 'dsh-unscoped:ungrouped', value: {} },
      label: t('ungrouped.actionsAria'),
      size: 'row',
      opener: UNGROUPED_OPENER_ID,
    }),
    portalHost,
  )
}
