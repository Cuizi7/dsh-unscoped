import { UnscopedDraftController } from './draft-state.js'
import { HeroUnscopedWorkspaceSlot } from './hero-menu.js'

const LOCALE_NS = 'unscoped'

const zh = {
  'chip.detach': '不使用工作区',
  'chip.unscopedLabel': '不使用工作区',
  'menu.search': '搜索工作区',
  'menu.noResults': '无匹配工作区',
  'menu.addWorkspace': '添加工作区…',
  'menu.dontUseWorkspace': '不使用工作区',
  'menu.defaultWorkspace': '默认工作区',
  'error.materializeFailed': '创建无工作区会话目录失败',
}

const en = {
  'chip.detach': "Don't work in a workspace",
  'chip.unscopedLabel': 'No workspace',
  'menu.search': 'Search workspaces',
  'menu.noResults': 'No matching workspaces',
  'menu.addWorkspace': 'Add workspace…',
  'menu.dontUseWorkspace': "Don't work in a workspace",
  'menu.defaultWorkspace': 'Default workspace',
  'error.materializeFailed': 'Failed to create unscoped session directory',
}

export const inject = ['slots', 'locale', 'sessions', 'workspaces', 'uiWorkspace']

export function apply(ctx: Record<string, any>): void {
  const controller = new UnscopedDraftController({
    sessions: ctx.sessions,
    workspaces: ctx.workspaces,
    uiWorkspace: ctx.uiWorkspace,
  })

  ctx.effect(() => () => controller.dispose(), 'dsh-unscoped: draft controller')
  ctx.effect(
    () => ctx.locale.register(LOCALE_NS, { zh, en }),
    'dsh-unscoped: locale dictionaries',
  )

  ctx.slots.inject('conversation.hero.workspace', () =>
    ctx.slots.register(
      {
        name: 'conversation.hero.workspace',
        priority: -10,
        locale: LOCALE_NS,
        inject: () => ({ controller }),
      },
      HeroUnscopedWorkspaceSlot,
    ),
  )
}
