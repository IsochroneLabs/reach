import { expect, mapLoaded, test } from './open'

// WG search (N34): filters like WG-Gesucht, all facts of the open WG, POI choice, avoided places,
// WG cards on the map. Desktop: phones show the same content in the bottom sheet.

test.beforeEach(async ({ page, isMobile }) => {
  test.skip(!!isMobile, 'the bottom sheet covers the map; same components on desktop')
  if (!process.env.BASE_URL) {
    await page.route('**/api/health', (route) =>
      route.fulfill({ json: { status: 'ok', version: '0.0.0', build_sha: 'fixture' } }),
    )
  }
  await page.setViewportSize({ width: 1400, height: 900 })
  await page.goto('/')
  await expect(page.getByTestId('listing-detail')).toBeVisible()
})

test('the open WG shows every fact of the ad', async ({ page }) => {
  const detail = page.getByTestId('listing-detail')
  for (const label of ['Rent (warm)', 'Rent (cold)', 'Deposit', 'Size', 'Available from', 'Available until', 'Address']) {
    await expect(detail.locator('dt', { hasText: label }).first()).toBeVisible()
  }
  await expect(detail.locator('.listing-features li').first()).toBeVisible()
  await expect(detail.getByText('From the ad')).toBeVisible()
  await expect(detail.getByRole('link', { name: /Open the ad on WG-Gesucht/ })).toBeVisible()
})

test('a walk or bike trip of the open WG shows its elevation profile', async ({ page }) => {
  const profile = page.getByTestId('listing-detail').getByTestId('route-profile').first()
  await expect(profile).toBeVisible({ timeout: 15_000 })
  // climb, descent and steepest stretch, from our own terrain tiles
  await expect(profile).toContainText(/↑ \d+ m · ↓ \d+ m · steepest \d+ %/)
  await expect(profile.getByRole('img')).toHaveAttribute('aria-label', /Elevation profile, [\d.]+ km/)
})

test('filters thin out the list and the map, and are kept', async ({ page }) => {
  const count = page.locator('.listing-count')
  await expect(count).toHaveText('4 of 4 listings')
  const markers = page.locator('.listing-marker')
  await mapLoaded(page) // the list shows before the map; its pins come with the map's load
  await expect(markers).toHaveCount(4)
  await page.getByText('Filter', { exact: true }).click()
  await page.getByTestId('listing-filters').getByRole('button', { name: 'Flat', exact: true }).click()
  await expect(count).toHaveText('1 of 4 listings')
  await expect(page.getByText('Filter · 1 set')).toBeVisible()
  // the open WG stays on the map even if it does not pass
  await expect.poll(() => markers.count()).toBeLessThanOrEqual(2)
  await page.getByRole('button', { name: 'Reset filters' }).click()
  await expect(count).toHaveText('4 of 4 listings')
  await page.getByLabel('Rent up to (€)').fill('700')
  await expect(count).toHaveText('2 of 4 listings')
  await page.reload()
  await expect(page.locator('.listing-count')).toHaveText('2 of 4 listings') // kept in this browser
  await page.getByLabel('Sort').selectOption('rent')
  const rents = await page.locator('.listing-card .listing-meta .num').first().innerText()
  expect(rents).toMatch(/€/)
})

test('a supermarket can be swapped for another or avoided, and counted again', async ({ page }) => {
  const detail = page.getByTestId('listing-detail')
  const row = detail.locator('.listing-trips tr', { hasText: 'Supermarket' }).first()
  await expect(row).toBeVisible()
  const before = await row.locator('th').innerText()
  await row.getByRole('button', { name: /Choose another place for Supermarket/ }).click()
  const options = detail.locator('.trip-options .trip-option')
  await expect(options).toHaveCount(3)
  await options.nth(2).click()
  await expect(detail.locator('.listing-trips tr', { hasText: 'Supermarket' }).first().locator('th')).not.toHaveText(before)

  // avoid the chosen one: it leaves the trips and shows up in the profile
  await detail.locator('.listing-trips tr', { hasText: 'Supermarket' }).first().getByRole('button', { name: /Choose another/ }).click()
  await detail.getByRole('button', { name: 'Avoid this place' }).click()
  await expect(page.getByText(/is avoided/)).toBeVisible()
  const avoided = page.getByTestId('avoided-places')
  await expect(avoided).toBeVisible()
  await expect(avoided.locator('li')).toHaveCount(1)
  await avoided.getByRole('button', { name: 'Count again' }).click()
  await expect(avoided).toHaveCount(0)
})

test('the pinned POI card offers the other places and avoiding', async ({ page }) => {
  const poi = page.locator('.poi-marker').filter({ hasText: 'Supermarket' }).first()
  await expect(poi).toBeVisible({ timeout: process.env.CI ? 45_000 : 15_000 })
  await poi.click()
  const card = page.locator('.poi-popup.is-pinned')
  await card.getByRole('button', { name: 'Choose another' }).click()
  const choices = card.locator('.poi-card-choices .trip-option')
  await expect(choices).toHaveCount(3)
  const second = (await choices.nth(1).innerText()).split(' · ')[0]
  await choices.nth(1).click()
  await expect(card.locator('.poi-card-title')).toContainText(second) // same card, new place
})

test('hovering a WG square shows its card', async ({ page }) => {
  await page.getByRole('button', { name: 'Zoom out' }).click()
  await page.getByRole('button', { name: 'Zoom out' }).click()
  const card = page.locator('.listing-card-map')
  // the open WG zooms the map to its routes when they arrive, which can undo the zoom out above:
  // on every try take a square inside the map whose centre is on top, else zoom out once more
  await expect(async () => {
    // a string, like the other page.evaluate calls: the test tsconfig has no DOM types
    const index = await page.evaluate<number>(`(() => {
      const map = document.querySelector('.col-map').getBoundingClientRect()
      const squares = [...document.querySelectorAll('.listing-marker:not(.is-selected)')]
      return squares.findIndex((el) => {
        const b = el.getBoundingClientRect()
        const x = b.x + b.width / 2
        const y = b.y + b.height / 2
        const inside = x > map.x + 20 && x < map.right - 60 && y > map.y + 20 && y < map.bottom - 20
        return inside && el.contains(document.elementFromPoint(x, y))
      })
    })()`)
    if (index < 0) await page.getByRole('button', { name: 'Zoom out' }).click()
    expect(index, 'a WG square inside the map, not covered').toBeGreaterThanOrEqual(0)
    await page.locator('.listing-marker:not(.is-selected)').nth(index).hover({ timeout: 1000 })
    await expect(card).toContainText('€', { timeout: 1000 })
    await expect(card).toContainText('Click for all details', { timeout: 1000 })
    // 20 s: the illustrated map (relief shading, watercolour patterns) draws slower in the
    // software GL of headless runs, and each zoom out above waits for a redraw; CI: 45 s, the map's
    // 'load' alone took more than 20 s there with two browsers on the runner
  }).toPass({ timeout: process.env.CI ? 45_000 : 20_000 })
})

test('opening a WG from the map keeps the page in place', async ({ page }) => {
  await page.locator('.listing-marker:not(.is-selected)').first().dispatchEvent('click')
  await page.waitForTimeout(800)
  expect(await page.evaluate('window.scrollY')).toBe(0)
  await expect(page.locator('.app-header')).toBeInViewport()
})
