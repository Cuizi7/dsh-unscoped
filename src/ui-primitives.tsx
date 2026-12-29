import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

export const UNSCOPED_STYLES_CSS = `
[data-dsh-unscoped-hover="true"] > svg:first-of-type { opacity: 0 !important; }
[data-dsh-unscoped-active="true"] { color: var(--dsw-alias-label-secondary) !important; }
[data-dsh-unscoped-active="true"] > svg:first-of-type { color: var(--dsw-alias-label-secondary) !important; opacity: .78; }
[data-dsh-unscoped-active="true"] > span:not([id$="-mark"]) { font-size: 0 !important; line-height: 0 !important; }
[data-dsh-unscoped-active="true"] > span:not([id$="-mark"])::after { content: attr(data-dsh-unscoped-label); font-size: 13px; line-height: 20px; }
[data-row-key="workspace:"][data-dsh-unscoped-menu-open] { background-color: var(--dsw-alias-interactive-bg-hover); }
[data-row-key="workspace:"]:hover > span:last-child, [data-row-key="workspace:"]:focus-within > span:last-child, [data-row-key="workspace:"][data-dsh-unscoped-menu-open] > span:last-child { display: inline-flex !important; }
.dsh-unscoped-menu { position: fixed; display: flex; flex-direction: column; box-sizing: border-box; z-index: 1100; min-width: 228px; max-width: min(340px, calc(100vw - 24px)); padding: 4px; border-radius: var(--dsw-radius-lg, 12px); border: .5px solid var(--dsw-alias-border-l3); background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base)); box-shadow: var(--dsw-elevation-prominent); isolation: isolate; color: var(--dsw-alias-label-primary); }
.dsh-unscoped-menu::before { content: ''; position: absolute; inset: 0; z-index: -1; border-radius: inherit; background: var(--dsw-menu-surface-fill, transparent); backdrop-filter: var(--dsw-menu-backdrop-filter, blur(16px)); pointer-events: none; }
.dsh-unscoped-list { display: flex; min-height: 0; flex-direction: column; overflow-y: auto; max-height: 204px; }
.dsh-unscoped-item { display: flex; align-items: center; gap: 6px; width: 100%; min-height: 34px; padding: 6px 8px; border: 0; border-radius: var(--dsw-radius-md, 8px); background: transparent; color: inherit; font-size: 13px; line-height: 20px; text-align: left; cursor: pointer; }
.dsh-unscoped-item:hover, .dsh-unscoped-item[data-highlighted="true"] { background: var(--dsw-alias-interactive-bg-hover); }
.dsh-unscoped-item-icon { display: inline-flex; flex: none; width: 15px; height: 15px; align-items: center; justify-content: center; color: var(--dsw-alias-label-secondary); }
.dsh-unscoped-item-label { display: flex; flex: 1; min-width: 0; align-items: baseline; gap: 5px; overflow: hidden; }
.dsh-unscoped-item-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dsh-unscoped-item-suffix { flex: none; max-width: 60%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dsw-alias-label-secondary); font-size: 12px; }
.dsh-unscoped-item-check { display: inline-flex; flex: none; width: 14px; height: 14px; align-items: center; justify-content: center; }
.dsh-unscoped-search-wrap { display: flex; flex: none; align-items: center; gap: 6px; padding: 4px 8px 6px; margin-bottom: 3px; border-bottom: .5px solid var(--dsw-alias-border-l2); }
.dsh-unscoped-search-input { flex: 1; min-width: 0; border: 0; outline: 0; background: transparent; color: var(--dsw-alias-label-primary); font-size: 13px; }
@media (pointer: coarse) { .dsh-unscoped-search-input { font-size: 16px; } }
.dsh-unscoped-empty { display: flex; align-items: center; min-height: 34px; padding: 6px 8px; color: var(--dsw-alias-label-secondary); font-size: 13px; }
.dsh-unscoped-footer { display: flex; flex: none; flex-direction: column; margin-top: 3px; padding-top: 3px; border-top: .5px solid var(--dsw-alias-border-l2); }
.dsh-unscoped-chip-detach { position: fixed; z-index: 1090; display: inline-flex; align-items: center; justify-content: center; width: 22px; height: 22px; border: 0; border-radius: 999px; background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); cursor: pointer; }
.dsh-unscoped-tooltip-trigger { display: inline-flex; align-items: center; }
.dsh-unscoped-tooltip { position: fixed; z-index: 1105; transform: translate(-50%, -100%); padding: 3px 8px; border-radius: var(--dsw-radius-sm, 6px); background: var(--dsw-alias-label-primary); color: var(--dsw-alias-bg-base); font-size: 12px; line-height: 18px; white-space: nowrap; pointer-events: none; box-shadow: var(--dsw-elevation-prominent); }
.dsh-unscoped-button { flex-shrink: 0; box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: 32px; padding: 0 12px; border: .5px solid transparent; border-radius: var(--dsw-radius-md, 8px); font: inherit; font-size: 13px; font-weight: 500; line-height: 20px; white-space: nowrap; cursor: pointer; background: transparent; color: var(--dsw-alias-label-primary); }
.dsh-unscoped-button[data-size="sm"] { height: 28px; padding: 0 10px; font-size: 12px; }
.dsh-unscoped-button:disabled { opacity: .45; cursor: default; }
.dsh-unscoped-button:focus-visible, .dsh-unscoped-row-icon-btn:focus-visible { outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); outline-offset: 2px; }
.dsh-unscoped-button-outline { border-color: var(--dsw-alias-border-l3); }
.dsh-unscoped-button-ghost { color: var(--dsw-alias-label-secondary); }
.dsh-unscoped-button-primary { background: var(--dsw-alias-button-primary-fill); color: var(--dsw-alias-label-primary-foreground); }
.dsh-unscoped-button-primary.dsh-unscoped-button-danger { --dsw-alias-button-primary-fill: var(--dsw-alias-state-error-primary); --dsw-alias-button-primary-hover: var(--dsw-alias-state-error-primary); }
.dsh-unscoped-button-outline.dsh-unscoped-button-danger { border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 30%, transparent); color: var(--dsw-alias-state-error-primary); }
@media (hover: hover) { .dsh-unscoped-button-outline:hover:not(:disabled), .dsh-unscoped-button-ghost:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); } .dsh-unscoped-button-primary:hover:not(:disabled) { background: var(--dsw-alias-button-primary-hover); } }
.dsh-unscoped-tag { flex-shrink: 0; display: inline-flex; align-items: center; padding: 1px 8px; border-radius: 999px; font-size: 11px; font-weight: 500; line-height: 17px; white-space: nowrap; }
.dsh-unscoped-tag[data-tone="neutral"] { background: var(--dsw-alias-bg-module-platform); color: var(--dsw-alias-label-secondary); }
.dsh-unscoped-tag[data-tone="info"] { background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 10%, transparent); color: var(--dsw-alias-state-business-primary); }
.dsh-unscoped-tag[data-tone="warning"] { background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 12%, transparent); color: var(--dsw-alias-state-warn-primary); }
.dsh-unscoped-tag[data-tone="danger"] { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent); color: var(--dsw-alias-state-error-primary); }
.dsh-unscoped-settings { min-width: 0; max-width: 100%; border: .5px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l3)); border-radius: var(--dsw-radius-xl, 16px); background: var(--dsw-alias-settings-card-fill, var(--dsw-alias-bg-layer-1)); overflow: hidden; }
.dsh-unscoped-settings-header { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 12px; padding: 16px; }
.dsh-unscoped-settings-heading { min-width: 0; flex: 1 1 180px; }
.dsh-unscoped-settings h2 { margin: 0; font-size: 14px; font-weight: 500; line-height: 20px; }
.dsh-unscoped-settings-root, .dsh-unscoped-settings-metrics { margin: 4px 0 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; word-break: break-word; }
.dsh-unscoped-settings-root code { overflow-wrap: anywhere; word-break: break-word; }
.dsh-unscoped-settings-toolbar { display: inline-flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.dsh-unscoped-settings-list { margin: 0; padding: 0 16px; border-top: .5px solid var(--dsw-alias-border-l2); }
.dsh-unscoped-settings-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 16px; min-width: 0; padding: 12px 0; border-bottom: .5px solid var(--dsw-alias-border-l2); }
.dsh-unscoped-settings-row:last-child { border-bottom: 0; }
.dsh-unscoped-settings-row-main { display: flex; flex: 1; min-width: 0; flex-direction: column; gap: 4px; }
.dsh-unscoped-settings-row-title { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; min-width: 0; max-width: 100%; }
.dsh-unscoped-settings-row-title code { overflow-wrap: anywhere; word-break: break-word; }
.dsh-unscoped-settings-row-meta, .dsh-unscoped-settings-notice { color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
.dsh-unscoped-settings-notice { padding: 12px 16px; border-top: .5px solid var(--dsw-alias-border-l2); font-size: 13px; }
.dsh-unscoped-settings-notice[role="alert"] { color: var(--dsw-alias-state-error-primary); }
.dsh-unscoped-row-icon-btn { display: inline-flex; align-items: center; justify-content: center; cursor: pointer; width: 24px; height: 24px; margin: -4px; padding: 4px; border: 0; border-radius: var(--dsw-radius-xs, 4px); background: transparent; color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary)); }
.dsh-unscoped-row-icon-btn:hover { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-interactive-bg-hover); }
@media (hover: none) { .dsh-unscoped-row-icon-btn { display: none; } }
.dsh-unscoped-modal-mask { position: fixed; inset: 0; z-index: 1200; display: grid; place-items: center; padding: 16px; backdrop-filter: var(--dsw-mask-blur); }
.dsh-unscoped-modal-mask::after { content: ''; position: absolute; inset: 0; z-index: -1; background: var(--dsw-alias-bg-mask-1); }
.dsh-unscoped-modal-card { width: min(440px, 100%); border-radius: var(--dsw-radius-panel, 16px); background: var(--dsw-alias-bg-layer-2); box-shadow: var(--dsw-elevation-prominent); padding-bottom: 24px; color: var(--dsw-alias-label-primary); }
.dsh-unscoped-modal-header { display: flex; align-items: center; gap: 8px; padding: 20px 24px 0; }
.dsh-unscoped-modal-header h2 { flex: 1; margin: 0; font-size: 16px; line-height: 22px; }
.dsh-unscoped-modal-close { display: inline-flex; width: 28px; height: 28px; align-items: center; justify-content: center; padding: 0; border: 0; border-radius: var(--dsw-radius-sm, 8px); background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer; }
.dsh-unscoped-modal-close:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.dsh-unscoped-modal-body { display: flex; flex-direction: column; gap: 10px; padding: 12px 24px 20px; color: var(--dsw-alias-label-secondary); font-size: 14px; line-height: 22px; }
.dsh-unscoped-modal-body p { margin: 0; }
.dsh-unscoped-modal-body [role="alert"] { color: var(--dsw-alias-state-error-primary); font-size: 13px; }
.dsh-unscoped-modal-target { display: flex; flex-direction: column; gap: 3px; padding: 10px 12px; border-radius: var(--dsw-radius-md, 10px); background: var(--dsw-alias-bg-module-platform); }
.dsh-unscoped-modal-target strong { color: var(--dsw-alias-label-primary); font-size: 13px; font-weight: 500; }
.dsh-unscoped-modal-target code { color: var(--dsw-alias-label-secondary); font-family: var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); font-size: 12px; line-height: 18px; overflow-wrap: anywhere; }
.dsh-unscoped-modal-footer { display: flex; justify-content: flex-end; gap: 8px; padding: 0 24px; }
`

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const index = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)))
  return `${(bytes / 1024 ** index).toFixed(index ? 1 : 0)} ${units[index]}`
}

