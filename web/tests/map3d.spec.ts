import { expect, test } from '@playwright/test'

import { MAP_3D_BEARING, MAP_3D_PITCH } from '../src/settings'

// The illustrated map (design.md §6.1, notes N37): the 3D toggle switches between the oblique
// view with relief and houses and the flat one, and the choice is kept; 3D turns and tilts.

test('2D | 3D switches the view, is kept after a reload, and 3D turns and tilts', async ({ page }) => {
  // terrain and houses on software WebGL: the slow budget
  test.slow()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  if (!process.env.BASE_URL) {
    await page.route('**/api/health', (route) =>
      route.fulfill({ json: { status: 'ok', version: '0.0.0', build_sha: 'fixture' } }),
    )
    // Exercise the illustrated map here. lgl3d.spec.ts covers the separate LGL scene.
    await page.route('**/lgl3d/manifest.json', (route) => route.fulfill({ status: 404 }))
  }
  // start flat, once: the reload below must keep the student's choice
  await page.addInitScript(() => {
    if (sessionStorage.getItem('started')) return
    sessionStorage.setItem('started', '1')
    localStorage.setItem('reach.v1.view', 'flat')
  })
  await page.goto('/')
  await expect(page.locator('.maplibregl-canvas')).toBeVisible()
  const flat = page.getByRole('button', { name: '2D', exact: true })
  const three = page.getByRole('button', { name: '3D', exact: true })
  await expect(flat).toHaveAttribute('aria-pressed', 'true')
  const camera = page.getByTestId('camera-control')
  await expect(camera).toBeHidden()

  type M = { getBearing(): number; getPitch(): number; jumpTo(options: { zoom: number }): void }
  const position = () => page.evaluate(() => {
    const m = (globalThis as unknown as { __reachMap?: M }).__reachMap
    return m ? { bearing: Math.round(m.getBearing()), pitch: Math.round(m.getPitch()) } : null
  })
  // Wait for the flat map before switching views, and frame a small area before drawing terrain.
  await expect.poll(position, { timeout: 60_000 }).toEqual({ bearing: 0, pitch: 0 })
  await page.evaluate(() => {
    const m = (globalThis as unknown as { __reachMap: M }).__reachMap
    m.jumpTo({ zoom: 16 })
  })
  await three.click()
  await expect(three).toHaveAttribute('aria-pressed', 'true')
  await expect(flat).toHaveAttribute('aria-pressed', 'false')
  await expect(camera).toBeVisible()
  await expect.poll(position).toEqual({ bearing: MAP_3D_BEARING, pitch: MAP_3D_PITCH })

  const turned = { bearing: MAP_3D_BEARING + 45, pitch: MAP_3D_PITCH }
  await camera.getByRole('button', { name: 'Turn right' }).click()
  await expect.poll(position).toEqual(turned)
  await camera.getByRole('button', { name: 'Tilt towards the horizon' }).click()
  await expect.poll(position).toEqual({ ...turned, pitch: Math.min(85, MAP_3D_PITCH + 15) })
  await page.reload()
  await expect(page.getByRole('button', { name: '3D', exact: true })).toHaveAttribute('aria-pressed', 'true')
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
