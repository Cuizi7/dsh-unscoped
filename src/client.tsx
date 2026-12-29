import { UnscopedDraftController } from './draft-state.js'
import { HeroUnscopedWorkspaceSlot } from './hero-menu.js'
import { LOCALE_NS, en, zh } from './locales.js'
import { installSessionDeleteAndArchiveHooks } from './session-actions.js'
import { UnscopedStatusStore } from './status-store.js'
import { installSettingsPanel } from './settings-panel.js'
import { UNSCOPED_STYLES_CSS } from './ui-primitives.js'
import { installUngroupedMenu } from './ungrouped-menu.js'

export const inject = ['slots', 'locale', 'sessions', 'workspaces', 'uiWorkspace', 'contextMenus']

export function apply(ctx: Record<string, any>): void {
  const t = ctx.locale.bind(LOCALE_NS)
  const controller = new UnscopedDraftController({
    sessions: ctx.sessions,
    workspaces: ctx.workspaces,
    uiWorkspace: ctx.uiWorkspace,
    getActivePanelId: () => ctx.get?.('layout')?.panelInfo?.getSnapshot?.()?.activePanelId ?? null,
    selectPanel: (panelId) => ctx.get?.('layout')?.selectPanel?.(panelId),
    t,
    onNotifyError: (msg) => ctx.contextMenus?.notify?.(msg),
  })
  const statusStore = new UnscopedStatusStore(ctx.sessions)
  const directoryFlowSource = {
    getSnapshot: () => (ctx.slots.entries?.('sidebar.workspaces.directoryFlow')?.length ?? 0) > 0,
    subscribe: (listener: () => void) => ctx.slots.subscribe?.('sidebar.workspaces.directoryFlow', listener) ?? (() => {}),
  }
  ctx.effect(() => () => controller.dispose(), 'dsh-unscoped: draft controller')
  ctx.effect(() => {
    if (typeof document === 'undefined') return () => {}
    const style = document.createElement('style')
    style.dataset.dshUnscopedStyles = 'true'
    style.textContent = UNSCOPED_STYLES_CSS
    document.head.appendChild(style)
    return () => style.remove()
  }, 'dsh-unscoped: styles')
  ctx.effect(() => {
    if (typeof document === 'undefined') return () => {}
    const carrierStyle = document.createElement('style')
    carrierStyle.dataset.dshUnscopedCarrierStyle = 'true'
    document.head.appendChild(carrierStyle)
    const sync = () => {
      const { unscopedActive, carrierSessionId: id } = controller.getSnapshot()
      if (!unscopedActive || !id) {
        carrierStyle.textContent = ''
        return
      }
      const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(id)
        : id.replace(/["\\]/g, '\\$&')
      carrierStyle.textContent = `[data-sidebar-list-area] [data-row-key="session:${escaped}"] { display: none !important; }`
    }
    sync()
    const unsubscribe = controller.subscribe(sync)
    return () => {
      unsubscribe()
      carrierStyle.remove()
    }
  }, 'dsh-unscoped: sidebar carrier')
  ctx.effect(() => {
    const sync = () => {
      const row = Object.values(ctx.sessions.list.getSnapshot().byId).find((item: any) => (item?.retainedBy?.mainView ?? 0) > 0) as any
      controller.syncActiveSession(row?.id ?? row?.sessionId)
    }
    sync()
    const dispose = ctx.sessions.list.subscribe?.(sync)
    return () => dispose?.()
  }, 'dsh-unscoped: active session')
  ctx.effect(() => ctx.locale.register(LOCALE_NS, { zh, en }), 'dsh-unscoped: locale dictionaries')
  void statusStore.refreshMeta().catch(() => {})
  ctx.on?.('connection/reset', () => void statusStore.refreshMeta().catch(() => {}))
  ctx.slots.inject('conversation.hero.workspace', () => ctx.slots.register({
    name: 'conversation.hero.workspace', priority: -10, locale: LOCALE_NS,
    inject: () => ({ controller, createWorkspace: (input: { path: string }) => ctx.workspaces.create(input), hooks: { directoryFlow: directoryFlowSource } }),
  }, HeroUnscopedWorkspaceSlot))
  installSessionDeleteAndArchiveHooks(ctx, statusStore)
  installUngroupedMenu(ctx, statusStore)
  installSettingsPanel(ctx, statusStore)
}
