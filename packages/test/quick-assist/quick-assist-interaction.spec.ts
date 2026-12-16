import { expect, test, type Page } from '@playwright/test'
import type { QuickAssistContext, QuickAssistPlacement, Suggestion } from '../../components/src/vanilla'
import { dragSelectText, open, pauseClock, popover, select, setupQuickAssist, trigger } from './helpers'

setupQuickAssist()

test('manual submission closes before adapter and opens the host chat with context', async ({ page }) => {
  await open(page)
  const input = page.locator(`${popover} textarea`)
  await expect(input).toHaveValue('竞价计费')
  await input.fill('与按需计费有什么区别？')
  await input.press('Enter')
  await expect(page.locator(popover)).toHaveCount(0)
  await expect(page.locator('#chat')).toBeVisible()
  const requests = await page.evaluate(() => window.qaRequests)
  expect(requests).toHaveLength(1)
  expect(requests[0].prompt).toBe('与按需计费有什么区别？')
  expect(requests[0].context.selection?.text).toBe('竞价计费')
  expect(requests[0]).not.toHaveProperty('selection.range')
})

test('suggestion label is distinct from prompt and single click submits', async ({ page }) => {
  await page.evaluate(() =>
    window.resetQuickAssist({
      suggestions: [{ id: 'explain', label: '解释术语', prompt: '请结合上下文解释计费方式' }],
    }),
  )
  await open(page)
  await page.getByRole('button', { name: '解释术语', exact: true }).click()
  expect(await page.evaluate(() => window.qaRequests[0].prompt)).toBe('请结合上下文解释计费方式')
  await expect(page.locator(popover)).toHaveCount(0)
})

for (const reason of ['escape', 'manual', 'outside'] as const) {
  test(`${reason} dismissal stays closed for the same selection and allows a new selection`, async ({ page }) => {
    await dragSelectText(page, '#term')
    await expect(page.locator(trigger)).toBeVisible()
    if (reason === 'escape') await page.keyboard.press('Escape')
    else if (reason === 'manual') await page.evaluate(() => window.qa.close())
    else {
      // Keep the page selection intact, as a non-selectable host control can.
      await page.locator('#outside-button').evaluate((element) => {
        element.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
      })
    }
    await page.evaluate(() => {
      document.dispatchEvent(new KeyboardEvent('keyup', { key: 'Control' }))
      document.dispatchEvent(new PointerEvent('pointerup', { pointerType: 'mouse' }))
    })
    await expect(page.locator(trigger)).toHaveCount(0)
    expect(await page.evaluate(() => window.qaEvents.filter((event) => event.type === 'trigger_show').length)).toBe(1)
    await select(page, '#other-term')
    await expect(page.locator(trigger)).toBeVisible()
  })
}

for (const method of ['right-click', 'contextmenu'] as const) {
  test(`${method} hides the trigger without clearing or reactivating the selection`, async ({ page }) => {
    await select(page)
    await expect(page.locator(trigger)).toBeVisible()
    if (method === 'right-click') {
      await page.locator('#term').click({ button: 'right', position: { x: 10, y: 10 } })
    } else {
      const allowed = await page
        .locator('#term')
        .evaluate((element) =>
          element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })),
        )
      expect(allowed).toBe(true)
    }
    await expect(page.locator(trigger)).toHaveCount(0)
    expect(await page.evaluate(() => window.getSelection()?.toString())).toBe('竞价计费')
    await page.evaluate(() => {
      document.dispatchEvent(new Event('selectionchange'))
      document.dispatchEvent(new PointerEvent('pointerup', { pointerType: 'mouse' }))
      document.dispatchEvent(new KeyboardEvent('keyup', { key: 'ContextMenu' }))
    })
    await expect(page.locator(trigger)).toHaveCount(0)
    await select(page, '#other-term')
    await expect(page.locator(trigger)).toBeVisible()
  })
}

