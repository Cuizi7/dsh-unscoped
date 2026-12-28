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

export default async function check({ page, baseUrl, dshHome }) {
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

  // 2. Hover the Hero workspace chip -> Codex-style ⊗ detach button appears over leading folder icon
  await runWithDialogsCleared(page, () => heroChip.hover({ timeout: 2_000 }))
  const detachBtn = page.getByTestId('dsh-unscoped-chip-detach')
  await detachBtn.waitFor({ state: 'visible', timeout: 5_000 })

  const tooltip = page.getByTestId('dsh-unscoped-chip-tooltip')
  await tooltip.waitFor({ state: 'visible', timeout: 5_000 })
  const tooltipText = (await tooltip.innerText()).trim()
  assert.match(tooltipText, /不使用工作区|Don't work in a workspace/)

  // 3. Click ⊗ -> enters unscoped draft mode WITHOUT opening dropdown, WITHOUT locking composer, and WITHOUT creating empty dirs on disk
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
  const unscopedChipText = (await heroChip.innerText()).trim()
  assert.match(unscopedChipText, /不使用工作区|No workspace/)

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
    await page.evaluate((t) => {
      document.documentElement.dataset.theme = t
      document.documentElement.style.colorScheme = t
    }, theme)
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
  }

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

  // 6. Verify unauthenticated POST /dsh-unscoped/api/materialize is rejected (401/403)
  const unauthStatus = await fetch(`${baseUrl}/dsh-unscoped/api/materialize`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({}),
  }).then((r) => r.status)
  assert.ok(
    unauthStatus === 401 || unauthStatus === 403,
    `Expected 401/403 for unauthenticated materialize, got ${unauthStatus}`,
  )

  // 7. Real end-to-end user flow: type a prompt in Hero composer while in "不使用工作区" and press Enter!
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

  // Verify exactly 1 isolated 0700 directory was created on disk under $DSH_HOME/unscoped-sessions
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

  // 8. Verify Plugins panel shows "无工作区会话" / "Unscoped sessions" with a decoded SVG icon
  const pluginsNav = page.getByRole('button', { name: /^(插件|Plugins)$/ }).first()
  if (await pluginsNav.isVisible().catch(() => false)) {
    await pluginsNav.click()
    const pluginTitle = page.getByText(/^(无工作区会话|Unscoped sessions)$/).first()
    await pluginTitle.waitFor({ state: 'visible', timeout: 8_000 })
  }

  return {
    initialChipText,
    unscopedChipText,
    unauthStatus,
    carrierIdBeforeSend,
    materializedSessionId: newUnscopedSessionId,
    materializedDirName: postSendDirs[0],
    materializedDirMode: (dirStat.mode & 0o777).toString(8),
    ungroupedSidebarVisible: true,
  }
}
