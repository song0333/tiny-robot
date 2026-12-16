import { expect, test, type Page } from '@playwright/test'
import type { QuickAssistContext, QuickAssistPlacement, Suggestion } from '../../components/src/vanilla'
import { dragSelectText, open, pauseClock, popover, select, setupQuickAssist, trigger } from './helpers'

setupQuickAssist()

test('async-only opens immediately and accepts input while suggestions load', async ({ page }) => {
  await page.evaluate(() => window.resetQuickAssist({ getSuggestions: () => new Promise(() => {}) }))
  await open(page)
  const input = page.locator(`${popover} textarea`)
  await input.fill('手动问题')
  await input.press('Enter')
  await expect(page.locator('#chat')).toBeVisible()
  expect(await page.evaluate(() => window.qaRequests[0])).toMatchObject({
    query: '手动问题',
    prompt: '手动问题',
  })
})

test('async results append and deduplicate templates', async ({ page }) => {
  await page.evaluate(() =>
    window.resetQuickAssist({
      suggestions: [{ id: 'base', label: '基础任务', prompt: '基础问题' }],
      getSuggestions: async () => [
        { id: 'base', label: '不应替换', prompt: '重复任务' },
        { id: 'extra', label: '补充任务', prompt: '补充问题' },
      ],
    }),
  )
  await open(page)
  await expect(page.getByRole('button', { name: '基础任务', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '补充任务', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '不应替换', exact: true })).toHaveCount(0)
})

test('remote validation filters malformed and rejected items before merging with sanitized context', async ({
  page,
}) => {
  await page.evaluate(() => {
    const checked: string[] = []
    window.resetQuickAssist({
      suggestions: [{ id: 'static', label: '静态问题', prompt: '静态内容' }],
      sanitizeContext: (context) => ({ ...context, text: '脱敏文本' }),
      getSuggestions: () =>
        [
          null,
          { id: '', label: '无效标识', prompt: '问题' },
          { id: 'blank-label', label: '  ', prompt: '问题' },
          { id: 'blank-prompt', label: '空问题', prompt: '\n' },
          { id: 'missing', label: '缺少问题' },
          { id: 'rejected', label: '业务拒绝', prompt: '不相关内容' },
          { id: 'accepted', label: '有效推荐', prompt: '关于脱敏文本的问题' },
        ] as Suggestion[],
      validateSuggestion: (suggestion, context) => {
        checked.push(suggestion.id)
        document.documentElement.dataset.validatedIds = JSON.stringify(checked)
        const accepted = context.text === '脱敏文本' && suggestion.prompt.includes(context.text)
        suggestion.label = '校验不应修改展示内容'
        return accepted
      },
      mergeSuggestions: (base, incoming) => {
        if (incoming.length !== 1 || incoming[0].id !== 'accepted') throw new Error('merge received invalid items')
        return [...incoming, ...base]
      },
    })
  })
  await open(page)
  await expect(page.getByRole('button', { name: '有效推荐', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '静态问题', exact: true })).toBeVisible()
  expect(await page.locator('html').getAttribute('data-validated-ids')).toBe('["rejected","accepted"]')
  expect(await page.evaluate(() => window.qaEvents.some((event) => event.type === 'error'))).toBe(false)
  await page.getByRole('button', { name: '有效推荐', exact: true }).click()
  expect(await page.evaluate(() => window.qaRequests[0].prompt)).toBe('关于脱敏文本的问题')
})

