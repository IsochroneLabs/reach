import { expect, test } from '@playwright/test'
import { MAP_3D_BEARING } from '../src/settings'
import { mapLoaded } from './open'

// The illustrated map (design.md §6.1, notes N37): the 3D toggle switches between the oblique
// view with relief and houses and the flat one, and the choice is kept; 3D turns and tilts.

test('2D | 3D switches the view, is kept after a reload, and 3D turns and tilts', async ({ page }) => {
  // terrain and houses on software WebGL: the slow budget
  test.slow()
  if (!process.env.BASE_URL) {
    await page.route('**/api/health', (route) =>
      route.fulfill({ json: { status: 'ok', version: '0.0.0', build_sha: 'fixture' } }),
    )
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
  // 2D: flat and north up, no turn and tilt buttons
  await expect(page.getByTestId('camera-control')).toBeHidden()
  await three.click()
  await expect(three).toHaveAttribute('aria-pressed', 'true')
  await expect(flat).toHaveAttribute('aria-pressed', 'false')
  // 3D: the turn button turns the map by 45°
  const camera = page.getByTestId('camera-control')
  await expect(camera).toBeVisible()
  type M = { getBearing(): number; getPitch(): number; isMoving(): boolean; once(e: string, f: () => void): void }
  // the camera once its animation has ended (tiles may still load)
  const cam = () =>
    page.evaluate(
      () =>
        new Promise<{ bearing: number; pitch: number }>((res) => {
          const m = (globalThis as unknown as { __reachMap: M }).__reachMap
          const read = () => res({ bearing: Math.round(m.getBearing()), pitch: Math.round(m.getPitch()) })
          if (m.isMoving()) {
            m.once('moveend', read)
            setTimeout(read, 5000)
          }
          else read()
        }),
    )
  // the buttons show at once; the map behind them may still load
  await mapLoaded(page)
  // the turn counts from the bearing at the click: first let the switch to 3D reach its bearing
  // (on a slow runner the ease may still run when cam() gives up waiting for its end)
  const bearing = () =>
    page.evaluate(() => Math.round((globalThis as unknown as { __reachMap: M }).__reachMap.getBearing()))
  await expect.poll(bearing, { timeout: 30_000 }).toBe(MAP_3D_BEARING)
  await camera.getByRole('button', { name: 'Turn right' }).click()
  await expect.poll(bearing, { timeout: 30_000 }).toBe(MAP_3D_BEARING + 45)
  // the tilt counts from where the camera is now (on a slow runner the 3D switch may still ease);
  // read the pitch directly: without a GPU the map may report "moving" for a long time
  const mid = await cam()
  await camera.getByRole('button', { name: 'Tilt towards the horizon' }).click()
  const pitch = () =>
    page.evaluate(() => Math.round((globalThis as unknown as { __reachMap: M }).__reachMap.getPitch()))
  await expect.poll(pitch, { timeout: 30_000 }).toBe(Math.min(85, mid.pitch + 15))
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
