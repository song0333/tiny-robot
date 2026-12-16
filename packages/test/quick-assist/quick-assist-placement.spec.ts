import { expect, test, type Page } from '@playwright/test'
import type { QuickAssistContext, QuickAssistPlacement, Suggestion } from '../../components/src/vanilla'
import { dragSelectText, open, pauseClock, popover, select, setupQuickAssist, trigger } from './helpers'

setupQuickAssist()

test('button borders survive the component library global reset', async ({ page }) => {
  await select(page)
  await expect(page.locator(trigger)).toHaveCSS('border', '1px solid rgb(219, 219, 219)')
  await page.locator(trigger).click()
  const suggestion = page.locator('.tr-quick-assist__suggestion').first()
  await expect(suggestion).toHaveCSS('border', '1px solid rgb(230, 230, 230)')
  await suggestion.hover()
  await expect(suggestion).toHaveCSS('border-color', 'rgb(230, 230, 230)')
  await expect(suggestion).toHaveCSS('background-color', 'rgb(245, 245, 245)')
})

async function selectDirection(page: Page, selector: string, backward: boolean) {
  await page.locator(selector).evaluate((element, reverse) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    const nodes: Node[] = []
    for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node)
    const first = nodes[0]
    const last = nodes[nodes.length - 1]
    window
      .getSelection()!
      .setBaseAndExtent(
        reverse ? last : first,
        reverse ? last.textContent!.length : 0,
        reverse ? first : last,
        reverse ? 0 : last.textContent!.length,
      )
    document.dispatchEvent(new Event('selectionchange'))
  }, backward)
}

async function prepareLines(page: Page, placement?: QuickAssistPlacement, bottom = false, left = 240, top = 180) {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.evaluate(
    ({ placement, bottom, left, top }) => {
      window.resetQuickAssist({ trigger: placement ? { placement } : {} })
      const element = document.querySelector<HTMLElement>('#mixed')!
      Object.assign(element.style, {
        position: 'fixed',
        left: `${left}px`,
        top: bottom ? 'auto' : `${top}px`,
        bottom: bottom ? '10px' : 'auto',
        width: '500px',
        margin: '0',
        lineHeight: '36px',
      })
      element.innerHTML =
        '<span id="first-line">第一行的文字比较长，<b>包含多个片段</b></span><br>' +
        '<span id="last-line" style="margin-left:60px">末行<b>短文本</b></span>'
    },
    { placement, bottom, left, top },
  )
  await select(page, '#mixed')
  await expect(page.locator(trigger)).toBeVisible()
}

async function lineGeometry(page: Page, side: 'top' | 'bottom') {
  return page.locator(trigger).evaluate((button, side) => {
    const line = document.querySelector(side === 'top' ? '#first-line' : '#last-line')!
    const range = document.createRange()
    range.selectNodeContents(line.firstChild!)
    const first = range.getBoundingClientRect()
    range.selectNodeContents(line.querySelector('b')!.firstChild!)
    const last = range.getBoundingClientRect()
    return {
      button: button.getBoundingClientRect().toJSON(),
      line: {
        left: first.left,
        right: last.right,
        top: Math.min(first.top, last.top),
        bottom: Math.max(first.bottom, last.bottom),
      },
    }
  }, side)
}

for (const selector of ['#term', '#mixed']) {
  test(`direction filtering precedes deduplication for ${selector}`, async ({ page }) => {
    await selectDirection(page, selector, true)
    await expect(page.locator(trigger)).toHaveCount(0)
    await selectDirection(page, selector, false)
    await expect(page.locator(trigger)).toBeVisible()
    await selectDirection(page, selector, true)
    await expect(page.locator(trigger)).toHaveCount(0)
    await selectDirection(page, selector, false)
    await expect(page.locator(trigger)).toBeVisible()
    await page.evaluate(() => window.qa.updateOptions({ selection: { forwardOnly: false } }))
    await selectDirection(page, selector, true)
    await expect(page.locator(trigger)).toBeVisible()
    await page.evaluate(() => window.qa.updateOptions({ selection: { forwardOnly: true } }))
    await selectDirection(page, selector, true)
    await expect(page.locator(trigger)).toHaveCount(0)
  })
}

test('native backward mouse selection only triggers with forwardOnly disabled', async ({ page }) => {
  await dragSelectText(page, '#short', true)
  expect(await page.evaluate(() => window.getSelection()!.toString().length)).toBeGreaterThan(0)
  await expect(page.locator(trigger)).toHaveCount(0)
  await page.evaluate(() => {
    window.qa.updateOptions({ selection: { forwardOnly: false } })
    window.getSelection()!.removeAllRanges()
  })
  await dragSelectText(page, '#short', true)
  await expect(page.locator(trigger)).toBeVisible()
})