export function abbreviateHome(path: string, home = typeof process === 'undefined' ? undefined : process.env.HOME): string {
  return home && path.startsWith(`${home}/`) ? `~/${path.slice(home.length + 1)}` : path
}

export function UnscopedButton({ variant = 'outline', size = 'md', danger, ...props }: any) {
  return (
    <button
      {...props}
      data-size={size === 'sm' ? 'sm' : undefined}
      className={`dsh-unscoped-button dsh-unscoped-button-${variant}${danger ? ' dsh-unscoped-button-danger' : ''}`}
    />
  )
}

export function UnscopedTag({ tone, children }: { tone: string; children: ReactNode }) {
  return <span className="dsh-unscoped-tag" data-tone={tone}>{children}</span>
}

export function WarningTriangleIcon() {
  return <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" style={{ flex: 'none', color: 'var(--dsw-alias-state-warn-primary)' }}><path d="M9 2.1 16.2 15H1.8L9 2.1Z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" /><path d="M9 6.2v4.4M9 13.1v.1" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
}

export function CircleDetachSvg() {
  const maskId = `dsh-detach-${useId().replace(/:/g, '')}`
  return <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><defs><mask id={maskId}><rect width="16" height="16" fill="#fff" /><path d="m5.6 5.6 4.8 4.8m0-4.8-4.8 4.8" stroke="#000" strokeWidth="1.5" /></mask></defs><circle cx="8" cy="8" r="6.8" fill="currentColor" mask={`url(#${maskId})`} /></svg>
}

