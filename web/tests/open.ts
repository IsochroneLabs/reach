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
 * The app starts on the map alone (N33). Most tests are about the columns' content, so this
 * `test` unfolds them after every `goto` and `reload`; panels.spec.ts uses the plain one.
 */
export const test = base.extend({
  page: async ({ page }, use) => {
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
