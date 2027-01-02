import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

async function dismissOpenDialogs(page) {
  for (let round = 0; round < 10; round++) {
    const dlg = page.locator('[role="dialog"]').first()
    if (!(await dlg.isVisible({ timeout: 600 }).catch(() => false))) break
    const closeBtn = dlg.locator('button[aria-label="关闭"], button[aria-label="Close"]').first()
    if (await closeBtn.isVisible().catch(() => false)) {
      await closeBtn.click()
    } else {
      const actionBtn = dlg.locator('button').last()
      if (await actionBtn.isVisible().catch(() => false)) {
        await actionBtn.click()
      } else {
        await page.keyboard.press('Escape')
      }
    }
    await page.waitForTimeout(350)
  }
}

async function runWithDialogsCleared(page, action) {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      return await action()
    } catch (err) {
      if (attempt < 3 && (await page.locator('[role="dialog"]').first().isVisible().catch(() => false))) {
        await dismissOpenDialogs(page)
        continue
      }
      throw err
    }
  }
}

async function saveScreenshot(page, name) {
  const shotDir = process.env.DSH_E2E_SCREENSHOT_DIR
  if (!shotDir) return
  fs.mkdirSync(shotDir, { recursive: true })
  await page.screenshot({ path: path.join(shotDir, name), fullPage: true })
}

async function setTheme(page, theme) {
  await page.evaluate((value) => {
    document.body.toggleAttribute('data-ds-dark-theme', value === 'dark')
    document.documentElement.style.colorScheme = value
  }, theme)
}