export function UnscopedTooltip({ children, content, delayMs = 300 }: any) {
  const trigger = useRef<HTMLSpanElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [open, setOpen] = useState(false)
  const [rect, setRect] = useState<DOMRect | null>(null)
  useEffect(() => {
    if (!open) return
    const update = () => trigger.current && setRect(trigger.current.getBoundingClientRect())
    update()
    window.addEventListener('scroll', update, true)
    window.addEventListener('resize', update)
    return () => { window.removeEventListener('scroll', update, true); window.removeEventListener('resize', update) }
  }, [open])
  const clearTimer = () => { if (timer.current !== null) clearTimeout(timer.current) }
  useEffect(() => clearTimer, [])
  const show = () => { clearTimer(); timer.current = setTimeout(() => setOpen(true), delayMs) }
  const hide = () => { clearTimer(); setOpen(false) }
  const top = rect && (rect.top < 36 ? rect.bottom + 6 : rect.top - 6)
  return <span ref={trigger} className="dsh-unscoped-tooltip-trigger" onMouseEnter={show} onMouseLeave={hide} onFocus={show} onBlur={hide}>{children}{open && rect && typeof document !== 'undefined' && createPortal(<span role="tooltip" className="dsh-unscoped-tooltip" style={{ left: Math.round(rect.left + rect.width / 2), top: Math.round(top!) }}>{content}</span>, document.body)}</span>
}

