import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import type { UnscopedDraftController } from './draft-state.js'
import { UnscopedMenu, UnscopedModal, UnscopedButton } from './ui-primitives.js'

const DEFAULT_WORKSPACE_DIRECTORY = 'default-workspace'
const VISIBLE_WORKSPACE_ROWS = 6
const ROW_HEIGHT_PX = 34

export interface WorkspaceRowView {
  readonly workspaceId: string
  readonly title: string
  readonly path: string
  readonly sessionIds: readonly string[]
}

export interface HeroWorkspaceSlotProps {
  readonly open: boolean
  readonly anchorRef?: RefObject<HTMLElement | null>
  readonly selectedId?: string
  readonly onPick: (workspaceId: string) => void
  readonly onClose: () => void
  readonly useWorkspaces: <S>(
    selector: (state: { readonly phase: string; readonly items: readonly WorkspaceRowView[] }) => S,
  ) => S
  readonly renderFactorySlot: (
    name: string,
    input: Record<string, unknown>,
    options?: Record<string, unknown>,
  ) => React.ReactNode
  readonly t: (key: string) => string
  readonly controller: UnscopedDraftController
  readonly createWorkspace?: (input: { path: string }) => Promise<{ workspaceId: string }>
  readonly useDirectoryFlowAvailable?: boolean
}

function workspaceDisplayTitle(title: string, localizedDefault: string): string {
  return title === DEFAULT_WORKSPACE_DIRECTORY ? localizedDefault : title
}

function computeDistinguishingSuffixes(
  rows: readonly { readonly id: string; readonly title: string; readonly path: string }[],
): Map<string, string> {
  const byTitle = new Map<string, typeof rows[number][]>()
  for (const row of rows) {
    const group = byTitle.get(row.title) ?? []
    group.push(row)
    byTitle.set(row.title, group)
  }
  const suffixes = new Map<string, string>()
  for (const group of byTitle.values()) {
    if (group.length <= 1) continue
    const splitPaths = group.map((item) => ({
      id: item.id,
      parts: item.path.split(/[\\/]+/).filter(Boolean),
    }))
    for (const entry of splitPaths) {
      let depth = 1
      while (depth < entry.parts.length) {
        const candidate = entry.parts.slice(-depth).join('/')
        const collision = splitPaths.some(
          (other) =>
            other.id !== entry.id && other.parts.slice(-depth).join('/') === candidate,
        )
        if (!collision) {
          suffixes.set(entry.id, candidate)
          break
        }
        depth++
      }
      if (!suffixes.has(entry.id)) {
        suffixes.set(entry.id, entry.parts.join('/'))
      }
    }
  }
  return suffixes
}

function matchesQuery(title: string, pathStr: string, rawQuery: string): boolean {
  const terms = rawQuery.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (terms.length === 0) return true
  const tLower = title.toLowerCase()
  const pLower = pathStr.toLowerCase()
  return terms.every((term) => tLower.includes(term) || pLower.includes(term))
}

