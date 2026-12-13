import { test as base, type Page } from '@playwright/test'

export { expect } from '@playwright/test'

/** Unfold every folded side column (desktop; phones have none). */
export async function openPanels(page: Page) {
  await page.locator('.layout').waitFor()
  const folded = page.locator('.panel-fold[aria-expanded="false"]')
  // a click changes the set, so always take the first still-folded one
  for (let n = await folded.count(); n > 0; n--) await folded.first().click()
}

/**
 * Wait for the map's `load` event (the sample build exposes the map then). The WG pins, routes and
 * place pins only come after it; in CI the map draws on software WebGL next to another browser and
 * this can take a minute.
 */
export async function mapLoaded(page: Page, timeout = 90_000) {
  await page.waitForFunction(() => !!(globalThis as unknown as { __reachMap?: unknown }).__reachMap, null, { timeout })
}

/** Names of the place pins on the map (N42), read from the map the sample build exposes. */
export async function placeNames(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    type Source = { getData(): Promise<{ features: { properties?: { name?: string } }[] }> }
    const m = (globalThis as unknown as { __reachMap?: { getSource(id: string): unknown } }).__reachMap
    const source = m?.getSource('places') as Source | undefined
    if (!source) return []
    const data = await source.getData()
    return data.features.map((f) => String(f.properties?.name ?? ''))
  })
}

/**
 * The app starts on the map alone (N33). Most tests are about the columns' content, so this
 * `test` unfolds them after every `goto` and `reload` and starts the map flat; panels.spec.ts
 * and map3d.spec.ts use the plain one.
 */
export const test = base.extend({
  page: async ({ page }, use) => {
    // these tests click fixed points of the map: start the illustrated map flat, seen from above
    // (map3d.spec.ts covers the 3D view); a choice made during the test is kept
    await page.addInitScript(() => {
      if (!localStorage.getItem('reach.v1.view')) localStorage.setItem('reach.v1.view', 'flat')
    })
    const goto = page.goto.bind(page)
    const reload = page.reload.bind(page)
    page.goto = async (...args: Parameters<Page['goto']>) => {
      const res = await goto(...args)
      await openPanels(page)
      return res
    }
    page.reload = async (...args: Parameters<Page['reload']>) => {
      const res = await reload(...args)
      await openPanels(page)
      return res
    }
    await use(page)
  },
})