test('contextmenu cancels a pending trigger', async ({ page }) => {
  await pauseClock(page)
  await page.evaluate(() => window.resetQuickAssist({ trigger: { showDelay: 800 } }))
  await select(page)
  await page.locator('#term').dispatchEvent('contextmenu')
  await page.clock.runFor(1000)
  await expect(page.locator(trigger)).toHaveCount(0)
  expect(await page.evaluate(() => window.qaEvents.some((event) => event.type === 'trigger_show'))).toBe(false)
})

test('default recommendation labels insert dollar sequences literally', async ({ page }) => {
  const text = "a$&b x$$y c$`d e$'f"
  await page.locator('#term').evaluate((element, value) => (element.textContent = value), text)
  await open(page)
  await expect(page.getByRole('button', { name: `解释 ${text}`, exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: `${text}适用场景`, exact: true })).toBeVisible()
})

test('canceled touch allows subsequent mouse and keyboard selection', async ({ page }) => {
  await page.evaluate(() => {
    document.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch' }))
    document.dispatchEvent(new PointerEvent('pointercancel', { pointerType: 'touch' }))
  })
  await page.waitForTimeout(350)
  await dragSelectText(page, '#term')
  await expect(page.locator(trigger)).toBeVisible()
  await page.keyboard.press('Escape')
  await page.locator('#other-term').evaluate((element) => {
    const selection = window.getSelection()!
    const range = document.createRange()
    range.selectNodeContents(element)
    selection.removeAllRanges()
    selection.addRange(range)
    document.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift' }))
  })
  await expect(page.locator(trigger)).toBeVisible()
})

test('disable clears an unfinished touch gesture before re-enable', async ({ page }) => {
  await page.evaluate(() => {
    document.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch' }))
    window.qa.disable()
    window.qa.enable()
  })
  await select(page)
  await expect(page.locator(trigger)).toBeVisible()
})

test('default validation rejects invalid and excluded selections', async ({ page }) => {
  for (const id of [
    'url',
    'bare-url',
    'digits',
    'uuid',
    'zero-uuid',
    'punctuation',
    'outside',
    'contenteditable',
    'monaco',
    'sensitive-cross',
  ]) {
    await select(page, `#${id}`)
    await expect(page.locator(trigger), id).toHaveCount(0)
  }
  await select(page, '#short')
  await expect(page.locator(trigger)).toBeVisible()
})

test('read-only contenteditable permits selection and nearby context while editable ancestors remain excluded', async ({
  page,
}) => {
  await open(page, '#readonly-term')
  await page.locator(`${popover} textarea`).press('Enter')
  const request = await page.evaluate(() => window.qaRequests[0])
  expect(request.context.text).toBe('只读术语')
  expect(request.context.nearbyText).toBe('只读上下文 只读术语')
  await select(page, '#readonly-uppercase')
  await expect(page.locator(trigger)).toBeVisible()
  for (const selector of ['#readonly-in-editor', '#plaintext-editor', '#empty-editor', '#contenteditable']) {
    await select(page, selector)
    await expect(page.locator(trigger), selector).toHaveCount(0)
  }
})

test('extending a valid selection beyond the configured limit disables the trigger', async ({ page }) => {
  await page.evaluate(() => window.resetQuickAssist({ selection: { maxTextLength: 12 } }))
  await page.locator('#long').scrollIntoViewIfNeeded()
  await page.locator('#long').evaluate((element) => {
    const range = document.createRange()
    range.setStart(element.firstChild!, 0)
    range.setEnd(element.firstChild!, 4)
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
  })
  await expect(page.locator(trigger)).toBeVisible()
  await page.evaluate(() => {
    const selection = window.getSelection()!
    selection.extend(selection.anchorNode!, 24)
    document.dispatchEvent(new Event('selectionchange'))
  })
  const selectedLength = await page.evaluate(() => window.getSelection()?.toString().trim().length ?? 0)
  expect(selectedLength).toBeGreaterThan(12)
  await expect(page.locator(trigger)).toBeDisabled()
})