const MENU_CSS = `
[data-dsh-unscoped-hover="true"] > svg:first-of-type {
  opacity: 0 !important;
}
[data-dsh-unscoped-active="true"] {
  color: var(--dsw-alias-label-secondary) !important;
}
[data-dsh-unscoped-active="true"] > svg:first-of-type {
  color: var(--dsw-alias-label-secondary) !important;
  opacity: 0.78;
}
[data-dsh-unscoped-active="true"] > span:not([id$="-mark"]) {
  font-size: 0 !important;
  line-height: 0 !important;
}
[data-dsh-unscoped-active="true"] > span:not([id$="-mark"])::after {
  content: attr(data-dsh-unscoped-label);
  font-size: 13px;
  line-height: 20px;
}
.dsh-unscoped-chip-detach {
  position: fixed;
  z-index: 1090;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  margin: 0;
  border: none;
  border-radius: 999px;
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
  cursor: pointer;
}
.dsh-unscoped-chip-detach:focus-visible {
  outline: 1.5px solid var(--dsw-alias-label-primary);
  outline-offset: 1px;
}
.dsh-unscoped-tooltip {
  position: fixed;
  z-index: 1105;
  transform: translate(-50%, -100%);
  padding: 3px 8px;
  border-radius: var(--dsw-radius-sm, 6px);
  background: var(--dsw-alias-tooltip-bg, var(--dsw-alias-label-primary));
  color: var(--dsw-alias-tooltip-label, var(--dsw-alias-bg-base));
  font-size: 12px;
  line-height: 18px;
  font-weight: 500;
  white-space: nowrap;
  pointer-events: none;
  box-shadow: var(--dsw-elevation-prominent);
}
.dsh-unscoped-menu {
  position: fixed;
  z-index: 1100;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  min-width: 228px;
  max-width: min(340px, calc(100vw - 24px));
  padding: 4px;
  border-radius: var(--dsw-radius-lg, 12px);
  background-color: var(--dsw-alias-bg-base);
  background-image: linear-gradient(var(--dsw-menu-surface-fill, transparent), var(--dsw-menu-surface-fill, transparent));
  backdrop-filter: var(--dsw-menu-backdrop-filter, blur(16px));
  --dsw-elevation-stroke-color: var(--dsw-alias-border-l1);
  box-shadow: var(--dsw-elevation-prominent, 0 8px 28px rgba(0, 0, 0, 0.16));
  border: 0.5px solid var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-primary);
}
.dsh-unscoped-search-wrap {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px 6px;
  margin-bottom: 3px;
  border-bottom: 0.5px solid var(--dsw-alias-border-l2);
}
.dsh-unscoped-search-icon {
  flex: none;
  color: var(--dsw-alias-label-caption);
}
.dsh-unscoped-search-input {
  flex: 1;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  line-height: 20px;
  padding: 0;
}
.dsh-unscoped-search-input::placeholder {
  color: var(--dsw-alias-label-caption);
}
.dsh-unscoped-list {
  display: flex;
  flex-direction: column;
  overflow-y: auto;
  max-height: ${VISIBLE_WORKSPACE_ROWS * ROW_HEIGHT_PX}px;
}
.dsh-unscoped-empty {
  display: flex;
  align-items: center;
  min-height: ${ROW_HEIGHT_PX}px;
  padding: 6px 8px;
  font-size: 13px;
  line-height: 20px;
  color: var(--dsw-alias-label-secondary);
}
.dsh-unscoped-footer {
  display: flex;
  flex-direction: column;
  margin-top: 3px;
  padding-top: 3px;
  border-top: 0.5px solid var(--dsw-alias-border-l2);
}
.dsh-unscoped-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: ${ROW_HEIGHT_PX}px;
  padding: 6px 8px;
  border: none;
  border-radius: var(--dsw-radius-md, 8px);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  line-height: 20px;
  text-align: left;
  cursor: pointer;
}
.dsh-unscoped-item:hover,
.dsh-unscoped-item:focus-visible,
.dsh-unscoped-item[data-highlighted="true"] {
  background: var(--dsw-alias-interactive-bg-hover);
  outline: none;
}
.dsh-unscoped-item-icon {
  display: inline-flex;
  flex: none;
  width: 15px;
  height: 15px;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-menu-icon, var(--dsw-alias-label-secondary));
}
.dsh-unscoped-item-label {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: baseline;
  gap: 5px;
  overflow: hidden;
}
.dsh-unscoped-item-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dsh-unscoped-item-suffix {
  flex: none;
  max-width: 60%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}
.dsh-unscoped-item-check {
  display: inline-flex;
  flex: none;
  width: 14px;
  height: 14px;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-label-primary);
}
`

