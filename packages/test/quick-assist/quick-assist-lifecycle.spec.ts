import { expect, test, type Page } from '@playwright/test'
import type { QuickAssistContext, QuickAssistPlacement, Suggestion } from '../../components/src/vanilla'
import { dragSelectText, open, pauseClock, popover, select, setupQuickAssist, trigger } from './helpers'

setupQuickAssist()

test('Escape, outside, route and lifecycle close reliably', async ({ page }) => {
  await open(page)
  await page.keyboard.press('Escape')
  await expect(page.locator(popover)).toHaveCount(0)
  await open(page)
  await page.locator('#outside-button').click()
  await expect(page.locator(popover)).toHaveCount(0)
  await open(page)
  await page.evaluate(() => window.dispatchEvent(new PopStateEvent('popstate')))
  await expect(page.locator(popover)).toHaveCount(0)
  await page.evaluate(() => window.qa.disable())
  await select(page)
  await expect(page.locator(trigger)).toHaveCount(0)
  await page.evaluate(() => window.qa.enable())
  await select(page)
  await expect(page.locator(trigger)).toBeVisible()
  await page.evaluate(() => {
    window.qa.destroy()
    window.qa.destroy()
    window.qa.enable()
  })
  await select(page)
  await expect(page.locator('.tr-quick-assist')).toHaveCount(0)
})

test('native mouse selection and copy preserve host behavior', async ({ page }) => {
  await dragSelectText(page, '#short')
  await expect(page.locator(trigger)).toBeVisible()
  expect(await page.evaluate(() => window.getSelection()?.toString())).toContain('ECS')
  await page.locator('#outside-button').click()
  await page.locator('#link').click()
  await expect(page).toHaveURL(/#link-target$/)
})

test('a keyboard completion keyup inspects the active text selection', async ({ page }) => {
  await page.locator('#keyboard-term').evaluate((element) => {
    document.addEventListener('selectionchange', (event) => event.stopImmediatePropagation(), {
      capture: true,
      once: true,
    })
    const range = document.createRange()
    range.selectNodeContents(element)
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
  })
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe('键盘选择测试')
  await page.keyboard.press('Shift')
  await expect(page.locator(trigger)).toBeVisible()
})

test('telemetry never includes raw requests or context', async ({ page }) => {
  await open(page)
  await page.locator(`${popover} textarea`).press('Enter')
  const events = await page.evaluate(() => window.qaEvents)
  expect(events.map((event) => event.type)).toContain('submit')
  expect(JSON.stringify(events)).not.toContain('竞价计费')
  expect(events.find((event) => event.type === 'submit')).not.toHaveProperty('request')
})

test('late recommendation after close cannot reopen the UI', async ({ page }) => {
  await page.evaluate(() => {
    let resolve!: (items: { id: string; label: string; prompt: string }[]) => void
    const pending = new Promise<{ id: string; label: string; prompt: string }[]>((done) => {
      resolve = done
    })
    Object.assign(window, { resolveSuggestion: () => resolve([{ id: 'late', label: '迟到任务', prompt: '迟到问题' }]) })
    window.resetQuickAssist({ getSuggestions: () => pending })
  })
  await open(page)
  await page.keyboard.press('Escape')
  await page.evaluate(() => window.resolveSuggestion())
  await expect(page.locator(popover)).toHaveCount(0)
  await select(page, '#cell')
  await page.locator(trigger).click()
  await expect(page.locator(`${popover} textarea`)).toHaveValue('实例规格')
})

test('failed provider preserves manual submission and reports error', async ({ page }) => {
  await page.evaluate(() =>
    window.resetQuickAssist({
      getSuggestions: async () => {
        throw new Error('provider failure')
      },
    }),
  )
  await open(page)
  await expect
    .poll(() =>
      page.evaluate(() => window.qaEvents.some((event) => event.type === 'error' && event.stage === 'suggestions')),
    )
    .toBe(true)
  await page.locator(`${popover} textarea`).press('Enter')
  await expect(page.locator('#chat')).toBeVisible()
})

test('sanitizer failure never invokes provider or adapter', async ({ page }) => {
  await page.evaluate(() =>
    window.resetQuickAssist({
      sanitizeContext: () => {
        throw new Error('sanitize failed')
      },
      getSuggestions: () => {
        throw new Error('SHOULD_NOT_RUN')
      },
    }),
  )
  await open(page)
  await page.locator(`${popover} textarea`).press('Enter')
  expect(await page.evaluate(() => window.qaRequests.length)).toBe(0)
  await expect.poll(() => page.evaluate(() => window.qaEvents.some((event) => event.type === 'error'))).toBe(true)
  expect(
    await page.evaluate(() =>
      window.qaEvents.filter((event) => event.type === 'error').map((event) => event.error.message),
    ),
  ).not.toContain('SHOULD_NOT_RUN')
})

test('Enter during IME composition does not submit', async ({ page }) => {
  await open(page)
  const input = page.locator(`${popover} textarea`)
  await input.dispatchEvent('compositionstart')
  await input.press('Enter')
  expect(await page.evaluate(() => window.qaRequests.length)).toBe(0)
  await input.dispatchEvent('compositionend')
  await input.press('Enter')
  await expect(page.locator('#chat')).toBeVisible()
})

test('unsafe attributes and suggestion HTML are inert', async ({ page }) => {
  await page.evaluate(() =>
    window.resetQuickAssist({
      attrs: { trigger: { 'data-testid': 'safe-trigger', onclick: 'window.BAD=true', style: 'display:none' } },
      suggestions: [{ id: 'html', label: '<img src=x onerror="window.BAD=true">', prompt: 'safe' }],
    }),
  )
  await select(page)
  await expect(page.getByTestId('safe-trigger')).toBeVisible()
  expect(await page.locator(trigger).getAttribute('onclick')).toBeNull()
  await page.locator(trigger).click()
  await expect(page.locator(`${popover} img`)).toHaveCount(0)
  expect(await page.evaluate(() => 'BAD' in window)).toBe(false)
})

test('popover remains in viewport at right bottom edge', async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 400 })
  await page.locator('#term').evaluate((element) => {
    Object.assign((element as HTMLElement).style, { position: 'fixed', right: '0', bottom: '0', margin: '0' })
  })
  await open(page)
  const box = await page.locator(popover).boundingBox()
  expect(box).not.toBeNull()
  expect(box!.x).toBeGreaterThanOrEqual(0)
  expect(box!.y).toBeGreaterThanOrEqual(0)
  expect(box!.x + box!.width).toBeLessThanOrEqual(480)
  expect(box!.y + box!.height).toBeLessThanOrEqual(400)
})