test('mouse drag beyond the configured limit leaves a disabled trigger', async ({ page }) => {
  await page.evaluate(() => window.resetQuickAssist({ selection: { maxTextLength: 12 } }))
  await dragSelectText(page, '#selection-limit')
  const selectedLength = await page.evaluate(() => window.getSelection()?.toString().trim().length ?? 0)
  expect(selectedLength).toBeGreaterThan(12)
  await expect(page.locator(trigger)).toBeDisabled()
})

test('default trigger appears only after mouse selection ends', async ({ page }) => {
  const rect = await page.locator('#term').evaluate((element) => {
    const range = document.createRange()
    range.selectNodeContents(element)
    return range.getBoundingClientRect().toJSON()
  })
  const y = rect.top + rect.height / 2
  await page.mouse.move(rect.left + 1, y)
  await page.mouse.down()
  await page.mouse.move(rect.right - 1, y, { steps: 8 })
  await page.waitForTimeout(100)
  expect(await page.evaluate(() => window.getSelection()?.toString().trim().length ?? 0)).toBeGreaterThan(0)
  await expect(page.locator(trigger)).toHaveCount(0)
  expect(await page.evaluate(() => window.qaEvents.filter((event) => event.type === 'trigger_show').length)).toBe(0)
  await page.mouse.up()
  await expect(page.locator(trigger)).toBeVisible()
  expect(await page.evaluate(() => window.qaEvents.filter((event) => event.type === 'trigger_show').length)).toBe(1)
})

test('showDelay waits after selection settles and emits trigger_show only when visible', async ({ page }) => {
  await pauseClock(page)
  await page.evaluate(() => window.resetQuickAssist({ trigger: { showDelay: 800 } }))
  await select(page, '#term')
  await expect(page.locator(trigger)).toHaveCount(0)
  expect(await page.evaluate(() => window.qaEvents.map((event) => event.type))).toEqual(['selection'])
  await page.clock.runFor(799)
  await expect(page.locator(trigger)).toHaveCount(0)
  await page.clock.runFor(1)
  await expect(page.locator(trigger)).toBeVisible()
  expect(await page.evaluate(() => window.qaEvents.map((event) => event.type))).toEqual(['selection', 'trigger_show'])
})

test('showDelay restarts for a newer selection and cancels an invalid selection', async ({ page }) => {
  await pauseClock(page)
  await page.evaluate(() => window.resetQuickAssist({ trigger: { showDelay: 800 } }))
  await select(page, '#term')
  await page.clock.runFor(400)
  await select(page, '#other-term')
  // Pass the first selection's deadline but stay before the new deadline.
  await page.clock.runFor(500)
  await expect(page.locator(trigger)).toHaveCount(0)
  await page.clock.runFor(300)
  await expect(page.locator(trigger)).toBeVisible()
  expect(await page.evaluate(() => window.qaEvents.filter((event) => event.type === 'trigger_show').length)).toBe(1)
  await select(page, '#term')
  await expect(page.locator(trigger)).toHaveCount(0)
  await select(page, '#digits')
  await expect(page.locator(trigger)).toHaveCount(0)
  await page.clock.runFor(900)
  await expect(page.locator(trigger)).toHaveCount(0)
  expect(await page.evaluate(() => window.qaEvents.filter((event) => event.type === 'trigger_show').length)).toBe(1)
})

test('showDelay waits for mouse release and is canceled by disable', async ({ page }) => {
  await pauseClock(page)
  await page.evaluate(() => window.resetQuickAssist({ trigger: { showDelay: 800 } }))
  const rect = await page.locator('#term').evaluate((element) => {
    const range = document.createRange()
    range.selectNodeContents(element)
    return range.getBoundingClientRect().toJSON()
  })
  const y = rect.top + rect.height / 2
  await page.mouse.move(rect.left + 1, y)
  await page.mouse.down()
  await page.mouse.move(rect.right - 1, y, { steps: 8 })
  await page.clock.runFor(900)
  await expect(page.locator(trigger)).toHaveCount(0)
  await page.mouse.up()
  await expect(page.locator(trigger)).toHaveCount(0)
  await page.clock.runFor(800)
  await expect(page.locator(trigger)).toBeVisible()
  await select(page, '#other-term')
  await expect(page.locator(trigger)).toHaveCount(0)
  expect(await page.evaluate(() => window.qaEvents.filter((event) => event.type === 'trigger_show').length)).toBe(1)
  await page.evaluate(() => window.qa.disable())
  await page.clock.runFor(900)
  await expect(page.locator(trigger)).toHaveCount(0)
  expect(await page.evaluate(() => window.qaEvents.filter((event) => event.type === 'trigger_show').length)).toBe(1)
})