for (const failure of [
  'malformed',
  'rejected',
  'exception',
  'async-validator',
  'non-array',
  'invalid-merge',
] as const) {
  test(`remote validation ${failure} preserves static questions and reports an error`, async ({ page }) => {
    await page.evaluate((failure) => {
      window.resetQuickAssist({
        suggestions: [{ id: 'static', label: '静态问题', prompt: '静态内容' }],
        getSuggestions: () => {
          if (failure === 'non-array') return {} as Suggestion[]
          if (failure === 'malformed') return [{ id: 'bad', label: '', prompt: '问题' }]
          return [{ id: 'remote', label: '远程问题', prompt: '远程内容' }]
        },
        validateSuggestion: () => {
          if (failure === 'exception') throw new Error('业务校验失败')
          if (failure === 'async-validator') return Promise.resolve(true) as unknown as boolean
          return failure !== 'rejected'
        },
        mergeSuggestions: () => {
          document.documentElement.dataset.invalidMergeCalled = 'true'
          if (failure === 'invalid-merge') return [{ id: 'bad', label: '合并结果', prompt: ' ' }]
          throw new Error('must not merge failed recommendations')
        },
      })
    }, failure)
    await open(page)
    await expect
      .poll(() =>
        page.evaluate(() => window.qaEvents.some((event) => event.type === 'error' && event.stage === 'suggestions')),
      )
      .toBe(true)
    await expect(page.getByRole('button', { name: '静态问题', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: '远程问题', exact: true })).toHaveCount(0)
    expect(await page.locator('html').getAttribute('data-invalid-merge-called')).toBe(
      failure === 'invalid-merge' ? 'true' : null,
    )
    await page.getByRole('button', { name: '静态问题', exact: true }).click()
    expect(await page.evaluate(() => window.qaRequests[0].prompt)).toBe('静态内容')
  })
}

test('explicit empty remote results still merge without calling validation', async ({ page }) => {
  await page.evaluate(() =>
    window.resetQuickAssist({
      suggestions: [{ id: 'static', label: '静态问题', prompt: '静态内容' }],
      getSuggestions: () => [],
      validateSuggestion: () => {
        throw new Error('empty results must not be validated')
      },
      mergeSuggestions: (_base, incoming) => incoming,
    }),
  )
  await open(page)
  await expect(page.locator(`${popover} [data-state="empty"]`)).toBeVisible()
  await expect(page.getByRole('button', { name: '静态问题', exact: true })).toHaveCount(0)
  expect(await page.evaluate(() => window.qaEvents.some((event) => event.type === 'error'))).toBe(false)
})

test('remote-only all-invalid recommendations allow manual submission and validation can be updated', async ({
  page,
}) => {
  await page.evaluate(() =>
    window.resetQuickAssist({
      getSuggestions: () => [{ id: 'remote', label: '远程问题', prompt: '远程内容' }],
      validateSuggestion: () => false,
    }),
  )
  await open(page)
  await expect(page.locator(`${popover} [data-state="error"]`)).toBeVisible()
  await page.locator(`${popover} textarea`).fill('手动问题')
  await page.locator(`${popover} textarea`).press('Enter')
  expect(await page.evaluate(() => window.qaRequests[0].prompt)).toBe('手动问题')
  await page.evaluate(() => window.qa.updateOptions({ validateSuggestion: () => true }))
  await open(page)
  await expect(page.getByRole('button', { name: '远程问题', exact: true })).toBeVisible()
})

test('sanitize completes before provider and removes URL query and hash by default', async ({ page }) => {
  await page.evaluate(() => {
    history.replaceState({}, '', '?token=URL_SECRET#secret')
    window.resetQuickAssist({
      getContext: () => ({ token: 'SECRET' }),
      sanitizeContext: async (context) => ({ ...context, businessContext: { safe: true } }),
      getSuggestions: (context) => {
        if (JSON.stringify(context).includes('SECRET')) throw new Error('context leaked')
        return [{ id: 'safe', label: '安全任务', prompt: '安全问题' }]
      },
    })
  })
  await open(page)
  await page.getByRole('button', { name: '安全任务', exact: true }).click()
  const request = await page.evaluate(() => window.qaRequests[0])
  expect(request.context.businessContext).toEqual({ safe: true })
  expect(request.context.page?.url).not.toContain('token')
})

