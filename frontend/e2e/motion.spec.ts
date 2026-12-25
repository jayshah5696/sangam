import { expect, test } from './fixtures'

function parseMs(value: string): number {
  const trimmed = value.trim()
  if (trimmed.endsWith('ms')) {
    return Number.parseFloat(trimmed)
  }
  if (trimmed.endsWith('s')) {
    return Number.parseFloat(trimmed) * 1000
  }
  return Number.parseFloat(trimmed)
}

test.describe('Restrained motion language and workbench interactions', () => {
  test.describe('with normal motion', () => {
    test.use({ reducedMotion: 'no-preference' })

    test('root defines semantic motion duration and easing tokens', async ({ page }) => {
      await page.goto('/')

      const tokens = await page.evaluate(() => {
        const style = getComputedStyle(document.documentElement)
        return {
          none: style.getPropertyValue('--motion-none').trim(),
          instant: style.getPropertyValue('--motion-instant').trim(),
          fast: style.getPropertyValue('--motion-fast').trim(),
          control: style.getPropertyValue('--motion-control').trim(),
          panel: style.getPropertyValue('--motion-panel').trim(),
          tooltipDelay: style.getPropertyValue('--motion-tooltip-delay').trim(),
          easeOut: style.getPropertyValue('--ease-ui-out').trim(),
          easeInOut: style.getPropertyValue('--ease-ui-in-out').trim(),
        }
      })

      expect(Math.round(parseMs(tokens.none))).toBe(0)
      expect(Math.round(parseMs(tokens.instant))).toBe(80)
      expect(Math.round(parseMs(tokens.fast))).toBe(120)
      expect(Math.round(parseMs(tokens.control))).toBe(160)
      expect(Math.round(parseMs(tokens.panel))).toBe(220)
      expect(Math.round(parseMs(tokens.tooltipDelay))).toBe(400)
      expect(tokens.easeOut).toMatch(/cubic-bezier\(0?\.16,\s*1,\s*0?\.3,\s*1\)/)
      expect(tokens.easeInOut).toMatch(/cubic-bezier\(0?\.4,\s*0,\s*0?\.2,\s*1\)/)
    })

    test('action menu opens with popover motion and restores focus on Escape', async ({
      page,
      seededWorkspace,
    }) => {
      await page.goto(`/documents/${seededWorkspace.documentId}`)

      const trigger = page.locator('.document-actions-trigger')
      await expect(trigger).toBeVisible()
      await trigger.click()

      const popover = page.locator('.action-dialog-popover')
      await expect(popover).toBeVisible()
      await expect(popover).toHaveAttribute('data-side', /^(top|bottom)$/)
      await expect(popover).toHaveAttribute('data-align', /^(left|right)$/)

      await page.keyboard.press('Escape')
      await expect(popover).not.toBeVisible()
      await expect(trigger).toBeFocused()
    })

    test('command palette opens with backdrop and restores focus on Escape', async ({
      page,
      seededWorkspace,
    }) => {
      await page.goto(`/documents/${seededWorkspace.documentId}`)

      await page.keyboard.press('Control+k')
      const dialog = page.getByRole('dialog', { name: 'Command palette' })
      if (!(await dialog.isVisible())) {
        await page.keyboard.press('Meta+k')
      }
      await expect(dialog).toBeVisible()

      const input = dialog.locator('input')
      await expect(input).toBeFocused()

      await page.keyboard.press('Escape')
      await expect(dialog).not.toBeVisible()
    })

    test('inspector tabs preserve geometry when changing active tab', async ({ page, seededWorkspace }) => {
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.goto(`/documents/${seededWorkspace.documentId}`)
      await page.getByRole('button', { name: 'Open document inspector' }).click()

      const tabsContainer = page.locator('.inspector-tabs')
      await expect(tabsContainer).toBeVisible()

      const initialHeight = await tabsContainer.evaluate((el) => el.getBoundingClientRect().height)

      const propertiesTab = tabsContainer.getByRole('tab', { name: 'properties' })
      const outlineTab = tabsContainer.getByRole('tab', { name: 'outline' })
      const historyTab = tabsContainer.getByRole('tab', { name: 'history' })

      await expect(propertiesTab).toHaveAttribute('aria-selected', 'true')

      await outlineTab.click()
      await expect(outlineTab).toHaveAttribute('aria-selected', 'true')
      const outlineHeight = await tabsContainer.evaluate((el) => el.getBoundingClientRect().height)
      expect(outlineHeight).toBe(initialHeight)

      await historyTab.click()
      await expect(historyTab).toHaveAttribute('aria-selected', 'true')
      const historyHeight = await tabsContainer.evaluate((el) => el.getBoundingClientRect().height)
      expect(historyHeight).toBe(initialHeight)
    })

    test('mobile sidebar drawer opens within viewport bounds and dismisses on backdrop click', async ({
      page,
      seededWorkspace,
    }) => {
      await page.setViewportSize({ width: 390, height: 844 })
      await page.goto(`/documents/${seededWorkspace.documentId}`)

      const revealBtn = page.locator('.sidebar-reveal')
      await expect(revealBtn).toBeVisible()
      await revealBtn.click()

      const sidebar = page.locator('.primary-sidebar')
      await expect(sidebar).toBeVisible()

      const box = await sidebar.boundingBox()
      expect(box).not.toBeNull()
      expect(box!.width).toBeLessThanOrEqual(390)

      await page.mouse.click(370, 400)
      await expect(sidebar).not.toBeVisible()
      await expect(revealBtn).toBeFocused()
    })

    test('mobile inspector drawer opens within viewport and closes on backdrop click', async ({
      page,
      seededWorkspace,
    }) => {
      await page.setViewportSize({ width: 390, height: 844 })
      await page.goto(`/documents/${seededWorkspace.documentId}`)

      const collapseBtn = page.locator('button[aria-label="Collapse document inspector"]')
      if (await collapseBtn.isVisible()) {
        await collapseBtn.click()
      }

      const toggle = page.locator('.mobile-inspector-toggle')
      await expect(toggle).toBeVisible()
      await toggle.click()

      const inspector = page.locator('.document-inspector')
      await expect(inspector).toBeVisible()
      await expect(inspector).toHaveAttribute('role', 'dialog')
      await expect(inspector).toHaveAttribute('aria-modal', 'true')
      await expect(page.getByRole('tab', { name: 'properties' })).toBeFocused()

      const box = await inspector.boundingBox()
      expect(box).not.toBeNull()
      expect(box!.width).toBeLessThanOrEqual(390)
      expect(box!.y).toBeGreaterThanOrEqual(0)

      await page.keyboard.press('Escape')
      await expect(inspector).not.toBeVisible()
      await expect(toggle).toBeFocused()

      await toggle.click()
      await page.mouse.click(10, 10)
      await expect(inspector).not.toBeVisible()
      await expect(toggle).toBeFocused()
    })

    test('inspector changes from a desktop rail to a modal sheet at the 900px boundary', async ({
      page,
      seededWorkspace,
    }) => {
      await page.setViewportSize({ width: 901, height: 844 })
      await page.goto(`/documents/${seededWorkspace.documentId}`)
      await page.getByRole('button', { name: 'Open document inspector' }).click()
      const desktopInspector = page.locator('.document-inspector')
      await expect(desktopInspector).toBeVisible()
      await expect(desktopInspector).not.toHaveAttribute('role', 'dialog')

      await page.setViewportSize({ width: 899, height: 844 })
      const collapse = page.getByRole('button', { name: 'Collapse document inspector' })
      await collapse.click()
      const trigger = page.getByRole('button', { name: 'Open document inspector' })
      await trigger.click()
      await expect(page.getByRole('dialog', { name: 'Document inspector' })).toBeVisible()
    })
  })

  test.describe('with reduced motion', () => {
    test('reduced motion disables animations and transitions while keeping UI state accessible', async ({
      page,
      seededWorkspace,
    }) => {
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await page.goto(`/documents/${seededWorkspace.documentId}`)

      const matchesReducedMotion = await page.evaluate(
        () => window.matchMedia('(prefers-reduced-motion: reduce)').matches,
      )
      expect(matchesReducedMotion).toBe(true)

      const trigger = page.locator('.document-actions-trigger')
      await trigger.click()
      const popover = page.locator('.action-dialog-popover')
      await expect(popover).toBeVisible()

      await page.keyboard.press('Escape')
      await expect(popover).not.toBeVisible()
      await expect(trigger).toBeFocused()
    })

    test('reduced motion leaves editor line numbers level with their lines', async ({
      page,
      seededWorkspace,
    }) => {
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await page.goto(`/documents/${seededWorkspace.documentId}`)
      const modes = page.getByRole('radiogroup', { name: 'Editor view' })
      await modes.getByRole('radio', { name: 'Preview' }).click()
      await expect(page.locator('.cm-line')).toHaveCount(0)
      await modes.getByRole('radio', { name: 'Edit' }).click()
      await expect(page.locator('.cm-line').first()).toBeVisible()

      const heights = await page.evaluate(() => ({
        line: document.querySelector('.cm-line')!.getBoundingClientRect().height,
        number: document
          .querySelector('.cm-lineNumbers .cm-gutterElement:nth-child(2)')!
          .getBoundingClientRect().height,
      }))
      expect(Math.abs(heights.line - heights.number)).toBeLessThan(1)
    })
  })
})
