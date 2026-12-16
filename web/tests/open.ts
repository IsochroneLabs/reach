import { expect, test as base, type Page } from '@playwright/test'

export { expect }

/** Unfold every folded side column (desktop; phones have none). */
export async function openPanels(page: Page) {
  await page.locator('.layout').waitFor()
  // phones start on the profile tab (N51); most tests are about the results
  const results = page.getByRole('tab', { name: 'Results' })
  if (await results.isVisible()) await results.click()
  const folded = page.locator('.panel-fold[aria-expanded="false"]')
  // a click changes the set, so always take the first still-folded one
  for (let n = await folded.count(); n > 0; n--) await folded.first().click()
}

/** A WG opens on a click only (N51): open the first card of the list, on phones via the results tab. */
export async function openFirstListing(page: Page) {
  const tab = page.getByRole('tab', { name: 'Results' })
  if (await tab.isVisible()) await tab.click()
  await page.locator('.listing-card').first().click()
  await expect(page.getByTestId('listing-detail')).toBeVisible()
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
      // the intro (intro.spec.ts) would cover the app: mark it as seen
      if (!sessionStorage.getItem('reach.v1.intro')) sessionStorage.setItem('reach.v1.intro', '1')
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