test('sanitized context is isolated from factories, providers, merge and prompt hooks', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.evaluate(() => {
    let sanitized: QuickAssistContext
    const assertSafe = (context: QuickAssistContext) => {
      if (
        context.text !== '竞价计费' ||
        context.selection?.text !== '竞价计费' ||
        (context.businessContext?.nested as { safe: boolean }).safe !== true ||
        (context.meta?.values as string[])[0] !== 'safe'
      ) {
        throw new Error('A previous hook mutated this context')
      }
    }
    const mutate = (context: QuickAssistContext) => {
      context.text = 'MUTATED'
      context.selection!.text = 'MUTATED'
      ;(context.businessContext!.nested as { safe: boolean }).safe = false
      ;(context.meta!.values as string[])[0] = 'MUTATED'
    }
    window.resetQuickAssist({
      sanitizeContext: (context) => {
        sanitized = { ...context, businessContext: { nested: { safe: true } }, meta: { values: ['safe'] } }
        return sanitized
      },
      suggestions: [
        {
          id: 'factory',
          getLabel: (context) => {
            assertSafe(context)
            mutate(context)
            return '隔离任务'
          },
          getPrompt: (context) => {
            assertSafe(context)
            mutate(context)
            return '隔离问题'
          },
        },
      ],
      getSuggestions: async (context) => {
        assertSafe(context)
        mutate(sanitized)
        // Keep a reference after the async provider finishes, too.
        window.resolveSuggestion = () => mutate(context)
        await Promise.resolve()
        return []
      },
      mergeSuggestions: (base, _incoming, context) => {
        assertSafe(context)
        mutate(context)
        return base
      },
      buildPrompt: ({ context }) => {
        assertSafe(context)
        mutate(context)
        return '独立 prompt'
      },
    })
  })
  await open(page)
  await expect(page.locator(`${popover} [data-state="loading"]`)).toHaveCount(0)
  await page.evaluate(() => window.resolveSuggestion())
  await page.locator(`${popover} textarea`).press('Enter')
  await expect(page.locator('#chat')).toBeVisible()
  const request = await page.evaluate(() => window.qaRequests[0])
  expect(request.context.text).toBe('竞价计费')
  expect(request.context.selection?.text).toBe('竞价计费')
  expect(request.context.businessContext).toEqual({ nested: { safe: true } })
  expect(request.context.meta).toEqual({ values: ['safe'] })
  expect(request.prompt).toBe('独立 prompt')
  expect(await page.evaluate(() => window.qaEvents.filter((event) => event.type === 'error'))).toEqual([])
  expect(errors).toEqual([])
})

for (const invalid of [
  'array',
  'empty',
  'null',
  'date',
  'source',
  'text',
  'selection',
  'page',
  'nearbyText',
  'businessContext',
  'meta',
  'uncloneable',
]) {
  test(`invalid sanitizer result (${invalid}) blocks providers and submission`, async ({ page }) => {
    await page.evaluate((invalid) => {
      window.resetQuickAssist({
        sanitizeContext: (context) => {
          const values: Record<string, unknown> = {
            array: [],
            empty: {},
            null: null,
            date: new Date(),
            source: { ...context, source: 1 },
            text: { ...context, text: null },
            selection: { ...context, selection: {} },
            page: { ...context, page: { url: 1 } },
            nearbyText: { ...context, nearbyText: [] },
            businessContext: { ...context, businessContext: [] },
            meta: { ...context, meta: new Date() },
            uncloneable: { ...context, meta: { fn() {} } },
          }
          return values[invalid] as QuickAssistContext
        },
        getSuggestions: () => {
          throw new Error('SHOULD_NOT_RUN')
        },
      })
    }, invalid)
    await open(page)
    await expect
      .poll(() =>
        page.evaluate(() => window.qaEvents.filter((event) => event.type === 'error').map((event) => event.stage)),
      )
      .toEqual(['sanitize'])
    await expect(page.locator(`${popover} .tr-quick-assist__submit`)).toBeDisabled()
    await page.locator(`${popover} textarea`).press('Enter')
    expect(await page.evaluate(() => window.qaRequests)).toEqual([])
  })
}