export function UnscopedMenu({ anchorRef, open, onClose, children, search, footer, maxVisibleRows = 6, autoFocusRef, onKeyDown, 'data-testid': testId }: any) {
  const ref = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState<{ left: number; top: number; maxHeight: number; transform?: string } | null>(null)
  useLayoutEffect(() => {
    if (!open) {
      setPosition(null)
      return
    }
    const update = () => {
      const rect = anchorRef?.current?.getBoundingClientRect()
      if (!rect) return setPosition(null)
      const below = window.innerHeight - rect.bottom - 18
      const above = rect.top - 18
      const openAbove = below < maxVisibleRows * 34 && above > below
      setPosition({
        left: Math.max(12, Math.min(rect.left, window.innerWidth - 260)),
        top: openAbove ? rect.top - 6 : rect.bottom + 6,
        maxHeight: openAbove ? above : below,
        transform: openAbove ? 'translateY(-100%)' : undefined,
      })
    }
    update()
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    return () => {
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
    }
  }, [open, anchorRef, maxVisibleRows])

  const visible = open && position !== null
  useLayoutEffect(() => {
    if (visible) (autoFocusRef?.current ?? ref.current)?.focus()
  }, [visible, autoFocusRef])

  useEffect(() => {
    if (!open) return
    const outside = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (target && !ref.current?.contains(target) && !anchorRef?.current?.contains(target)) onClose()
    }
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); onClose(); anchorRef?.current?.focus() }
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', key, true)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('keydown', key, true)
    }
  }, [open, anchorRef, onClose])

  if (!open || !position || typeof document === 'undefined') return null
  return createPortal(
    <div ref={ref} role="menu" tabIndex={-1} data-testid={testId} className="dsh-unscoped-menu" style={position} onKeyDown={onKeyDown}>
      {search}
      <div className="dsh-unscoped-list">{children}</div>
      {footer && <div className="dsh-unscoped-footer">{footer}</div>}
    </div>,
    document.body,
  )
}