test('scroll closes trigger and detached anchor closes popover', async ({ page }) => {
  await select(page)
  await expect(page.locator(trigger)).toBeVisible()
  await page.evaluate(() => window.scrollBy(0, 30))
  await expect(page.locator(trigger)).toHaveCount(0)
  await open(page, '#cell')
  await page.locator('#cell').evaluate((element) => element.remove())
  await expect(page.locator(popover)).toHaveCount(0)
})

test('reselecting the same range after scroll reopens the trigger', async ({ page }) => {
  await page.locator('#term').evaluate((element) => {
    const target = element as HTMLElement
    target.style.marginTop = '250px'
  })
  await select(page, '#term')
  await expect(page.locator(trigger)).toBeVisible()
  await page.evaluate(() => window.scrollBy(0, 30))
  await expect(page.locator(trigger)).toHaveCount(0)
  await page.locator('#term').evaluate((element) => {
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.collapse(element.firstChild!, 0)
  })
  await dragSelectText(page, '#term')
  await expect(page.locator(trigger)).toBeVisible()
  const state = await page.evaluate(() => {
    const selection = window.getSelection()
    const range = selection?.rangeCount ? selection.getRangeAt(0) : null
    return {
      text: selection?.toString(),
      startOffset: range?.startOffset,
      endOffset: range?.endOffset,
      events: window.qaEvents.map((event) => ({
        type: event.type,
        sessionId: event.sessionId,
        ...(event.type === 'close' ? { reason: event.reason } : {}),
      })),
      triggerCount: document.querySelectorAll('.tr-quick-assist__trigger').length,
    }
  })
  expect(state, JSON.stringify(state)).toMatchObject({ text: '竞价计费', triggerCount: 1 })
})

test('a real mouse drag across DOM text nodes captures the complete selection', async ({ page }) => {
  await dragSelectText(page, '#mixed')
  await expect(page.locator(trigger)).toBeVisible()
  const selected = await page.evaluate(() => window.getSelection()?.toString().replace(/\s+/gu, ''))
  expect(selected).toBe('包年包月按需计费竞价计费')
  await page.locator(trigger).click()
  await page.locator(`${popover} textarea`).press('Enter')
  const request = await page.evaluate(() => window.qaRequests[0])
  expect(request.context.selection?.text.replace(/\s+/gu, '')).toBe('包年包月按需计费竞价计费')
})

