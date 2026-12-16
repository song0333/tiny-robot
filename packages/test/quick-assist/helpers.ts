import { expect, test, type Page } from '@playwright/test'
import type {
  QuickAssistContext,
  QuickAssistInstance,
  QuickAssistOptions,
  QuickAssistPlacement,
  Suggestion,
} from '../../components/src/vanilla'

declare global {
  interface Window {
    TinyRobotVanilla: { createQuickAssist(options: QuickAssistOptions): QuickAssistInstance }
    pendingAdapter: Array<() => void>
    pendingSuggestions: Map<string, (items: Suggestion[]) => void>
    qa2: QuickAssistInstance
    resolveSuggestion: () => void
  }
}

export const trigger = '.tr-quick-assist__trigger'
export const popover = '.tr-quick-assist__popover'

export async function select(page: Page, selector = '#term') {
  await page.locator(selector).scrollIntoViewIfNeeded()
  await page.locator(selector).evaluate((element) => {
    const range = document.createRange()
    range.selectNodeContents(element)
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
  })
}

export async function dragSelectText(page: Page, selector: string, backward = false) {
  const target = page.locator(selector)
  await target.scrollIntoViewIfNeeded()
  const points = await target.evaluate((element) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    const textNodes: Text[] = []
    for (let current = walker.nextNode(); current; current = walker.nextNode()) {
      if (current.textContent?.trim()) textNodes.push(current as Text)
    }
    const first = document.createRange()
    first.selectNodeContents(textNodes[0])
    const last = document.createRange()
    last.selectNodeContents(textNodes[textNodes.length - 1])
    const firstRect = first.getBoundingClientRect()
    const lastRect = last.getBoundingClientRect()
    const y = (firstRect.top + firstRect.bottom) / 2
    return {
      start: { x: firstRect.left + 1, y },
      end: { x: lastRect.right - 1, y: (lastRect.top + lastRect.bottom) / 2 },
    }
  })
  if (backward) [points.start, points.end] = [points.end, points.start]
  await page.mouse.move(points.start.x, points.start.y)
  await page.mouse.down()
  await page.mouse.move(points.end.x, points.end.y, { steps: 8 })
  await page.mouse.up()
}

export async function open(page: Page, selector = '#term') {
  await select(page, selector)
  await page.locator(trigger).click()
  await expect(page.locator(popover)).toBeVisible()
}

export async function pauseClock(page: Page) {
  await page.clock.install()
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000))
}
export function setupQuickAssist() {
  test.beforeEach(async ({ page }) => {
    await page.goto('/quick-assist/index.html')
    await page.waitForFunction(() => typeof window.resetQuickAssist === 'function')
  })
}
