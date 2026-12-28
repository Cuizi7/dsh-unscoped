import { PLUGIN_NAME } from './shared.js'

declare global {
  interface Window {
    __ModuleLoader__?: {
      load(spec: {
        id: string
        factory: (require: (id: string) => unknown) => {
          inject?: string[]
          apply(ctx: Record<string, any>): void
        }
      }): void
    }
  }
}

window.__ModuleLoader__?.load({
  id: PLUGIN_NAME,
  factory() {
    return {
      inject: ['slots'],
      apply() {},
    }
  },
})