test('keyboard completion inspects backward selections and respects direction filtering', async ({ page }) => {
  await page.locator('#keyboard-term').evaluate((element) => {
    document.addEventListener('selectionchange', (event) => event.stopImmediatePropagation(), { capture: true })
    window.getSelection()!.setBaseAndExtent(element.firstChild!, element.textContent!.length, element.firstChild!, 0)
  })
  await page.keyboard.press('Shift')
  expect(await page.evaluate(() => window.getSelection()!.toString())).not.toBe('')
  await expect(page.locator(trigger)).toHaveCount(0)
  await page.evaluate(() => window.qa.updateOptions({ selection: { forwardOnly: false } }))
  await page.keyboard.press('Shift')
  await expect(page.locator(trigger)).toBeVisible()
})

test('reversing the same pending selection cancels delayed display despite custom validation', async ({ page }) => {
  await page.evaluate(() =>
    window.resetQuickAssist({ trigger: { showDelay: 300 }, selection: { validate: () => true } }),
  )
  await pauseClock(page)
  await selectDirection(page, '#mixed', false)
  await selectDirection(page, '#mixed', true)
  await page.clock.runFor(500)
  await expect(page.locator(trigger)).toHaveCount(0)
  expect(await page.evaluate(() => window.qaEvents.some((event) => event.type === 'trigger_show'))).toBe(false)
})

test('delayed display rechecks direction even without selectionchange delivery', async ({ page }) => {
  await page.evaluate(() => window.resetQuickAssist({ trigger: { showDelay: 300 } }))
  await pauseClock(page)
  await selectDirection(page, '#term', false)
  await page.locator('#term').evaluate((element) => {
    document.addEventListener('selectionchange', (event) => event.stopImmediatePropagation(), { capture: true })
    window.getSelection()!.setBaseAndExtent(element.firstChild!, element.textContent!.length, element.firstChild!, 0)
  })
  await page.clock.runFor(500)
  await expect(page.locator(trigger)).toHaveCount(0)
})

for (const placement of [
  undefined,
  'auto',
  'bottom',
  'bottom-start',
  'bottom-end',
  'top',
  'top-start',
  'top-end',
] as const) {
  test(`placement ${placement ?? 'default'} aligns with first/last visual line`, async ({ page }) => {
    await prepareLines(page, placement)
    const side = placement?.startsWith('top') ? 'top' : 'bottom'
    const geometry = await lineGeometry(page, side)
    const { button, line } = geometry
    if (placement?.endsWith('-start')) expect(button.right).toBeCloseTo(line.left, 0)
    else if (!placement || placement.endsWith('-end')) expect(button.left).toBeCloseTo(line.right, 0)
    else expect(Math.abs((button.left + button.right) / 2 - (line.left + line.right) / 2)).toBeLessThanOrEqual(0.5)
    expect(side === 'top' ? line.top - button.bottom : button.top - line.bottom).toBeCloseTo(8, 0)
  })
}

test('flipping bottom-end uses the first line right edge', async ({ page }) => {
  await prepareLines(page, 'bottom-end', true)
  await expect(page.locator(trigger)).toHaveAttribute('data-placement', 'top-end')
  const geometry = await lineGeometry(page, 'top')
  expect(geometry.button.left).toBeCloseTo(geometry.line.right, 0)
  expect(geometry.line.top - geometry.button.bottom).toBeCloseTo(8, 0)
})

test('flipping top-start uses the last line left edge', async ({ page }) => {
  await prepareLines(page, 'top-start')
  await page.locator('#mixed').evaluate((element) => {
    ;(element as HTMLElement).style.top = '8px'
  })
  await selectDirection(page, '#mixed', true)
  await selectDirection(page, '#mixed', false)
  await expect(page.locator(trigger)).toHaveAttribute('data-placement', 'bottom-start')
  const { button, line } = await lineGeometry(page, 'bottom')
  expect(button.right).toBeCloseTo(line.left, 0)
  expect(button.top - line.bottom).toBeCloseTo(8, 0)
})