export default async function check({ page, context, baseUrl, dshHome }) {
  const pickerKind = await page.evaluate(() => window.__DSH_DIRECTORY_PICKER_BACKEND__?.kind)
  if (pickerKind !== 'browse' && context) {
    await context.addInitScript(() => {
      Object.defineProperty(window, '__DSH_DIRECTORY_PICKER_BACKEND__', {
        configurable: true,
        get: () => ({ kind: 'browse' }),
        set: () => {},
      })
    })
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.locator('#root').waitFor({ state: 'attached', timeout: 15_000 })
    await page.waitForTimeout(800)
  }
  // 1. Wait for Hero workspace chip (DSH auto-initializes Default workspace on first launch)
  const heroChip = page.locator('[data-conversation-content] button[aria-haspopup="menu"]').first()
  await heroChip.waitFor({ state: 'visible', timeout: 15_000 })

  // Wait until workspace snapshot settles and chip displays a concrete workspace title
  await page.waitForFunction(
    () => {
      const btn = document.querySelector('[data-conversation-content] button[aria-haspopup="menu"]')
      if (!btn) return false
      const text = btn.textContent?.trim() ?? ''
      return text.length > 0 && !/^(Choose workspace|选择工作区)$/i.test(text)
    },
    null,
    { timeout: 15_000 },
  )

  await dismissOpenDialogs(page)

  const initialChipText = (await heroChip.innerText()).trim()
  assert.ok(initialChipText.length > 0, 'Expected Hero workspace chip to show initial workspace')

  // Capture React 19's exact Text fiber DOM node before entering unscoped mode (Critical #2 regression check)
  await heroChip.evaluate((btn) => {
    const span = Array.from(btn.children).find(
      (el) => el.tagName === 'SPAN' && !el.id.endsWith('-mark'),
    )
    window.__dshOrigChipTextNode = span?.firstChild ?? null
  })

  // 2. Hover the Hero workspace chip -> Codex-style ⊗ detach button appears over leading folder icon
  // Regression check: moving directly onto ⊗ and resting stationary / micro-jittering must NOT flicker!
  await page.mouse.move(0, 0)
  await page.waitForTimeout(80)
  await page.evaluate(() => {
    window.__dshDetachPresenceTransitions = []
    const obs = new MutationObserver(() => {
      const present = !!document.querySelector('[data-testid="dsh-unscoped-chip-detach"]')
      const last = window.__dshDetachPresenceTransitions[window.__dshDetachPresenceTransitions.length - 1]
      if (!last || last.present !== present) {
        window.__dshDetachPresenceTransitions.push({ present })
      }
    })
    obs.observe(document.body, { childList: true, subtree: true })
    window.__dshDetachObs = obs
  })

  const folderBox = await heroChip.locator('svg').first().boundingBox()
  assert.ok(folderBox, 'Expected leading folder SVG in Hero workspace chip')
  const folderCx = folderBox.x + folderBox.width / 2
  const folderCy = folderBox.y + folderBox.height / 2

  await runWithDialogsCleared(page, () => page.mouse.move(folderCx, folderCy))
  const detachBtn = page.getByTestId('dsh-unscoped-chip-detach')
  await detachBtn.waitFor({ state: 'visible', timeout: 5_000 })

  // Rest completely stationary on ⊗ for 260ms, then micro-jitter 1px across ⊗
  await page.waitForTimeout(260)
  for (let step = 0; step < 4; step++) {
    await page.mouse.move(folderCx + (step % 2 === 0 ? 1 : -1), folderCy)
    await page.waitForTimeout(55)
  }
  const transitionsOnCross = await page.evaluate(() => {
    window.__dshDetachObs?.disconnect()
    return window.__dshDetachPresenceTransitions
  })
  assert.deepEqual(
    transitionsOnCross,
    [{ present: true }],
    `Expected detach button to stay steadily mounted on ⊗ without flickering, got ${JSON.stringify(transitionsOnCross)}`,
  )

  const tooltip = page.getByTestId('dsh-unscoped-chip-tooltip')
  await tooltip.waitFor({ state: 'visible', timeout: 5_000 })
  const tooltipText = (await tooltip.innerText()).trim()
  assert.match(tooltipText, /不使用工作区|Don't work in a workspace/)

  // Moving pointer outside the chip + detach button must cleanly dismiss ⊗
  await page.mouse.move(Math.max(2, folderBox.x - 36), folderCy)
  await detachBtn.waitFor({ state: 'hidden', timeout: 2_000 })
  await page.mouse.move(folderCx, folderCy)
  await detachBtn.waitFor({ state: 'visible', timeout: 2_000 })

  // 3. Click ⊗ -> enters unscoped draft mode WITHOUT opening dropdown, WITHOUT locking composer, and WITHOUT creating empty dirs on disk
  const carrierId = await page.locator('[data-conversation-session]').first().getAttribute('data-conversation-session')
  assert.ok(carrierId, 'Expected a workspace-backed Hero carrier')
  const carrierRow = page.locator(`[data-sidebar-list-area] [data-row-key="session:${carrierId}"]`)
  await carrierRow.waitFor({ state: 'visible', timeout: 5_000 })
  await detachBtn.click()
  await page.waitForFunction(
    () => {
      const btn = document.querySelector('[data-conversation-content] button[aria-haspopup="menu"]')
      return btn?.getAttribute('data-dsh-unscoped-active') === 'true'
    },
    null,
    { timeout: 5_000 },
  )
  assert.equal(await heroChip.getAttribute('aria-expanded'), 'false')
  assert.ok(await carrierRow.isHidden(), 'Unscoped draft must not appear under a workspace')
  const unscopedChipText = (await heroChip.getAttribute('aria-label')) ?? ''
  assert.match(unscopedChipText, /不使用工作区|No workspace/)
  const renderedPseudoLabel = await heroChip.evaluate((btn) => {
    const span = Array.from(btn.children).find(
      (el) => el.tagName === 'SPAN' && !el.id.endsWith('-mark'),
    )
    if (!span) return ''
    return window.getComputedStyle(span, '::after').content.replace(/^["']|["']$/g, '')
  })
  assert.match(renderedPseudoLabel, /不使用工作区|No workspace/)

  // Composer textbox must remain editable (not inert/disabled)
  const editor = page.locator('[data-conversation-region="composer"] [contenteditable="true"]').first()
  await editor.waitFor({ state: 'visible', timeout: 5_000 })
  assert.notEqual(await editor.getAttribute('contenteditable'), 'false')

  // Zero directories created on disk before first prompt!
  const unscopedRoot = path.join(dshHome, 'unscoped-sessions')
  const preSendDirs = fs.existsSync(unscopedRoot) ? fs.readdirSync(unscopedRoot) : []
  assert.deepEqual(preSendDirs, [], 'Must not create unscoped-sessions directories during draft')

  // 4. Open dropdown menu -> check workspace list, Add workspace, and selected "Don't work in a workspace"
  await heroChip.click()
  const menu = page.getByTestId('dsh-unscoped-menu')
  await menu.waitFor({ state: 'visible', timeout: 5_000 })
  const unscopedMenuItem = page.getByTestId('dsh-unscoped-menu-item')
  await unscopedMenuItem.waitFor({ state: 'visible', timeout: 5_000 })
  assert.equal(await unscopedMenuItem.getAttribute('aria-checked'), 'true')

  // Check both light and dark themes render cleanly with non-transparent surface and zero horizontal overflow
  for (const theme of ['light', 'dark']) {
    await setTheme(page, theme)
    const metrics = await menu.evaluate((el) => {
      const style = window.getComputedStyle(el)
      const rect = el.getBoundingClientRect()
      return {
        bg: style.backgroundColor,
        color: style.color,
        rightOverflow: rect.right > window.innerWidth + 1,
      }
    })
    assert.notEqual(metrics.bg, 'rgba(0, 0, 0, 0)', `Menu background must be opaque in ${theme} theme`)
    assert.equal(metrics.rightOverflow, false, `Menu must not overflow viewport in ${theme} theme`)
    const [menuBox, chipBox] = await Promise.all([menu.boundingBox(), heroChip.boundingBox()])
    assert.ok(menuBox && chipBox && Math.abs(menuBox.x - chipBox.x) < 80, `Menu must align with the chip in ${theme} theme`)
    await saveScreenshot(page, `hero-menu-${theme}.png`)
  }
  await setTheme(page, 'light')

  // The add-workspace action must open directory.browser directly in one click.
  const addWorkspace = page.getByTestId('dsh-unscoped-add-workspace')
  await addWorkspace.click()
  assert.equal(await page.getByTestId('dsh-unscoped-menu').count(), 0, 'menu must close after add-workspace')
  await page.getByRole('dialog').waitFor({ state: 'visible', timeout: 5_000 })
  await page.keyboard.press('Escape')
  await heroChip.click()

  // 5. Switch back to real workspace from dropdown, then back to unscoped via dropdown item
  const firstWorkspaceRow = menu.locator('[data-testid="dsh-unscoped-workspace-item"]').first()
  await firstWorkspaceRow.click()
  await page.waitForFunction(
    () => {
      const btn = document.querySelector('[data-conversation-content] button[aria-haspopup="menu"]')
      return btn?.getAttribute('data-dsh-unscoped-active') !== 'true'
    },
    null,
    { timeout: 5_000 },
  )
  assert.equal((await heroChip.innerText()).trim(), initialChipText)
  await carrierRow.waitFor({ state: 'visible', timeout: 5_000 })
  const waitForComposerFocus = () => page.waitForFunction(
    () => document.activeElement?.matches('[data-conversation-region="composer"] [contenteditable="true"]'),
    null, { timeout: 5_000 },
  )
  await waitForComposerFocus()
  const chipTextNodePreserved = await heroChip.evaluate((btn) => {
    const span = Array.from(btn.children).find(
      (el) => el.tagName === 'SPAN' && !el.id.endsWith('-mark'),
    )
    return Boolean(window.__dshOrigChipTextNode && span?.firstChild === window.__dshOrigChipTextNode)
  })
  assert.equal(chipTextNodePreserved, true, 'React Text node on WorkspaceChip must remain attached')

  await heroChip.click()
  await unscopedMenuItem.waitFor({ state: 'visible', timeout: 5_000 })
  await unscopedMenuItem.click()
  await page.waitForFunction(
    () => {
      const btn = document.querySelector('[data-conversation-content] button[aria-haspopup="menu"]')
      return btn?.getAttribute('data-dsh-unscoped-active') === 'true'
    },
    null,
    { timeout: 5_000 },
  )

  await waitForComposerFocus()

  // 6. Every lifecycle route rejects unauthenticated requests.
  const unauthStatuses = {}
  for (const [name, init] of Object.entries({
    materialize: { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' },
    status: { method: 'GET' },
    deleteSession: { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' },
    cleanup: { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' },
  })) {
    const response = await fetch(`${baseUrl}/dsh-unscoped/api/${name === 'deleteSession' ? 'delete-session' : name}`, init)
    unauthStatuses[name] = response.status
    assert.ok(response.status === 401 || response.status === 403, `Expected 401/403 for ${name}, got ${response.status}`)
  }
  const unauthStatus = unauthStatuses.materialize

  // 7. Test live file upload + receipt restaging on /dsh-unscoped/api/materialize (#7)
  const carrierForUpload = await page
    .locator('[data-conversation-session]')
    .first()
    .getAttribute('data-conversation-session')
  assert.ok(carrierForUpload, 'Expected active carrier sessionId for upload restage check')
  const uploadAndRestage = await page.evaluate(async (sourceSessionId) => {
    const uploadResp = await fetch(
      `/api/session/uploadFileBinary?sessionId=${encodeURIComponent(sourceSessionId)}&name=probe.txt`,
      {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/octet-stream' },
        body: new TextEncoder().encode('unscoped attachment probe'),
      },
    )
    const uploaded = await uploadResp.json()
    if (!uploaded?.ok) return { step: 'upload', uploaded }
    const oldReceiptId = uploaded.value.receiptId
    const matResp = await fetch('/dsh-unscoped/api/materialize', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        mode: 'materialize',
        sourceSessionId,
        receiptIds: [oldReceiptId],
      }),
    })
    return {
      step: 'materialize',
      status: matResp.status,
      oldReceiptId,
      mat: await matResp.json(),
    }
  }, carrierForUpload)
  assert.equal(uploadAndRestage.status, 200, JSON.stringify(uploadAndRestage))
  assert.ok(
    typeof uploadAndRestage.mat.receiptMap?.[uploadAndRestage.oldReceiptId] === 'string',
    'Expected restaged receiptId in receiptMap',
  )
  // Remove the synthetic blank session and its directory before testing Enter below.
  const delSynthetic = await page.evaluate(async (sessionId) => {
    const resp = await fetch('/dsh-unscoped/api/delete-session', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId, onlyIfBlank: true }),
    })
    return { status: resp.status, body: await resp.json() }
  }, uploadAndRestage.mat.sessionId)
  assert.equal(delSynthetic.status, 200, JSON.stringify(delSynthetic))
  assert.equal(fs.existsSync(uploadAndRestage.mat.cwd), false)

  // 8. Real end-to-end user flow: type a prompt in Hero composer while in "不使用工作区" and press Enter!
  const carrierIdBeforeSend = await page
    .locator('[data-conversation-session]')
    .first()
    .getAttribute('data-conversation-session')
  assert.ok(carrierIdBeforeSend, 'Expected active carrier sessionId before send')

  await editor.click()
  await page.keyboard.type('hello unscoped e2e')
  await page.keyboard.press('Enter')

  // Wait for UnscopedDraftController to materialize the 0700 dir and switch main view to the new Ungrouped session
  await page.waitForFunction(
    (prevId) => {
      const current = document
        .querySelector('[data-conversation-session]')
        ?.getAttribute('data-conversation-session')
      return Boolean(current && current !== prevId)
    },
    carrierIdBeforeSend,
    { timeout: 10_000 },
  )

  const newUnscopedSessionId = await page
    .locator('[data-conversation-session]')
    .first()
    .getAttribute('data-conversation-session')
  assert.notEqual(newUnscopedSessionId, carrierIdBeforeSend)

  // Verify isolated 0700 directory was created on disk under $DSH_HOME/unscoped-sessions
  const postSendDirs = fs.readdirSync(unscopedRoot)
  assert.equal(postSendDirs.length, 1)
  assert.match(postSendDirs[0], /^\d{8}-\d{6}-[0-9a-f]{6}$/)
  const createdCwd = path.join(unscopedRoot, postSendDirs[0])
  const dirStat = fs.statSync(createdCwd)
  assert.ok(dirStat.isDirectory())
  assert.equal(dirStat.mode & 0o777, 0o700)

  // Verify native "未分组" / "Ungrouped" section appears in the left sidebar!
  const ungroupedRow = page.getByText(/^(未分组|Ungrouped)$/).first()
  await ungroupedRow.waitFor({ state: 'visible', timeout: 8_000 })
  await dismissOpenDialogs(page)

  // 9. Delete the active unscoped session (native DSH delete on 0.4.1+ or plugin delete on 0.4.0-rc).
  const session1Row = page.locator(`[data-row-key="session:${newUnscopedSessionId}"]`).first()
  await session1Row.waitFor({ state: 'visible', timeout: 8_000 })
  await session1Row.hover()
  await session1Row.click({ button: 'right' })
  const sessionMenu = page.getByRole('menu').last()
  await sessionMenu.waitFor({ state: 'visible', timeout: 5_000 })
  await sessionMenu.getByText(/归档会话|Archive session/).waitFor({ state: 'visible', timeout: 5_000 })
  const pluginDeleteMenuItem = sessionMenu.getByText(/删除会话|Delete session/)
  const nativeDeleteMenuItem = sessionMenu.getByText(/^(删除|Delete)$/)
  const usesNativeDelete = (await nativeDeleteMenuItem.count()) > 0
  if (usesNativeDelete) {
    // On DSH 0.4.1+: no duplicate plugin delete menu item and no hover trash button.
    assert.equal(await pluginDeleteMenuItem.count(), 0, 'Must not show duplicate plugin delete menu item on DSH 0.4.1+')
    assert.equal(await session1Row.getByTestId('dsh-unscoped-row-delete').count(), 0, 'Must hide plugin hover delete button on DSH 0.4.1+')
    await nativeDeleteMenuItem.click()
    const nativeConfirmDialog = page.getByRole('dialog').last()
    await nativeConfirmDialog.waitFor({ state: 'visible', timeout: 5_000 })
    await nativeConfirmDialog.getByRole('button', { name: /^(删除|Delete)$/ }).click()
    await nativeConfirmDialog.waitFor({ state: 'detached', timeout: 10_000 })
  } else {
    await session1Row.getByTestId('dsh-unscoped-row-delete').waitFor({ state: 'visible', timeout: 5_000 })
    await pluginDeleteMenuItem.waitFor({ state: 'visible', timeout: 5_000 })
    await pluginDeleteMenuItem.click()
    const deleteDialog = page.getByTestId('dsh-unscoped-delete-modal')
    await deleteDialog.waitFor({ state: 'visible', timeout: 5_000 })
    await page.waitForFunction(() => document.querySelectorAll('[data-context-menu]').length === 0, null, { timeout: 3_000 })
    for (const theme of ['light', 'dark']) {
      await setTheme(page, theme)
      await saveScreenshot(page, `delete-modal-${theme}.png`)
    }
    await setTheme(page, 'light')
    await deleteDialog.locator('[data-modal-autofocus]').click()
    await deleteDialog.waitFor({ state: 'detached', timeout: 10_000 })
  }
  await session1Row.waitFor({ state: 'detached', timeout: 10_000 })
  // Poll briefly for async Host workspace/session-deleted directory cleanup to finish.
  const deleteDeadline = Date.now() + 8_000
  while (fs.existsSync(createdCwd) && Date.now() < deleteDeadline) {
    await page.waitForTimeout(100)
  }
  assert.equal(fs.existsSync(createdCwd), false, 'Managed temporary directory must be removed after session deletion')
  await heroChip.waitFor({ state: 'visible', timeout: 8_000 })
  if (usesNativeDelete) {
    // Deleting the active ungrouped session must recover an editable unscoped draft automatically.
    await page.locator('[data-conversation-content] [data-dsh-unscoped-active="true"]').waitFor({ state: 'visible', timeout: 8_000 })
  }
  await dismissOpenDialogs(page)

  // 10. Materialize a second session, expose cleanup from Ungrouped, and open Settings.
  const editorAfterDelete = page.locator('[data-conversation-region="composer"] [contenteditable="true"]').first()
  if ((await heroChip.getAttribute('data-dsh-unscoped-active')) !== 'true') {
    await runWithDialogsCleared(page, () => heroChip.click())
    await page.getByTestId('dsh-unscoped-menu-item').click()
  }
  await editorAfterDelete.click()
  const carrier2BeforeSend = await page.locator('[data-conversation-session]').first().getAttribute('data-conversation-session')
  assert.ok(carrier2BeforeSend, 'Expected active carrier sessionId before second send')
  const dirsBeforeSecond = new Set(fs.existsSync(unscopedRoot) ? fs.readdirSync(unscopedRoot) : [])
  await page.keyboard.type('hello unscoped archive')
  await page.keyboard.press('Enter')
  await page.waitForFunction((previousId) => {
    const current = document.querySelector('[data-conversation-session]')?.getAttribute('data-conversation-session')
    return Boolean(current && current !== previousId)
  }, carrier2BeforeSend, { timeout: 10_000 })
  const session2Id = await page.locator('[data-conversation-session]').first().getAttribute('data-conversation-session')
  const dir2Name = (fs.readdirSync(unscopedRoot).find((name) => !dirsBeforeSecond.has(name)))
  assert.ok(dir2Name)
  const dir2Path = path.join(unscopedRoot, dir2Name)

  // Verify New Session inheritance while session #2 is still the active Ungrouped main view.
  const newSessionBtn = page.locator('button').filter({ hasText: /^(新会话|New session)$/i }).first()
  if (await newSessionBtn.isVisible().catch(() => false)) {
    await newSessionBtn.click()
    await page.waitForFunction(() => {
      const btn = document.querySelector('[data-conversation-content] button[aria-haspopup="menu"]')
      return btn?.getAttribute('data-dsh-unscoped-active') === 'true'
    }, null, { timeout: 6_000 })
  }

  const ungroupedHeaderRow = page.locator('[data-sidebar-list-area] [data-row-key="workspace:"]').first()
  await ungroupedHeaderRow.waitFor({ state: 'visible', timeout: 8_000 })
  await ungroupedHeaderRow.hover()
  await ungroupedHeaderRow.locator('button[data-context-menu-trigger]').waitFor({ state: 'visible', timeout: 5_000 })
  await ungroupedHeaderRow.click({ button: 'right' })
  await page.getByRole('menu').last().getByText(/管理临时目录与清理|Manage temporary folders & cleanup/).click()
  const settingsPanel = page.getByTestId('dsh-unscoped-settings-panel')
  await settingsPanel.waitFor({ state: 'visible', timeout: 8_000 })

  // 11. Archive the second session, create an orphan, then clean both residuals.
  const orphanDir = path.join(unscopedRoot, '20261229-000000-deadbe')
  fs.mkdirSync(orphanDir, { recursive: true, mode: 0o700 })
  fs.writeFileSync(path.join(orphanDir, 'note.txt'), 'orphan payload')
  const session2Row = page.locator(`[data-row-key="session:${session2Id}"]`).first()
  // Return from Settings and make session 2 the main view so archive triggers clearMain().
  await session2Row.click()
  await page.locator(`[data-conversation-session="${session2Id}"]`).waitFor({ state: 'visible', timeout: 8_000 })
  await session2Row.click({ button: 'right' })
  const archiveMenu = page.getByRole('menu').last()
  await archiveMenu.getByText(/归档会话|Archive session/).click()
  const residualToast = page.getByText(/临时目录仍保留在磁盘|temporary folder remains on disk/).first()
  const stopArchiveBtn = page.getByRole('dialog').getByRole('button', { name: /停止并归档|Stop and archive/ }).first()
  const outcome = await Promise.race([
    residualToast.waitFor({ state: 'visible', timeout: 8_000 }).then(() => 'toasted'),
    stopArchiveBtn.waitFor({ state: 'visible', timeout: 8_000 }).then(() => 'confirm'),
  ])
  if (outcome === 'confirm') {
    await stopArchiveBtn.click()
    await residualToast.waitFor({ state: 'visible', timeout: 8_000 })
  }
  assert.equal(fs.existsSync(dir2Path), true)
  await dismissOpenDialogs(page)
  await page.locator('[data-conversation-content] [data-dsh-unscoped-active="true"]').waitFor({ state: 'visible', timeout: 8_000 })
  await editor.click({ timeout: 5_000 })
  assert.ok(await menu.isHidden(), 'Clicking the recovered composer must not open the workspace picker')
  await page.keyboard.type('after archive')
  assert.match(await editor.innerText(), /after archive/)
  assert.ok(await menu.isHidden())
  if (!(await settingsPanel.isVisible().catch(() => false))) {
    await runWithDialogsCleared(page, () => page.getByRole('button', { name: /^(插件|Plugins)$/ }).first().click())
    if (!(await settingsPanel.isVisible({ timeout: 2_000 }).catch(() => false))) {
      await page.getByText(/^(无工作区会话|Unscoped sessions)$/).first().click()
    }
    await settingsPanel.waitFor({ state: 'visible', timeout: 8_000 })
  }
  const residualRows = page.getByTestId('dsh-unscoped-residual-row')
  try {
    await residualRows.nth(1).waitFor({ state: 'visible', timeout: 2_000 })
  } catch {
    if (await residualRows.count() < 2) {
      const refreshButton = settingsPanel.getByRole('button', { name: /刷新|Refresh/ })
      await refreshButton.waitFor({ state: 'visible', timeout: 8_000 })
      if (await residualRows.count() < 2) await refreshButton.click()
    }
  }
  await residualRows.nth(1).waitFor({ state: 'visible', timeout: 8_000 })
  assert.equal(await page.getByTestId('dsh-unscoped-residual-row').count(), 2)
  await page.locator('[data-testid="dsh-unscoped-cleanup-all"]:not([disabled])').waitFor({ state: 'visible', timeout: 8_000 })
  for (const theme of ['light', 'dark']) {
    await setTheme(page, theme)
    assert.equal(await settingsPanel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true)
    await saveScreenshot(page, `settings-cleanup-${theme}.png`)
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-testid="dsh-unscoped-settings-panel"]')
    return Boolean(el && el.clientWidth >= 180 && el.clientWidth <= window.innerWidth && el.scrollWidth <= el.clientWidth + 1)
  }, null, { timeout: 5_000 })
  const drawerToggle = page.locator('[role="dialog"] [data-sidebar-toggle]')
  if (await drawerToggle.isVisible()) await page.keyboard.press('Escape')
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-testid="dsh-unscoped-settings-panel"]')
    const toggle = document.querySelector('[data-sidebar-toggle]')
    if (!el || (toggle && toggle.getBoundingClientRect().right > 0)) return false
    const rect = el.getBoundingClientRect()
    return el.contains(document.elementFromPoint(rect.left + 12, rect.top + 12))
  }, null, { timeout: 5_000 })
  await saveScreenshot(page, 'settings-cleanup-mobile-390.png')
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-testid="dsh-unscoped-settings-panel"]')
    return Boolean(el && el.clientWidth >= 400 && el.scrollWidth <= el.clientWidth + 1)
  }, null, { timeout: 5_000 })
  await setTheme(page, 'light')
  await page.getByTestId('dsh-unscoped-cleanup-all').click()
  await page.getByTestId('dsh-unscoped-cleanup-confirm').waitFor({ state: 'visible', timeout: 5_000 })
  await page.getByTestId('dsh-unscoped-cleanup-confirm-btn').click()
  await page.getByTestId('dsh-unscoped-cleanup-confirm').waitFor({ state: 'detached', timeout: 10_000 })
  await page.getByTestId('dsh-unscoped-residual-row').first().waitFor({ state: 'detached', timeout: 10_000 })
  assert.equal(await page.getByTestId('dsh-unscoped-residual-row').count(), 0)
  assert.match(await settingsPanel.innerText(), /没有可清理的残留目录|no residual directories/i)
  assert.equal(fs.existsSync(dir2Path), false)
  assert.equal(fs.existsSync(orphanDir), false)
  const finalStatus = await page.evaluate(async () => (await fetch('/dsh-unscoped/api/status')).json())
  assert.equal(finalStatus.items.length, 0)
  assert.equal(finalStatus.summary.archivedDirCount, 0)

  // 12. Verify Plugins panel shows "无工作区会话" / "Unscoped sessions" with a decoded SVG icon
  const expand = page.locator('[data-sidebar-toggle][aria-label="打开侧边栏"], [data-sidebar-toggle][aria-label="Open sidebar"]')
  if (await expand.isVisible()) await expand.click()
  const pluginsNav = page.getByRole('button', { name: /^(插件|Plugins)$/ }).first()
  await pluginsNav.waitFor({ state: 'visible', timeout: 8_000 })
  await runWithDialogsCleared(page, () => pluginsNav.click())
  const pluginTitle = page.getByText(/^(无工作区会话|Unscoped sessions)$/).first()
  await pluginTitle.waitFor({ state: 'visible', timeout: 8_000 })
  const iconDecoded = await page.evaluate(() => {
    const imgs = Array.from(document.querySelectorAll('img'))
    return imgs.some((img) => img.complete && img.naturalWidth > 0)
  })
  assert.equal(iconDecoded, true, 'Expected plugin icon.svg to decode with naturalWidth > 0')

  return {
    initialChipText,
    unscopedChipText,
    unauthStatus,
    restagedAttachmentVerified: true,
    carrierIdBeforeSend,
    materializedSessionId: newUnscopedSessionId,
    materializedDirName: postSendDirs[0],
    materializedDirMode: (dirStat.mode & 0o777).toString(8),
    ungroupedSidebarVisible: true,
    iconDecoded,
  }
}