for (const stage of ['context', 'sanitize'] as const) {
  for (const kind of ['function', 'dom', 'proxy']) {
    test(`non-cloneable ${kind} reports actionable ${stage} error and blocks submission`, async ({ page }) => {
      await page.evaluate(
        ({ stage, kind }) => {
          const value =
            kind === 'function' ? () => undefined : kind === 'dom' ? document.createElement('div') : new Proxy({}, {})
          window.resetQuickAssist({
            getContext: () => ({ nested: { value } }),
            sanitizeContext: stage === 'sanitize' ? (context) => context : undefined,
            getSuggestions: () => {
              throw new Error('SHOULD_NOT_RUN')
            },
          })
        },
        { stage, kind },
      )
      await open(page)
      await expect
        .poll(() =>
          page.evaluate(() => window.qaEvents.filter((event) => event.type === 'error').map((event) => event.stage)),
        )
        .toEqual([stage])
      const messages = await page.evaluate(() =>
        window.qaEvents.filter((event) => event.type === 'error').map((event) => event.error.message),
      )
      expect(messages).toHaveLength(1)
      expect(messages[0]).toContain('QuickAssistContext must contain only structured-cloneable data')
      expect(messages[0]).toContain('no functions, DOM nodes or reactive proxies')
      expect(messages[0]).toContain('DataCloneError')
      await expect(page.locator(`${popover} .tr-quick-assist__submit`)).toBeDisabled()
      await page.locator(`${popover} textarea`).press('Enter')
      expect(await page.evaluate(() => window.qaRequests.length)).toBe(0)
    })
  }
}

test('shared-memory context is rejected across views, collections, cycles and realms', async ({ page }) => {
  await page.route('**/quick-assist/index.html', async (route) => {
    const response = await route.fetch()
    await route.fulfill({
      response,
      headers: {
        ...response.headers(),
        'cross-origin-opener-policy': 'same-origin',
        'cross-origin-embedder-policy': 'require-corp',
      },
    })
  })
  await page.goto('/quick-assist/index.html')
  await page.waitForFunction(() => typeof window.resetQuickAssist === 'function')
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true)
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  for (const kind of [
    'buffer',
    'typed-array',
    'data-view',
    'map-key',
    'map-value',
    'set',
    'array',
    'cycle',
    'error-cause',
    'iframe',
    'wasm-memory',
  ]) {
    await page.evaluate((kind) => {
      const buffer = new SharedArrayBuffer(1)
      const bytes = new Uint8Array(buffer)
      let data: unknown = buffer
      if (kind === 'typed-array') data = bytes
      if (kind === 'data-view') data = new DataView(buffer)
      if (kind === 'map-key') data = new Map([[buffer, 'value']])
      if (kind === 'map-value') data = new Map([['key', bytes]])
      if (kind === 'set') data = new Set([bytes])
      if (kind === 'array') data = [{ nested: bytes }]
      if (kind === 'cycle') {
        const cycle = new Map<unknown, unknown>()
        cycle.set('self', cycle)
        cycle.set('nested', new Set([bytes]))
        data = cycle
      }
      if (kind === 'error-cause') data = new Error('nested buffer', { cause: bytes })
      if (kind === 'wasm-memory') data = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true })
      if (kind === 'iframe') {
        const iframe = document.createElement('iframe')
        document.body.append(iframe)
        const view = iframe.contentWindow as Window & typeof globalThis
        data = new view.Map([['nested', new view.Uint8Array(new view.SharedArrayBuffer(1))]])
        iframe.remove()
      }
      window.resetQuickAssist({
        sanitizeContext: (context) => ({ ...context, businessContext: { data } }),
        getSuggestions: () => {
          throw new Error('SHOULD_NOT_RUN')
        },
      })
    }, kind)
    await open(page)
    await expect
      .poll(() =>
        page.evaluate(() => window.qaEvents.filter((event) => event.type === 'error').map((event) => event.stage)),
      )
      .toEqual(['sanitize'])
    expect(
      await page.evaluate(() =>
        window.qaEvents.filter((event) => event.type === 'error').map((event) => event.error.message),
      ),
    ).toEqual(['QuickAssistContext must not contain SharedArrayBuffer or views of shared memory'])
    await expect(page.locator(`${popover} .tr-quick-assist__submit`)).toBeDisabled()
    await page.locator(`${popover} textarea`).press('Enter')
    expect(await page.evaluate(() => window.qaRequests.length)).toBe(0)
  }
  expect(pageErrors).toEqual([])
})

