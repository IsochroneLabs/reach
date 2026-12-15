import { expect, openFirstListing, test } from './open'

// Place pins (N42): every place of the student's types and categories, with its type's symbol,
// from the district zoom on; hover shows the place card, a click pins it. Desktop only: on phones
// the sheet covers most of the map, the pins are the same.

type MapWindow = { __reachMap?: import('maplibre-gl').Map }

test.beforeEach(async ({ page, isMobile }) => {
  test.skip(!!isMobile, 'same layer on phones; pointer tests on desktop')
  if (!process.env.BASE_URL) {
    await page.route('**/api/health', (route) =>
      route.fulfill({ json: { status: 'ok', version: '0.0.0', build_sha: 'fixture' } }),
    )
  }
  await page.goto('/')
  await page.waitForFunction(() => !!(globalThis as unknown as MapWindow).__reachMap?.getLayer('places'))
})

/** Zoom the map and return the screen point of the first rendered supermarket pin, if any. */
async function groceryPin(page: import('@playwright/test').Page, zoom: number) {
  return page.evaluate(async (z) => {
    const m = (globalThis as unknown as MapWindow).__reachMap!
    m.jumpTo({ zoom: z, center: [9.0565, 48.5108] })
    await new Promise<void>((r) => m.once('idle', () => r()))
    const f = m.queryRenderedFeatures({ layers: ['places'] }).find((x) => x.properties?.icon === 'grocery')
    if (!f) return null
    const p = m.project((f.geometry as unknown as { coordinates: [number, number] }).coordinates)
    const r = m.getCanvas().getBoundingClientRect()
    return { x: r.x + p.x, y: r.y + p.y }
  }, zoom)
}

test('supermarkets are pins from the district zoom; hover shows the card, a click pins it', async ({ page }) => {
  expect(await groceryPin(page, 12)).toBeNull() // zoomed out: only the WGs
  const pin = await groceryPin(page, 14.5)
  expect(pin).not.toBeNull()
  await page.mouse.move(pin!.x, pin!.y)
  const card = page.locator('.poi-popup')
  await expect(card).toContainText('Supermarket')
  await expect(card).toContainText('Beispielstraße 1, 72074 Tübingen')
  await expect(card).toContainText('4.2 of 5 (118 reviews)')
  await expect(card.locator('.poi-card-photo')).toBeVisible()
  await page.mouse.click(pin!.x, pin!.y)
  await page.mouse.move(5, 300)
  await expect(card.getByRole('button', { name: 'Close' })).toBeVisible() // pinned
})

test('a card at the bottom and the top edge stays inside the map', async ({ page }) => {
  await openFirstListing(page) // the map looks at a WG, where the places are
  expect(await groceryPin(page, 14.5)).not.toBeNull()
  const canvas = (await page.locator('.map canvas').first().boundingBox())!
  // just above the attribution at the bottom, just below the top edge
  for (const edge of [canvas.height - 90, 50]) {
    // move the first supermarket pin near the edge and return its screen point
    const pin = await page.evaluate(async (target) => {
      const m = (globalThis as unknown as MapWindow).__reachMap!
      const f = m.queryRenderedFeatures({ layers: ['places'] }).find((x) => x.properties?.icon === 'grocery')!
      const at = (f.geometry as unknown as { coordinates: [number, number] }).coordinates
      m.panBy([0, m.project(at).y - target], { animate: false })
      await new Promise<void>((r) => m.once('idle', () => r()))
      const p = m.project(at)
      const r = m.getCanvas().getBoundingClientRect()
      return { x: r.x + p.x, y: r.y + p.y }
    }, edge)
    await page.mouse.move(pin.x, pin.y)
    const card = page.locator('.poi-popup')
    await expect(card).toContainText('Supermarket')
    const box = (await card.boundingBox())!
    expect(box.y).toBeGreaterThanOrEqual(canvas.y)
    expect(box.y + box.height).toBeLessThanOrEqual(canvas.y + canvas.height)
    await page.mouse.move(5, 300)
    await expect(card).toHaveCount(0)
  }
})

test('the trip markers of an open WG carry their type symbol', async ({ page }) => {
  await openFirstListing(page)
  const marker = page.locator('.poi-marker').filter({ hasText: 'Supermarket' }).first()
  await expect(marker.locator('.poi-icon svg path')).toHaveAttribute('d', /^M4\.5 10h15/)
})