test('showDelay validates input and cancels pending work on update or destroy', async ({ page }) => {
  await pauseClock(page)
  await page.evaluate(() => window.resetQuickAssist({ trigger: { showDelay: 800 } }))
  const error = await page.evaluate(() => {
    try {
      window.qa.updateOptions({ trigger: { showDelay: -1 } })
      return ''
    } catch (caught) {
      return (caught as Error).message
    }
  })
  expect(error).toContain('trigger.showDelay')
  await select(page, '#term')
  await expect(page.locator(trigger)).toHaveCount(0)
  await page.evaluate(() => window.qa.updateOptions({ trigger: { showDelay: 0 } }))
  await page.clock.runFor(900)
  await expect(page.locator(trigger)).toHaveCount(0)
  expect(await page.evaluate(() => window.qaEvents.filter((event) => event.type === 'trigger_show').length)).toBe(0)
  await select(page, '#other-term')
  await expect(page.locator(trigger)).toBeVisible()
  await page.evaluate(() => window.qa.updateOptions({ trigger: { showDelay: 800 } }))
  await select(page, '#term')
  await expect(page.locator(trigger)).toHaveCount(0)
  await page.evaluate(() => window.qa.destroy())
  await page.clock.runFor(900)
  await expect(page.locator(trigger)).toHaveCount(0)
  expect(await page.evaluate(() => window.qaEvents.filter((event) => event.type === 'trigger_show').length)).toBe(1)
})

test('nearby context excludes sensitive, hidden and form content', async ({ page }) => {
  await select(page, '#nearby-term')
  await page.locator(trigger).click()
  await page.locator(`${popover} textarea`).press('Enter')
  const context = await page.evaluate(() => window.qaRequests[0].context)
  expect(context.nearbyText).toContain('计费模式')
  expect(JSON.stringify(context)).not.toMatch(/HIDDEN_SECRET|PASSWORD_VALUE|HIDDEN_TEXT/)
})

for (const customPrompt of [false, true]) {
  for (const editInput of [false, true]) {
    test(`suggestion query uses its label with customPrompt=${customPrompt} and editInput=${editInput}`, async ({
      page,
    }) => {
      await page.evaluate((customPrompt) => {
        document.querySelector('#term')!.textContent = '计费模式'
        window.resetQuickAssist({
          suggestions: [{ id: 'explain', label: '解释 计费模式', prompt: '请解释计费模式的含义' }],
          ...(customPrompt
            ? {
                buildPrompt: ({ query, context, suggestion }) => `${query}|${context.text}|${suggestion?.prompt}`,
              }
            : {}),
        })
      }, customPrompt)
      await open(page)
      if (editInput) await page.locator(`${popover} textarea`).fill('与推荐项无关的输入')
      await page.getByRole('button', { name: '解释 计费模式', exact: true }).click()
      const requests = await page.evaluate(() => window.qaRequests)
      expect(requests).toHaveLength(1)
      expect(requests[0]).toMatchObject({
        query: '解释 计费模式',
        prompt: customPrompt ? '解释 计费模式|计费模式|请解释计费模式的含义' : '请解释计费模式的含义',
        context: { text: '计费模式' },
        suggestion: { id: 'explain', label: '解释 计费模式', prompt: '请解释计费模式的含义' },
      })
    })
  }
}