test('ordinary buffers and circular collections remain isolated and submit successfully', async ({ page }) => {
  await page.evaluate(() => {
    const cycle = new Map<string, unknown>()
    cycle.set('self', cycle)
    cycle.set('values', new Set(['safe']))
    window.resetQuickAssist({
      adapter: {
        submit: (request) => {
          window.qaRequests.push(request)
        },
      },
      sanitizeContext: (context) => ({
        ...context,
        businessContext: { bytes: new Uint8Array(new ArrayBuffer(1)), cycle },
      }),
      getSuggestions: (context) => {
        const business = context.businessContext!
        ;(business.bytes as Uint8Array)[0] = 42
        const values = (business.cycle as Map<string, unknown>).get('values') as Set<string>
        values.add('changed')
        return []
      },
    })
  })
  await open(page)
  await expect(page.locator(`${popover} [data-state="loading"]`)).toHaveCount(0)
  await page.locator(`${popover} textarea`).press('Enter')
  await expect.poll(() => page.evaluate(() => window.qaRequests.length)).toBe(1)
  expect(
    await page.evaluate(() => {
      const business = window.qaRequests[0].context.businessContext!
      const cycle = business.cycle as Map<string, unknown>
      return {
        byte: (business.bytes as Uint8Array)[0],
        circular: cycle.get('self') === cycle,
        values: [...(cycle.get('values') as Set<string>)],
      }
    }),
  ).toEqual({ byte: 0, circular: true, values: ['safe'] })
  expect(await page.evaluate(() => window.qaEvents.filter((event) => event.type === 'error'))).toEqual([])
})

test('sanitizer may remove every optional context field', async ({ page }) => {
  await page.evaluate(() => window.resetQuickAssist({ sanitizeContext: () => ({ source: 'safe', text: 'safe' }) }))
  await open(page)
  await page.locator(`${popover} textarea`).press('Enter')
  await expect(page.locator('#chat')).toBeVisible()
  expect(await page.evaluate(() => window.qaRequests[0].context)).toEqual({ source: 'safe', text: 'safe' })
})

test('throwing suggestion attributes report callback errors and preserve manual submission', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.evaluate(() =>
    window.resetQuickAssist({
      attrs: {
        suggestion: () => {
          throw new Error('attrs boom')
        },
      },
    }),
  )
  await open(page)
  await expect(page.locator(`${popover} .tr-quick-assist__suggestion`)).toHaveCount(2)
  await expect(page.locator(`${popover} .tr-quick-assist__submit`)).toBeEnabled()
  const events = await page.evaluate(() =>
    window.qaEvents
      .filter((event) => event.type === 'error')
      .map((event) => ({ stage: event.stage, sessionId: event.sessionId, message: event.error.message })),
  )
  expect(events).toHaveLength(2)
  for (const event of events) expect(event).toEqual({ stage: 'callback', sessionId: 1, message: 'attrs boom' })
  await page.locator(`${popover} textarea`).fill('继续手动提问')
  await page.locator(`${popover} .tr-quick-assist__submit`).click()
  await expect(page.locator('#chat')).toBeVisible()
  expect(await page.evaluate(() => window.qaRequests[0].prompt)).toBe('继续手动提问')
  expect(errors).toEqual([])
})

