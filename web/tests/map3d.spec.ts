import { expect, test } from '@playwright/test'

// The illustrated map (design.md §6.1, notes N37): the 3D toggle switches between the oblique
// view with relief and houses and the flat one, and the choice is kept.

test('the 3D toggle switches the view and is kept after a reload', async ({ page }) => {
  if (!process.env.BASE_URL) {
    await page.route('**/api/health', (route) =>
      route.fulfill({ json: { status: 'ok', version: '0.0.0', build_sha: 'fixture' } }),
    )
  }
  await page.goto('/')
  await expect(page.locator('.maplibregl-canvas')).toBeVisible()
  const toggle = page.getByRole('button', { name: '3D', exact: true })
  await expect(toggle).toBeVisible()
  const before = await toggle.getAttribute('aria-pressed')
  await toggle.click()
  const after = before === 'true' ? 'false' : 'true'
  await expect(toggle).toHaveAttribute('aria-pressed', after)
  await page.reload()
  await expect(page.getByRole('button', { name: '3D', exact: true })).toHaveAttribute('aria-pressed', after)
})

test('the illustrated basemap is served from our own origin', async ({ page }) => {
  if (!process.env.BASE_URL) {
    await page.route('**/api/health', (route) =>
      route.fulfill({ json: { status: 'ok', version: '0.0.0', build_sha: 'fixture' } }),
    )
  }
  const requests: string[] = []
  page.on('request', (r) => requests.push(r.url()))
  await page.addInitScript(() => localStorage.setItem('reach.v1.view', '3d')) // houses load in 3D
  const houses = page.waitForResponse((r) => r.url().includes('/basemap/illustrated/buildings.json'))
  await page.goto('/')
  await expect(page.locator('.maplibregl-canvas')).toBeVisible()
  expect((await houses).ok()).toBe(true)
  // tiles, terrain and houses: only our own origin (D5); the map's own blob:/data: URLs aside
  const origin = new URL(page.url()).origin
  const foreign = requests.filter((u) => /^https?:/.test(u) && new URL(u).origin !== origin)
  expect(foreign).toEqual([])
})