test('natural wrapping and partial text selection anchor to the selected last line', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const lastLine = await page.locator('#mixed').evaluate((element) => {
    Object.assign((element as HTMLElement).style, { position: 'fixed', left: '240px', top: '180px', width: '240px' })
    element.textContent = '这是自然换行的测试文字，用来验证跨行选区的末行定位，只选取其中部分文字。'
    const range = document.createRange()
    range.setStart(element.firstChild!, 3)
    range.setEnd(element.firstChild!, 23)
    const rects = Array.from(range.getClientRects())
    if (rects.length < 2) throw new Error('Expected a wrapped selection')
    window.getSelection()!.removeAllRanges()
    window.getSelection()!.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
    return rects[rects.length - 1].toJSON()
  })
  await expect(page.locator(trigger)).toBeVisible()
  const box = await page.locator(trigger).boundingBox()
  expect(box!.x).toBeCloseTo(lastLine.right, 0)
  expect(box!.y - lastLine.bottom).toBeCloseTo(8, 0)
})

test('multiline forward selection can end to the left of its starting point', async ({ page }) => {
  await prepareLines(page)
  await page.evaluate(() => {
    window.qa.close()
    const first = document.querySelector('#first-line')!.firstChild!
    const last = document.querySelector('#last-line b')!.firstChild!
    window.getSelection()!.setBaseAndExtent(first, 10, last, last.textContent!.length)
    document.dispatchEvent(new Event('selectionchange'))
  })
  await expect(page.locator(trigger)).toBeVisible()
})

for (const placement of ['top', 'bottom', 'auto', 'top-start', 'top-end', 'bottom-start', 'bottom-end'] as const) {
  test(`popover ${placement} uses the same selected-line positioning as the trigger`, async ({ page }) => {
    await prepareLines(page, placement, false, 360, 260)
    await page.locator(trigger).click()
    await expect(page.locator(`${popover} textarea`)).toBeFocused()
    const side = placement.startsWith('top') ? 'top' : 'bottom'
    const geometry = await page.locator(popover).evaluate((element, side) => {
      const range = document.createRange()
      range.selectNodeContents(document.querySelector(side === 'top' ? '#first-line' : '#last-line')!)
      return { box: element.getBoundingClientRect().toJSON(), line: range.getBoundingClientRect().toJSON() }
    }, side)
    const { box, line } = geometry
    if (side === 'top') expect(box.bottom).toBeCloseTo(line.top - 8, 0)
    else expect(box.top).toBeCloseTo(line.bottom + 8, 0)
    if (placement.endsWith('-start')) expect(box.right).toBeCloseTo(line.left, 0)
    else if (placement.endsWith('-end')) expect(box.left).toBeCloseTo(line.right, 0)
    else expect(box.left + box.width / 2).toBeCloseTo(line.left + line.width / 2, 0)
  })
}

test('popover flips against the selected first line near the viewport bottom', async ({ page }) => {
  await prepareLines(page, 'bottom-end', true)
  await page.locator(trigger).click()
  await expect(page.locator(popover)).toHaveAttribute('data-placement', 'top-end')
  const gap = await page.locator(popover).evaluate((element) => {
    const range = document.createRange()
    range.selectNodeContents(document.querySelector('#first-line')!)
    return range.getBoundingClientRect().top - element.getBoundingClientRect().bottom
  })
  expect(gap).toBeCloseTo(8, 0)
})

for (const close of ['escape', 'outside', 'submit', 'disable', 'destroy', 'detach', 'update'] as const) {
  test(`gray selection highlight survives input focus and is released on ${close}`, async ({ page }, testInfo) => {
    await open(page)
    await expect(page.locator(`${popover} textarea`)).toBeFocused()
    const highlights = () =>
      page.evaluate(() => [...CSS.highlights.keys()].filter((name) => name.startsWith('tr-quick-assist-selection-')))
    const names = await highlights()
    expect(names).toHaveLength(1)
    expect(
      await page.locator('#term').evaluate(
        (element, name) => ({
          text: [...CSS.highlights.get(name)!].map((range) => (range as Range).toString()).join(''),
          color: getComputedStyle(element, `::highlight(${name})`).backgroundColor,
          html: element.innerHTML,
        }),
        names[0],
      ),
    ).toEqual({ text: '竞价计费', color: 'rgb(217, 217, 217)', html: '竞价计费' })
    if (close === 'escape') {
      await page.screenshot({ path: testInfo.outputPath('gray-selection-popover.png'), animations: 'disabled' })
      await testInfo.attach('gray-selection-popover', {
        path: testInfo.outputPath('gray-selection-popover.png'),
        contentType: 'image/png',
      })
    }
    await page.locator(`${popover} textarea`).fill('输入问题时仍保留高亮')
    expect(await highlights()).toEqual(names)
    if (close === 'escape') await page.keyboard.press('Escape')
    else if (close === 'outside') await page.locator('#outside-button').click()
    else if (close === 'submit') await page.locator(`${popover} textarea`).press('Enter')
    else
      await page.evaluate((method) => {
        if (method === 'detach') document.querySelector('#term')!.remove()
        else if (method === 'update') window.qa.updateOptions({ trigger: { offset: 12 } })
        else window.qa[method]()
      }, close)
    await expect(page.locator(popover)).toHaveCount(0)
    expect(await highlights()).toEqual([])
  })
}

