import { UnscopedDraftController } from './draft-state.js'
import { HeroUnscopedWorkspaceSlot } from './hero-menu.js'
import { LOCALE_NS, zh, en } from './locales.js'
import { UNSCOPED_STYLES_CSS } from './ui-primitives.js'
import { UnscopedStatusStore } from './status-store.js'
import { installSessionDeleteAndArchiveHooks } from './session-actions.js'
import { installUngroupedMenu } from './ungrouped-menu.js'
import { installSettingsPanel } from './settings-panel.js'

export const inject = ['slots', 'locale', 'sessions', 'workspaces', 'uiWorkspace', 'contextMenus']

export function apply(ctx: Record<string, any>): void {
  const controller = new UnscopedDraftController({ sessions: ctx.sessions, workspaces: ctx.workspaces, uiWorkspace: ctx.uiWorkspace })
  const statusStore = new UnscopedStatusStore(ctx.sessions)
  ctx.effect(() => () => controller.dispose(), 'dsh-unscoped: draft controller')
  ctx.effect(() => { if (typeof document === 'undefined') return () => {}; const style = document.createElement('style'); style.dataset.dshUnscopedStyles = 'true'; style.textContent = UNSCOPED_STYLES_CSS; document.head.appendChild(style); return () => style.remove() }, 'dsh-unscoped: styles')
  ctx.effect(() => { const sync = () => { const row = Object.values(ctx.sessions.list.getSnapshot().byId).find((r: any) => (r?.retainedBy?.mainView ?? 0) > 0) as any; controller.syncActiveSession(row?.id ?? row?.sessionId) }; sync(); const off = ctx.sessions.list.subscribe?.(sync); return () => off?.() }, 'dsh-unscoped: active session')
  ctx.effect(() => ctx.locale.register(LOCALE_NS, { zh, en }), 'dsh-unscoped: locale dictionaries')
  void statusStore.refreshMeta().catch(() => {})
  ctx.on?.('connection/reset', () => { void statusStore.refreshMeta().catch(() => {}) })
  ctx.slots.inject('conversation.hero.workspace', () => ctx.slots.register({ name: 'conversation.hero.workspace', priority: -10, locale: LOCALE_NS, inject: () => ({ controller, createWorkspace: ctx.workspaces.create?.bind(ctx.workspaces), useDirectoryFlowAvailable: ctx.slots.entries?.('directory.browser')?.length > 0 }) }, HeroUnscopedWorkspaceSlot))
  installSessionDeleteAndArchiveHooks(ctx, statusStore)
  installUngroupedMenu(ctx, statusStore)
  installSettingsPanel(ctx, statusStore)
}