export function UnscopedModal({ open = true, onClose, title, description, children, footer, tone, closeLabel = 'Close', busy, 'data-testid': testId }: any) {
  const titleId = useId()
  const cardRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const card = cardRef.current
    if (!open || !card) return
    const previous = document.activeElement as HTMLElement | null
    const initial = card.querySelector<HTMLElement>('[data-modal-autofocus]') ?? card
    initial.focus()
    return () => previous?.focus()
  }, [open])

  useEffect(() => {
    if (!open) return
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) {
        event.preventDefault()
        onClose?.()
      }
      const card = cardRef.current
      if (event.key !== 'Tab' || !card) return
      const controls = card.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex="0"]')
      const first = controls[0] ?? card
      const last = controls[controls.length - 1] ?? card
      const active = document.activeElement
      if (!card.contains(active) || active === card || active === (event.shiftKey ? first : last)) {
        event.preventDefault()
        const next = event.shiftKey ? last : first
        next.focus()
      }
    }
    document.addEventListener('keydown', key, true)
    return () => document.removeEventListener('keydown', key, true)
  }, [open, busy, onClose])
  if (!open || typeof document === 'undefined') return null
  return createPortal(
    <div className="dsh-unscoped-modal-mask" role="dialog" aria-modal="true" aria-labelledby={titleId} data-testid={testId}
      onClick={(event) => !busy && event.target === event.currentTarget && onClose?.()}>
      <div ref={cardRef} className="dsh-unscoped-modal-card" tabIndex={-1}>
        <header className="dsh-unscoped-modal-header">
          {tone === 'warning' && <WarningTriangleIcon />}
          <h2 id={titleId}>{title}</h2>
          <button className="dsh-unscoped-modal-close" type="button" aria-label={closeLabel} disabled={busy} onClick={onClose}><CloseIcon /></button>
        </header>
        <div className="dsh-unscoped-modal-body">{description && <p>{description}</p>}{children}</div>
        {footer ?? <div className="dsh-unscoped-modal-footer"><UnscopedButton onClick={onClose}>{closeLabel}</UnscopedButton></div>}
      </div>
    </div>,
    document.body,
  )
}

export function FolderIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M2.2 4.3C2.2 3.58 2.78 3 3.5 3H6.15C6.52 3 6.87 3.16 7.11 3.44L7.78 4.2H12.5C13.22 4.2 13.8 4.78 13.8 5.5V11.7C13.8 12.42 13.22 13 12.5 13H3.5C2.78 13 2.2 12.42 2.2 11.7V4.3Z"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function PlusIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M8 3.25V12.75M3.25 8H12.75"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
      />
    </svg>
  )
}

export function CloseIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M4.3 4.3L11.7 11.7M11.7 4.3L4.3 11.7"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
      />
    </svg>
  )
}

export function CheckIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M3.2 8.4L6.4 11.6L12.8 4.6"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function SearchIcon() {
  return (
    <svg
      className="dsh-unscoped-search-icon"
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
    >
      <circle cx="7.1" cy="7.1" r="4.3" stroke="currentColor" strokeWidth="1.3" />
      <path
        d="M10.4 10.4L13.4 13.4"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
      />
    </svg>
  )
}

export function TrashIcon({ size = 16 }) {
  return <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true"><path d="M3 4h10m-7 0V2h4v2m-5 2v6m4-6v6M4 4l1 10h6l1-10" stroke="currentColor" fill="none" /></svg>
}