for (const dark of [false, true]) {
  test(`retained selection is readable with strict style CSP on a ${dark ? 'dark' : 'light'} host`, async ({
    page,
  }) => {
    await page.evaluate((dark) => {
      if (dark) {
        document.body.style.backgroundColor = '#161616'
        document.body.style.color = '#eeeeee'
      }
      const policy = document.createElement('meta')
      policy.httpEquiv = 'Content-Security-Policy'
      policy.content = "style-src 'self'"
      document.head.append(policy)
    }, dark)
    await open(page)
    expect(
      await page.locator('#term').evaluate((element) => {
        const style = getComputedStyle(element, '::highlight(tr-quick-assist-selection-retained)')
        return { background: style.backgroundColor, color: style.color }
      }),
    ).toEqual({ background: 'rgb(217, 217, 217)', color: 'rgb(25, 25, 25)' })
    await expect(page.locator('[data-tr-quick-assist] style')).toHaveCount(0)
    await page.locator(`${popover} textarea`).fill('保留高亮并发送')
    await page.keyboard.press('Enter')
    expect(await page.evaluate(() => window.qaRequests[0].query)).toBe('保留高亮并发送')
  })
}

test('closing one instance retains other instance ranges and unrelated host highlights', async ({ page }) => {
  await page.goto('/quick-assist/umd.html')
  await page.waitForFunction(() => typeof window.TinyRobotVanilla?.createQuickAssist === 'function')
  await page.evaluate(() => {
    window.qa2 = window.TinyRobotVanilla.createQuickAssist({ include: ['#scope'], adapter: { submit() {} } })
    const range = document.createRange()
    range.selectNodeContents(document.querySelector('#term')!)
    CSS.highlights.set('host-highlight', new Highlight(range))
  })
  await select(page)
  await expect(page.locator(trigger)).toHaveCount(2)
  // Open both without an outside pointerdown dismissing the other instance.
  await page.locator(trigger).evaluateAll((buttons) => buttons.forEach((button) => (button as HTMLElement).click()))
  await expect(page.locator(popover)).toHaveCount(2)
  expect(await page.evaluate(() => CSS.highlights.get('tr-quick-assist-selection-retained')!.size)).toBe(2)
  await page.evaluate(() => window.qa.destroy())
  await expect(page.locator(popover)).toHaveCount(1)
  expect(
    await page.evaluate(() => ({
      retained: CSS.highlights.get('tr-quick-assist-selection-retained')!.size,
      host: CSS.highlights.get('host-highlight')!.size,
    })),
  ).toEqual({ retained: 1, host: 1 })
  await page.evaluate(() => window.qa2.destroy())
  expect(await page.evaluate(() => [...CSS.highlights.keys()])).toEqual(['host-highlight'])
})

test('popover keeps its last-line trigger anchor after layout changes', async ({ page }) => {
  await prepareLines(page)
  await page.locator(trigger).click()
  await expect(page.locator(popover)).toBeVisible()
  const before = await page.locator(popover).boundingBox()
  await page.locator('#mixed').evaluate((element) => {
    ;(element as HTMLElement).style.left = '280px'
    element.append(document.createTextNode('')) // Trigger the existing layout observer.
  })
  await expect.poll(async () => (await page.locator(popover).boundingBox())!.x).toBeCloseTo(before!.x + 40, 0)
})

for (const placement of ['bottom-start', 'bottom-end'] as const) {
  test(`${placement} shifts the outward trigger inside viewport edges`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.evaluate((placement) => {
      window.resetQuickAssist({ trigger: { placement } })
      const element = document.querySelector<HTMLElement>('#term')!
      Object.assign(element.style, {
        position: 'fixed',
        top: '180px',
        margin: '0',
        left: placement === 'bottom-start' ? '0' : 'auto',
        right: placement === 'bottom-end' ? '0' : 'auto',
      })
    }, placement)
    await select(page)
    await expect(page.locator(trigger)).toBeVisible()
    const box = await page.locator(trigger).boundingBox()
    if (placement === 'bottom-start') expect(box!.x).toBe(8)
    else expect(box!.x + box!.width).toBe(page.viewportSize()!.width - 8)
  })
}

