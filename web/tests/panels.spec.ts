import { expect, test } from '@playwright/test'

// Both side columns fold away; the results column can be dragged wider (N30). Desktop only: phones
// use the bottom sheet.

test.beforeEach(async ({ page, isMobile }) => {
  test.skip(!!isMobile, 'phones have the bottom sheet, no side columns')
  if (!process.env.BASE_URL) {
    await page.route('**/api/health', (route) =>
      route.fulfill({ json: { status: 'ok', version: '0.0.0', build_sha: 'fixture' } }),
    )
  }
  await page.setViewportSize({ width: 1400, height: 900 })
  // the WG and POI markers are clicked where the flat map shows them (map3d.spec.ts covers 3D)
  await page.addInitScript(() => localStorage.setItem('reach.v1.view', 'flat'))
  await page.goto('/')
})

/** the tests below start with both columns open: unfold whichever is folded */
async function unfold(page: import('@playwright/test').Page) {
  for (const name of ['Show profile', 'Show results']) {
    const button = page.getByRole('button', { name })
    if (await button.count()) await button.click()
  }
}

test('the app starts with the profile and the best areas, the columns fold away and come back', async ({ page }) => {
  const map = page.locator('.col-map')
  // a new student has no programme yet: the profile is open, next to the results (N51)
  await expect(page.getByTestId('profile-panel')).toBeVisible()
  await expect(page.locator('#results')).toBeVisible()
  await page.getByRole('button', { name: 'Hide profile' }).click()
  await page.getByRole('button', { name: 'Hide results' }).click()
  await expect(page.getByTestId('profile-panel')).toBeHidden()
  await expect(page.locator('#results')).toBeHidden()
  await expect.poll(async () => Math.round((await map.boundingBox())!.width)).toBe(1400)
  await page.getByRole('button', { name: 'Show profile' }).click()
  await page.getByRole('button', { name: 'Show results' }).click()
  await expect(page.getByTestId('profile-panel')).toBeVisible()
  await expect(page.locator('#results')).toBeVisible()
})

test('every WG is on the map; a click opens its detail in the results column', async ({ page }) => {
  const markers = page.locator('.listing-marker')
  // the markers come with the map's 'load', which waits for the whole illustrated style: in the
  // software GL of CI, with a second browser on the runner, that can take longer than 15 s
  await expect.poll(() => markers.count(), { timeout: process.env.CI ? 45_000 : 15_000 }).toBeGreaterThan(2) // every sample WG with a point
  const n = await markers.count()
  await expect(page.locator('.listing-marker.is-selected')).toHaveCount(0) // nothing opens by itself
  await markers.nth(n - 1).click()
  await expect(page.locator('#results')).toBeVisible()
  await expect(page.getByTestId('listing-detail')).toBeVisible()
  await expect(page.locator('.listing-marker.is-selected')).toHaveCount(1)
  await expect(markers).toHaveCount(n) // the others stay on the map
})

test('the POI card shows photo, rating and opening hours, not the trip time', async ({ page }) => {
  await page.locator('.listing-marker').first().click()
  await expect(page.getByTestId('listing-detail')).toBeVisible()
  const poi = page.locator('.poi-marker').filter({ hasText: /Supermarket|REWE|Edeka|Aldi|Lidl/ }).first()
  await poi.hover()
  const card = page.locator('.poi-card')
  await expect(card).toBeVisible()
  await expect(card.locator('.poi-card-photo')).toBeVisible()
  await expect(card.locator('.poi-card-rating')).toContainText('4.2 of 5 (118 reviews)')
  await expect(card.locator('.poi-card-hours li')).toHaveText(['Mo–Sa 07:00–22:00', 'Su, public holidays closed'])
  await expect(card).toContainText('Open at your trip time')
  await expect(card).not.toContainText(/leave at|arrive by/)
})

test('the results column can be made wider', async ({ page }) => {
  await unfold(page)
  const results = page.locator('#results')
  const before = (await results.boundingBox())!.width
  const handle = page.getByRole('separator', { name: /resize the results/ })
  const box = (await handle.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + 200)
  await page.mouse.down()
  await page.mouse.move(box.x - 300, box.y + 200, { steps: 5 })
  await page.mouse.up()
  await expect.poll(async () => (await results.boundingBox())!.width).toBeGreaterThan(before + 250)
  await handle.focus()
  await page.keyboard.press('Home') // default width again
  await expect.poll(async () => Math.round((await results.boundingBox())!.width)).toBeLessThan(before + 5)
})

test('the map fills the space of every folded column, each column unfolds on its own', async ({ page }) => {
  const map = page.locator('.col-map')
  const width = async () => Math.round((await map.boundingBox())!.width)
  const results = page.locator('#results')
  const rw = async () => Math.round((await results.boundingBox())!.width)
  const full = 1400
  await unfold(page)
  await page.getByRole('button', { name: 'Hide profile' }).click()
  await expect.poll(width).toBeGreaterThan(full - (await rw()) - 5) // left folded: map takes its place
  const box = (await map.boundingBox())!
  expect(Math.round(box.x)).toBe(0)
  await page.getByRole('button', { name: 'Hide results' }).click()
  await expect.poll(width).toBe(full) // both folded: only the map
  await page.getByRole('button', { name: 'Show profile' }).click() // left alone comes back
  await expect(page.getByTestId('profile-panel')).toBeVisible()
  await expect(results).toBeHidden()
  await expect.poll(width).toBe(full - 360)
  expect(Math.round((await map.boundingBox())!.x)).toBe(360)
})

test('medium screens: the same tab opens the profile as a drawer', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 800 })
  await page.reload()
  await expect(page.getByTestId('profile-panel')).toBeVisible() // open until a programme is chosen
  await page.getByRole('button', { name: 'Hide profile' }).click()
  await expect(page.getByTestId('profile-panel')).toBeHidden()
  await page.getByRole('button', { name: 'Show profile' }).click()
  await expect(page.getByTestId('profile-panel')).toBeVisible()
})