test('the same text in a different DOM range starts a fresh session', async ({ page }) => {
  await page.evaluate(() =>
    window.resetQuickAssist({
      getNearbyContext: (snapshot) => snapshot.anchorElement?.id,
    }),
  )
  await select(page, '#term')
  await expect(page.locator(trigger)).toBeVisible()
  const firstSessionId = await page.evaluate(
    () => window.qaEvents.find((event) => event.type === 'selection')?.sessionId,
  )
  await select(page, '#term-copy')
  await expect(page.locator(trigger)).toBeVisible()
  const sessionIds = await page.evaluate(() =>
    window.qaEvents.filter((event) => event.type === 'selection').map((event) => event.sessionId),
  )
  expect(sessionIds).toHaveLength(2)
  expect(sessionIds[1]).not.toBe(firstSessionId)
  await page.locator(trigger).click()
  await page.locator(`${popover} textarea`).press('Enter')
  const request = await page.evaluate(() => window.qaRequests[0])
  expect(request.context.text).toBe('竞价计费')
  expect(request.context.nearbyText).toBe('term-copy')
})

test('an invalid selection clears a previously valid trigger', async ({ page }) => {
  await select(page, '#term')
  await expect(page.locator(trigger)).toBeVisible()
  await select(page, '#bare-url')
  await expect(page.locator(trigger)).toHaveCount(0)
  await select(page, '#short')
  await expect(page.locator(trigger)).toBeVisible()
  await select(page, '#zero-uuid')
  await expect(page.locator(trigger)).toHaveCount(0)
})

test('late A recommendations cannot replace a newer B session', async ({ page }) => {
  await page.evaluate(() => {
    window.pendingSuggestions = new Map()
    window.resetQuickAssist({
      getSuggestions: (context) => new Promise((resolve) => window.pendingSuggestions.set(context.text, resolve)),
    })
  })
  await select(page, '#term')
  await page.locator(trigger).click()
  await expect.poll(() => page.evaluate(() => window.pendingSuggestions.has('竞价计费'))).toBe(true)
  await select(page, '#other-term')
  await expect(page.locator(trigger)).toBeVisible()
  await page.locator(trigger).click()
  await expect.poll(() => page.evaluate(() => window.pendingSuggestions.has('网络安全组'))).toBe(true)
  await page.evaluate(() => {
    window.pendingSuggestions.get('网络安全组')!([{ id: 'b', label: 'B 最新结果', prompt: 'B' }])
  })
  await expect(page.getByRole('button', { name: 'B 最新结果', exact: true })).toBeVisible()
  await page.evaluate(() => {
    window.pendingSuggestions.get('竞价计费')!([{ id: 'a', label: 'A 迟到结果', prompt: 'A' }])
  })
  await expect(page.getByRole('button', { name: 'B 最新结果', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'A 迟到结果', exact: true })).toHaveCount(0)
})

test('late adapter completion leaves a newer composer untouched', async ({ page }) => {
  await page.evaluate(() => {
    window.pendingAdapter = []
    window.resetQuickAssist({
      adapter: {
        submit(request) {
          window.qaRequests.push(request)
          return new Promise<void>((resolve) => window.pendingAdapter.push(resolve))
        },
      },
    })
  })
  await open(page)
  await page.locator(`${popover} textarea`).fill('A 请求')
  await page.locator(`${popover} textarea`).press('Enter')
  await expect(page.locator(popover)).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => window.pendingAdapter.length)).toBe(1)
  await select(page, '#other-term')
  await page.locator(trigger).click()
  await expect(page.locator(`${popover} textarea`)).toHaveValue('网络安全组')
  await page.evaluate(() => window.pendingAdapter[0]())
  await expect(page.locator(`${popover} textarea`)).toHaveValue('网络安全组')
  await expect(page.locator(popover)).toBeVisible()
})

