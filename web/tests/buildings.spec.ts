import type { Page } from '@playwright/test'
import { expect, test } from './open'

// University buildings (N35): the programme's teaching buildings are drawn in ink; a click on any
// university building shows its card with name, address, share of campus time and institutes.

/** a point of the map whose pointer is the hand while the grid is hidden: a university building */
async function findBuilding(page: Page) {
  const map = (await page.locator('.col-map canvas').boundingBox())!
  for (let y = map.y + 40; y < map.y + map.height - 40; y += 9) {
    for (let x = map.x + 40; x < map.x + map.width - 60; x += 9) {
      await page.mouse.move(x, y)
      const cursor = await page.evaluate('getComputedStyle(document.querySelector(".col-map canvas")).cursor')
      if (cursor === 'pointer') return { x, y }
    }
  }
  throw new Error('no university building on the map')
}

test('a click on a university building shows which building it is', async ({ page, isMobile }) => {
  test.skip(!!isMobile, 'the bottom sheet covers most of the map')
  if (!process.env.BASE_URL) {
    await page.route('**/api/health', (route) =>
      route.fulfill({ json: { status: 'ok', version: '0.0.0', build_sha: 'fixture' } }),
    )
  }
  await page.setViewportSize({ width: 1400, height: 900 })
  await page.goto('/')
  // the open WG hides the grid; zoom in on the old town and the valley campus
  await expect(page.getByTestId('listing-detail')).toBeVisible()
  await page.getByRole('button', { name: 'Zoom in' }).click()
  // the zoom must have ended, or the building found moves away before the click (under load)
  await page.waitForFunction(() => {
    const m = (globalThis as unknown as { __reachMap?: { isMoving(): boolean } }).__reachMap
    return !!m && !m.isMoving()
  })
  const card = page.getByTestId('building-card')
  await expect(async () => {
    const point = await findBuilding(page)
    await page.mouse.click(point.x, point.y)
    await expect(card).toBeVisible({ timeout: 5000 })
  }).toPass({ timeout: 45_000 })
  await expect(card.locator('.poi-card-title')).not.toBeEmpty()
  // the WG detail stays open: the click was the building's, not a cell's
  await expect(page.getByTestId('listing-detail')).toBeVisible()
  await page.getByRole('button', { name: 'Close' }).last().click()
  await expect(card).toHaveCount(0)
})