function FolderSvg() {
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

function PlusSvg() {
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

function CrossSvg() {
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

function CheckSvg() {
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

function SearchSvg() {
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

function CircleDetachSvg() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <defs>
        <mask id="dsh-unscoped-detach-cut">
          <rect width="16" height="16" fill="#FFFFFF" />
          <path
            d="M5.6 5.6L10.4 10.4M10.4 5.6L5.6 10.4"
            stroke="#000000"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </mask>
      </defs>
      <circle cx="8" cy="8" r="6.8" fill="currentColor" mask="url(#dsh-unscoped-detach-cut)" />
    </svg>
  )
}

function isPointInsideRect(x: number, y: number, rect: DOMRect): boolean {
  return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom
}

function findChipLabelSpan(chip: HTMLElement): HTMLElement | null {
  for (const child of Array.from(chip.children)) {
    if (child.tagName === 'SPAN' && !child.id.endsWith('-mark')) {
      return child as HTMLElement
    }
  }
  return null
}

export function HeroUnscopedWorkspaceSlot({
  open,
  anchorRef,
  selectedId,
  onPick,
  onClose,
  useWorkspaces,
  renderFactorySlot,
  t,
  controller, createWorkspace, useDirectoryFlowAvailable = true,
}: HeroWorkspaceSlotProps) {
  const draftSnap = useSyncExternalStore(
    (cb) => controller.subscribe(cb),
    () => controller.getSnapshot(),
  )
  const unscopedActive = draftSnap.unscopedActive
  const workspacesSnap = useWorkspaces((s) => s)
  const workspaces = workspacesSnap.items

  const [query, setQuery] = useState('')
  const [addFlowOpen, setAddFlowOpen] = useState(false)
  const [pickingFolder, setPickingFolder] = useState(false)
  const [folderError, setFolderError] = useState<string | null>(null)
  const [chipPointerHovered, setChipPointerHovered] = useState(false)
  const [chipFocusHovered, setChipFocusHovered] = useState(false)
  const chipHovered = chipPointerHovered || chipFocusHovered
  const [detachPos, setDetachPos] = useState<{ cx: number; cy: number; chipTop: number } | null>(
    null,
  )
  const [menuPos, setMenuPos] = useState<{
    left: number
    top?: number
    bottom?: number
  }>({ left: 16, top: 80 })
  const [highlightIdx, setHighlightIdx] = useState<number>(-1)

  const menuRef = useRef<HTMLDivElement>(null)
  const detachBtnRef = useRef<HTMLButtonElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null)
  const savedAriaLabelRef = useRef<string | null>(null)

  const defaultWorkspaceName = t('menu.defaultWorkspace')
  const unscopedChipLabel = t('chip.unscopedLabel')
  const detachLabel = t('chip.detach')

  // Reset search query when menu closes; clear hover state when menu opens
  useEffect(() => {
    if (open) {
      setChipPointerHovered(false)
      setChipFocusHovered(false)
    } else {
      if (query !== '') setQuery('')
      setHighlightIdx(-1)
    }
  }, [open, query])

  // Sync chip visual label purely via CSS data-attributes (preserving React 19's Text fiber node intact!)
  useLayoutEffect(() => {
    const anchor = anchorRef?.current
    if (!anchor) return
    const span = findChipLabelSpan(anchor)

    if (unscopedActive) {
      if (savedAriaLabelRef.current === null) {
        savedAriaLabelRef.current = anchor.getAttribute('aria-label')
      }
      anchor.setAttribute('data-dsh-unscoped-active', 'true')
      anchor.setAttribute('aria-label', unscopedChipLabel)
      span?.setAttribute('data-dsh-unscoped-label', unscopedChipLabel)
    } else {
      anchor.removeAttribute('data-dsh-unscoped-active')
      span?.removeAttribute('data-dsh-unscoped-label')
      if (savedAriaLabelRef.current !== null) {
        anchor.setAttribute('aria-label', savedAriaLabelRef.current)
        savedAriaLabelRef.current = null
      }
    }

    return () => {
      anchor.removeAttribute('data-dsh-unscoped-active')
      span?.removeAttribute('data-dsh-unscoped-label')
      if (savedAriaLabelRef.current !== null) {
        anchor.setAttribute('aria-label', savedAriaLabelRef.current)
        savedAriaLabelRef.current = null
      }
    }
  }, [anchorRef, unscopedActive, unscopedChipLabel])

  // Hover tracking on the WorkspaceChip button for the Codex-style ⊗ detach control
  const measureDetachPosition = useCallback(() => {
    const anchor = anchorRef?.current
    if (!anchor) return null
    const folderSvg = anchor.querySelector('svg')
    const chipRect = anchor.getBoundingClientRect()
    const iconRect = folderSvg ? folderSvg.getBoundingClientRect() : chipRect
    return {
      cx: iconRect.left + iconRect.width / 2,
      cy: iconRect.top + iconRect.height / 2,
      chipTop: chipRect.top,
    }
  }, [anchorRef])

  const syncDetachPosition = useCallback(() => {
    const pos = measureDetachPosition()
    if (!pos) return
    setDetachPos((prev) =>
      prev &&
      prev.cx === pos.cx &&
      prev.cy === pos.cy &&
      prev.chipTop === pos.chipTop
        ? prev
        : pos,
    )
  }, [measureDetachPosition])

  useEffect(() => {
    const anchor = anchorRef?.current
    if (!anchor) return
    const onPointerEnterOrMove = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return
      lastPointerRef.current = { x: event.clientX, y: event.clientY }
      syncDetachPosition()
      setChipPointerHovered(true)
    }
    const onFocusIn = () => {
      if (!anchor.matches(':focus-visible')) return
      syncDetachPosition()
      setChipFocusHovered(true)
    }
    const onFocusOut = (event: FocusEvent) => {
      const next = event.relatedTarget as Node | null
      if (next && (anchor.contains(next) || detachBtnRef.current?.contains(next))) return
      setChipFocusHovered(false)
    }
    // Note: Do NOT dismiss on anchor `pointerleave`! Mounting the portaled ⊗ button
    // directly over anchor's folder icon occludes anchor under a stationary cursor,
    // causing Chromium's vsync hover recomputation to fire `pointerleave` on anchor.
    // Pointer exit is tracked geometrically via union(anchorRect, detachRect) below.
    anchor.addEventListener('pointerenter', onPointerEnterOrMove)
    anchor.addEventListener('pointermove', onPointerEnterOrMove)
    anchor.addEventListener('focusin', onFocusIn)
    anchor.addEventListener('focusout', onFocusOut)
    return () => {
      anchor.removeEventListener('pointerenter', onPointerEnterOrMove)
      anchor.removeEventListener('pointermove', onPointerEnterOrMove)
      anchor.removeEventListener('focusin', onFocusIn)
      anchor.removeEventListener('focusout', onFocusOut)
      anchor.removeAttribute('data-dsh-unscoped-hover')
    }
  }, [anchorRef, syncDetachPosition])

  useEffect(() => {
    if (!chipPointerHovered) return
    const isInsideHoverZone = (x: number, y: number): boolean => {
      const anchor = anchorRef?.current
      if (anchor && isPointInsideRect(x, y, anchor.getBoundingClientRect())) {
        return true
      }
      const detach = detachBtnRef.current
      if (detach && isPointInsideRect(x, y, detach.getBoundingClientRect())) {
        return true
      }
      return false
    }
    const onWindowPointerMove = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return
      lastPointerRef.current = { x: event.clientX, y: event.clientY }
      if (!isInsideHoverZone(event.clientX, event.clientY)) {
        setChipPointerHovered(false)
      }
    }
    const onWindowLeaveOrBlur = () => {
      setChipPointerHovered(false)
    }
    const onScrollOrResize = () => {
      syncDetachPosition()
      const last = lastPointerRef.current
      if (last && !isInsideHoverZone(last.x, last.y)) {
        setChipPointerHovered(false)
      }
    }
    window.addEventListener('pointermove', onWindowPointerMove, { passive: true })
    document.documentElement.addEventListener('pointerleave', onWindowLeaveOrBlur)
    window.addEventListener('blur', onWindowLeaveOrBlur)
    window.addEventListener('scroll', onScrollOrResize, true)
    window.addEventListener('resize', onScrollOrResize)
    return () => {
      window.removeEventListener('pointermove', onWindowPointerMove)
      document.documentElement.removeEventListener('pointerleave', onWindowLeaveOrBlur)
      window.removeEventListener('blur', onWindowLeaveOrBlur)
      window.removeEventListener('scroll', onScrollOrResize, true)
      window.removeEventListener('resize', onScrollOrResize)
    }
  }, [chipPointerHovered, anchorRef, syncDetachPosition])

  const showDetachControl =
    chipHovered && !unscopedActive && selectedId !== undefined && !open

  useLayoutEffect(() => {
    const anchor = anchorRef?.current
    if (!anchor) return
    if (showDetachControl) {
      anchor.setAttribute('data-dsh-unscoped-hover', 'true')
      syncDetachPosition()
    } else {
      anchor.removeAttribute('data-dsh-unscoped-hover')
    }
  }, [anchorRef, showDetachControl, syncDetachPosition])

  // Position dropdown menu when open
  const updateMenuPosition = useCallback(() => {
    const anchor = anchorRef?.current
    if (!anchor) return
    const rect = anchor.getBoundingClientRect()
    const menuWidth = menuRef.current?.offsetWidth ?? 248
    const estimatedHeight = menuRef.current?.offsetHeight ?? 280
    const clampedLeft = Math.max(
      12,
      Math.min(rect.left, window.innerWidth - menuWidth - 12),
    )
    const roomBelow = window.innerHeight - rect.bottom - 16
    const roomAbove = rect.top - 16
    if (roomBelow >= estimatedHeight || roomBelow >= roomAbove) {
      setMenuPos({ left: clampedLeft, top: rect.bottom + 6 })
    } else {
      setMenuPos({ left: clampedLeft, bottom: window.innerHeight - rect.top + 6 })
    }
  }, [anchorRef])

  useLayoutEffect(() => {
    if (!open) return
    updateMenuPosition()
    const onResizeOrScroll = () => updateMenuPosition()
    window.addEventListener('resize', onResizeOrScroll)
    window.addEventListener('scroll', onResizeOrScroll, true)
    return () => {
      window.removeEventListener('resize', onResizeOrScroll)
      window.removeEventListener('scroll', onResizeOrScroll, true)
    }
  }, [open, updateMenuPosition, workspaces.length, query])

  // Focus search input (or menu) when opened & dismiss on outside pointer / Escape
  useEffect(() => {
    if (!open) return
    const focusTimer = setTimeout(() => {
      if (searchInputRef.current) {
        searchInputRef.current.focus()
      } else {
        menuRef.current?.focus()
      }
    }, 0)

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (!target) return
      if (menuRef.current?.contains(target)) return
      if (anchorRef?.current?.contains(target)) return
      onClose()
    }
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onClose()
        anchorRef?.current?.focus()
      }
    }

    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      clearTimeout(focusTimer)
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open, onClose, anchorRef])

  const listedWorkspaces = useMemo(() => {
    const rows = workspaces.map((ws) => ({
      id: ws.workspaceId,
      title: workspaceDisplayTitle(ws.title, defaultWorkspaceName),
      path: ws.path,
    }))
    const suffixes = computeDistinguishingSuffixes(rows)
    return rows.map((row) => ({ ...row, suffix: suffixes.get(row.id) }))
  }, [workspaces, defaultWorkspaceName])

  const filteredWorkspaces = useMemo(
    () => listedWorkspaces.filter((row) => matchesQuery(row.title, row.path, query)),
    [listedWorkspaces, query],
  )

  const handleRealWorkspacePick = useCallback(
    (workspaceId: string) => {
      setAddFlowOpen(false)
      onClose()
      void controller.selectWorkspace(workspaceId, onPick)
    },
    [controller, onClose, onPick],
  )

  const handleActivateUnscoped = useCallback(() => {
    const anchor = anchorRef?.current
    const sid =
      anchor
        ?.closest<HTMLElement>('[data-conversation-session]')
        ?.getAttribute('data-conversation-session') ?? undefined
    setChipPointerHovered(false)
    setChipFocusHovered(false)
    onClose()
    void controller.activateUnscoped(sid || undefined).catch(() => {})
  }, [anchorRef, controller, onClose])

  const handleOpenAddWorkspace = useCallback(() => {
    onClose()
    setAddFlowOpen(true)
  }, [onClose])

  const onPicked = useCallback(async (path: string) => {
    setPickingFolder(true)
    try {
      if (!createWorkspace) throw new Error(t('error.noWorkspaceAvailable'))
      const ws = await createWorkspace({ path })
      setAddFlowOpen(false)
      void controller.selectWorkspace(ws.workspaceId, onPick)
    } catch (error) {
      setAddFlowOpen(false)
      setFolderError(error instanceof Error ? error.message : String(error))
    } finally { setPickingFolder(false) }
  }, [createWorkspace, controller, onPick, t])

  const totalNavigable = filteredWorkspaces.length + 2

  const handleMenuKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLElement>) => {
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        setHighlightIdx((prev) => (prev + 1) % totalNavigable)
      } else if (event.key === 'ArrowUp') {
        event.preventDefault()
        setHighlightIdx((prev) => (prev <= 0 ? totalNavigable - 1 : prev - 1))
      } else if (
        event.key === 'Enter' &&
        true
      ) {
        const idx =
          highlightIdx >= 0 ? highlightIdx : filteredWorkspaces.length > 0 ? 0 : -1
        if (idx < 0) return
        event.preventDefault()
        if (idx < filteredWorkspaces.length) {
          handleRealWorkspacePick(filteredWorkspaces[idx].id)
        } else if (idx === filteredWorkspaces.length) {
          handleOpenAddWorkspace()
        } else {
          handleActivateUnscoped()
        }
      }
    },
    [
      totalNavigable,
      highlightIdx,
      filteredWorkspaces,
      handleRealWorkspacePick,
      handleOpenAddWorkspace,
      handleActivateUnscoped,
    ],
  )

  const showSearch = workspaces.length > 1

  return (
    <>
      {showDetachControl &&
        detachPos &&
        typeof document !== 'undefined' &&
        createPortal(
          <>
            <button
              ref={detachBtnRef}
              type="button"
              className="dsh-unscoped-chip-detach"
              data-testid="dsh-unscoped-chip-detach"
              aria-label={detachLabel}
              style={{
                left: `${Math.round(detachPos.cx - 11)}px`,
                top: `${Math.round(detachPos.cy - 11)}px`,
              }}
              onBlur={(event) => {
                const next = event.relatedTarget as Node | null
                if (next && anchorRef?.current?.contains(next)) return
                setChipFocusHovered(false)
              }}
              onClick={(event) => {
                event.preventDefault()
                event.stopPropagation()
                handleActivateUnscoped()
              }}
            >
              <CircleDetachSvg />
            </button>
            <div
              className="dsh-unscoped-tooltip"
              data-testid="dsh-unscoped-chip-tooltip"
              role="tooltip"
              style={{
                left: `${Math.round(detachPos.cx)}px`,
                top: `${Math.round(detachPos.chipTop - 6)}px`,
              }}
            >
              {detachLabel}
            </div>
          </>,
          document.body,
        )}

      <UnscopedMenu anchorRef={anchorRef} open={open} onClose={onClose} menuRef={menuRef} data-testid="dsh-unscoped-menu" onKeyDown={handleMenuKeyDown}>
            {showSearch && (
              <div className="dsh-unscoped-search-wrap">
                <SearchSvg />
                <input
                  ref={searchInputRef}
                  type="text"
                  className="dsh-unscoped-search-input"
                  placeholder={t('menu.search')}
                  aria-label={t('menu.search')}
                  value={query}
                  onChange={(e) => {
                    const nextQuery = e.target.value
                    setQuery(nextQuery)
                    const anyMatch = listedWorkspaces.some((row) =>
                      matchesQuery(row.title, row.path, nextQuery),
                    )
                    setHighlightIdx(anyMatch ? 0 : -1)
                  }}
                />
              </div>
            )}

            <div className="dsh-unscoped-list">
              {workspaces.length > 0 && filteredWorkspaces.length === 0 ? (
                <div className="dsh-unscoped-empty">{t('menu.noResults')}</div>
              ) : (
                filteredWorkspaces.map((ws, idx) => {
                  const isSelected = !unscopedActive && selectedId === ws.id
                  return (
                    <button
                      key={ws.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={isSelected ? 'true' : 'false'}
                      data-testid="dsh-unscoped-workspace-item"
                      data-highlighted={highlightIdx === idx ? 'true' : undefined}
                      className="dsh-unscoped-item"
                      title={ws.path}
                      onPointerEnter={() => setHighlightIdx(idx)}
                      onClick={() => handleRealWorkspacePick(ws.id)}
                    >
                      <span className="dsh-unscoped-item-icon">
                        <FolderSvg />
                      </span>
                      <span className="dsh-unscoped-item-label">
                        <span className="dsh-unscoped-item-title">{ws.title}</span>
                        {ws.suffix !== undefined && (
                          <span className="dsh-unscoped-item-suffix">{ws.suffix}</span>
                        )}
                      </span>
                      {isSelected && (
                        <span className="dsh-unscoped-item-check">
                          <CheckSvg />
                        </span>
                      )}
                    </button>
                  )
                })
              )}
            </div>

            <div className="dsh-unscoped-footer">
              {useDirectoryFlowAvailable && <button
                type="button"
                role="menuitem"
                data-testid="dsh-unscoped-add-workspace"
                data-highlighted={
                  highlightIdx === filteredWorkspaces.length ? 'true' : undefined
                }
                className="dsh-unscoped-item"
                onPointerEnter={() => setHighlightIdx(filteredWorkspaces.length)}
                onClick={handleOpenAddWorkspace}
              >
                <span className="dsh-unscoped-item-icon">
                  <PlusSvg />
                </span>
                <span className="dsh-unscoped-item-label">
                  <span className="dsh-unscoped-item-title">{t('menu.addWorkspace')}</span>
                </span>
              </button>}

              <button
                type="button"
                role="menuitemradio"
                aria-checked={unscopedActive ? 'true' : 'false'}
                data-testid="dsh-unscoped-menu-item"
                data-highlighted={
                  highlightIdx === filteredWorkspaces.length + 1 ? 'true' : undefined
                }
                className="dsh-unscoped-item"
                onPointerEnter={() => setHighlightIdx(filteredWorkspaces.length + 1)}
                onClick={handleActivateUnscoped}
              >
                <span className="dsh-unscoped-item-icon">
                  <CrossSvg />
                </span>
                <span className="dsh-unscoped-item-label">
                  <span className="dsh-unscoped-item-title">{t('menu.dontUseWorkspace')}</span>
                </span>
                {unscopedActive && (
                  <span className="dsh-unscoped-item-check">
                    <CheckSvg />
                  </span>
                )}
              </button>
            </div>
      </UnscopedMenu>

      {useDirectoryFlowAvailable && renderFactorySlot('directory.browser', {
        open: addFlowOpen, busy: pickingFolder, onPicked, onCancel: () => setAddFlowOpen(false),
        onError: (msg: string) => { setAddFlowOpen(false); setFolderError(msg) },
      }, { fallback: null })}
      <UnscopedModal open={folderError !== null} title={t('folderError.title')} onClose={() => setFolderError(null)}>
        <p role="alert">{folderError}</p>
        <div className="dsh-unscoped-modal-footer">
          <UnscopedButton onClick={() => setFolderError(null)}>{t('common.cancel')}</UnscopedButton>
          <UnscopedButton variant="primary" onClick={() => { setFolderError(null); setAddFlowOpen(true) }}>{t('folderError.retry')}</UnscopedButton>
        </div>
      </UnscopedModal>
    </>
  )
}