test('updateOptions closes stale UI and applies the new nested options', async ({ page }) => {
  await page.evaluate(() =>
    window.resetQuickAssist({
      trigger: { label: '旧入口' },
      selection: { maxTextLength: 300 },
      suggestions: [{ id: 'old', label: '旧任务', prompt: '旧问题' }],
    }),
  )
  await select(page, '#term')
  await expect(page.getByRole('button', { name: '旧入口', exact: true })).toBeVisible()
  await page.evaluate(() =>
    window.qa.updateOptions({
      trigger: { label: '新入口' },
      selection: { maxTextLength: 12 },
      suggestions: [{ id: 'new', label: '新任务', prompt: '新问题' }],
    }),
  )
  await expect(page.locator(trigger)).toHaveCount(0)
  await select(page, '#term')
  await expect(page.getByRole('button', { name: '新入口', exact: true })).toBeVisible()
  await page.locator(trigger).click()
  await expect(page.getByRole('button', { name: '新任务', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '旧任务', exact: true })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await select(page, '#long')
  await expect(page.locator(trigger)).toBeDisabled()
})

test('updateOptions rejects a different root document without disabling the instance', async ({ page }) => {
  const error = await page.evaluate(() => {
    try {
      window.qa.updateOptions({ root: document.implementation.createHTMLDocument('other root') })
      return ''
    } catch (caught) {
      return (caught as Error).message
    }
  })
  expect(error).toContain('root cannot change')
  await select(page)
  await expect(page.locator(trigger)).toBeVisible()
})

test('updateOptions replaces supplied nested groups and preserves omitted top-level options', async ({ page }) => {
  await page.evaluate(() => {
    window.resetQuickAssist({
      trigger: { label: '旧入口', showDelay: 800, offset: 40, placement: 'top' },
      selection: { maxTextLength: 3, validate: () => false },
      nearbyContext: { maxLength: 4 },
      input: { ariaLabel: '旧输入', submitLabel: '旧发送' },
      suggestions: [{ id: 'retained', label: '保留任务', prompt: '保留问题' }],
    })
    window.qa.updateOptions({
      trigger: { showDelay: 0 },
      selection: { maxTextLength: 100 },
      nearbyContext: { blockSelectors: ['#scope'] },
      input: { submitLabel: '新发送' },
    })
  })
  await select(page, '#nearby-term')
  const entry = page.getByRole('button', { name: '智能帮助', exact: true })
  await expect(entry).toBeVisible()
  await expect
    .poll(() =>
      entry.evaluate((element) => {
        const anchor = window.getSelection()!.getRangeAt(0).getBoundingClientRect()
        return element.getBoundingClientRect().top - anchor.bottom
      }),
    )
    .toBeCloseTo(8, 0)
  await entry.click()
  const input = page.getByRole('textbox', { name: '请输入问题', exact: true })
  await expect(input).toBeVisible()
  await expect(page.getByRole('button', { name: '保留任务', exact: true })).toBeVisible()
  await expect(input).toHaveValue('')
  await input.fill('解释计费模式')
  await page.getByRole('button', { name: '新发送', exact: true }).click()
  const request = await page.evaluate(() => window.qaRequests[0])
  expect(request.context.nearbyText).toBe('计费模式 弹性计费')
})

test('UMD script injects shared CSS and completes an interaction', async ({ page }) => {
  await page.goto('/quick-assist/umd.html')
  await page.waitForFunction(() => typeof window.TinyRobotVanilla?.createQuickAssist === 'function')
  await expect(page.locator('[data-tr-quick-assist-style]')).toHaveCount(1)
  await select(page)
  await page.locator(trigger).click()
  await expect(page.locator(`${popover} textarea`)).toHaveValue('UMD 智能帮助')
  await page.locator(`${popover} textarea`).fill('从 UMD 发送的问题')
  await page.locator(`${popover} textarea`).press('Enter')
  await expect(page.locator(popover)).toHaveCount(0)
  await expect(page.locator('#host-chat')).toBeVisible()
  const request = await page.evaluate(() => window.qaRequests[0])
  expect(request.prompt).toBe('从 UMD 发送的问题')
  expect(request.context.selection?.text).toBe('UMD 智能帮助')

  await page.evaluate(() => {
    window.qa2 = window.TinyRobotVanilla.createQuickAssist({
      include: ['#scope'],
      adapter: { submit() {} },
    })
  })
  await expect(page.locator('[data-tr-quick-assist-style]')).toHaveCount(1)
  await page.evaluate(() => window.qa.destroy())
  await expect(page.locator('[data-tr-quick-assist-style]')).toHaveCount(1)
  await page.evaluate(() => window.qa2.destroy())
  await expect(page.locator('[data-tr-quick-assist-style]')).toHaveCount(0)
})

test('capture a real browser screenshot of the QuickAssist popover', async ({ page }) => {
  const screenshotPath = process.env.QUICK_ASSIST_SCREENSHOT_PATH
  test.skip(!screenshotPath, 'Set QUICK_ASSIST_SCREENSHOT_PATH to save visual evidence')
  await open(page)
  await page.screenshot({ path: screenshotPath!, animations: 'disabled' })
})
