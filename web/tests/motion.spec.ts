import type { Page } from '@playwright/test'
import { expect, test } from './open'

// Motion and interaction rules (docs/design.md §8): clustered add menu, drag between importance
// groups, undo with a timer, sliding tab indicator, press feedback, rubber band at the edge.
// Desktop only: the drag and the wheel need a pointer; the same components run on phones.

test.beforeEach(async ({ page, isMobile }) => {
  test.skip(!!isMobile, 'pointer interactions; phones share the components')
  if (!process.env.BASE_URL) {
    await page.route('**/api/health', (route) =>
      route.fulfill({ json: { status: 'ok', version: '0.0.0', build_sha: 'fixture' } }),
    )
  }
  await page.setViewportSize({ width: 1400, height: 900 })
  await page.goto('/')
  await expect(page.getByTestId('profile-panel')).toBeVisible()
})

/** The slice of an element these tests read (the test project has no DOM types). */
type Styled = { style: { getPropertyValue(name: string): string; transform: string } }

const importance = (page: Page, name: string) =>
  page.getByRole('radiogroup', { name: `How important is ${name}?` }).getByRole('radio', { checked: true })

test('the add menu shows clusters first, a cluster shows its choices, the search shows any', async ({ page }) => {
  await page.getByRole('button', { name: 'Add destination' }).click()
  for (const name of ['Study', 'Daily life', 'Free time', 'Sport', 'Hobby']) {
    await expect(page.getByRole('button', { name: new RegExp(`^${name}`) })).toBeVisible()
  }
  // the sports stay hidden until Sport is opened (Hick's law)
  await expect(page.getByRole('button', { name: 'Tennis', exact: true })).toBeHidden()
  await page.getByRole('button', { name: /^Sport/ }).click()
  await expect(page.getByRole('button', { name: 'Tennis', exact: true })).toBeVisible()
  await page.getByRole('button', { name: /^Hobby/ }).click() // one cluster open at a time
  await expect(page.getByRole('button', { name: 'Tennis', exact: true })).toBeHidden()
  await page.getByLabel('Search all destinations').fill('chess')
  await page.getByRole('button', { name: /^Chess/ }).click()
  await expect(page.getByTestId('dest-hobby:chess')).toBeVisible()
  await expect(importance(page, 'Chess')).toHaveAttribute('value', '2')
})

test('a destination dragged into another group takes its importance', async ({ page }) => {
  await expect(importance(page, 'Mensa')).toHaveAttribute('value', '2')
  const grip = page.getByRole('button', { name: 'Move Mensa to another group' })
  const target = page.locator('[data-group="3"]')
  const from = (await grip.boundingBox())!
  const to = (await target.boundingBox())!
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(from.x + 10, (from.y + to.y) / 2, { steps: 6 })
  await page.mouse.move(from.x + 10, to.y + 4, { steps: 6 })
  // while it is held the target group lights up and the row is already counted there
  await expect(target).toHaveClass(/is-target/)
  await page.mouse.up()
  await expect(importance(page, 'Mensa')).toHaveAttribute('value', '3')
  await expect(page.getByTestId('dest-mensa')).toHaveCSS('transform', 'none', { timeout: 3000 })
})

test('a removed destination stays as an undo line for four seconds and comes back to its place', async ({ page }) => {
  await page.getByRole('button', { name: 'Details for Mensa' }).click()
  await page.getByRole('button', { name: 'Remove Mensa' }).click()
  await expect(page.getByTestId('dest-mensa')).toHaveCount(0)
  const line = page.getByTestId('removed-mensa')
  await expect(line).toBeVisible()
  await line.getByRole('button', { name: 'Undo' }).click()
  await expect(page.getByTestId('dest-mensa')).toBeVisible()
  await expect(importance(page, 'Mensa')).toHaveAttribute('value', '2')
  await expect(line).toHaveCount(0)

  // not undone: the line folds away after the window
  await page.getByRole('button', { name: 'Details for Mensa' }).click()
  await page.getByRole('button', { name: 'Remove Mensa' }).click()
  await expect(page.getByTestId('removed-mensa')).toBeVisible()
  await expect(page.getByTestId('removed-mensa')).toHaveCount(0, { timeout: 10_000 })
  await expect(page.getByTestId('dest-mensa')).toHaveCount(0)
})

test('the tab indicator slides to the chosen mode', async ({ page }) => {
  const nav = page.getByRole('navigation', { name: 'Mode' })
  const x = () => nav.evaluate((el) => (el as unknown as Styled).style.getPropertyValue('--ind-x'))
  const before = await x()
  await page.getByRole('button', { name: 'Check', exact: true }).click()
  await expect.poll(x).not.toBe(before)
  await expect(nav.getByRole('button', { name: 'Check', pressed: true })).toBeVisible()
})

test('a pressed button shrinks', async ({ page }) => {
  const chip = page.getByRole('button', { name: 'Walk', exact: true })
  const box = (await chip.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await expect(chip).toHaveCSS('transform', /^matrix\(0\.9/)
  await page.mouse.move(box.x - 40, box.y - 40) // leave before the release: nothing toggles
  await page.mouse.up()
})

test('pulling past the top edge moves the column and it springs back', async ({ page }) => {
  const panel = page.getByTestId('profile-panel')
  const box = (await panel.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + 200)
  await page.mouse.wheel(0, -120)
  await expect.poll(() => panel.evaluate((el) => (el as unknown as Styled).style.transform)).toMatch(/translateY\([1-9]/)
  await expect.poll(() => panel.evaluate((el) => (el as unknown as Styled).style.transform), { timeout: 3000 }).toBe('')
})

test('the map settings button unfolds its label on hover', async ({ page }) => {
  const gear = page.getByRole('button', { name: 'Map settings' })
  const extra = gear.locator('.expand-extra')
  await expect(extra).toHaveCSS('opacity', '0')
  await gear.hover()
  await expect(extra).toHaveCSS('opacity', '1')
  await expect(extra).toHaveText('layers')
})

test('a clicked placeholder opens its own listing once the data is there', async ({ page }) => {
  let release = () => {}
  const gate = new Promise<void>((resolve) => (release = resolve))
  await page.route('**/listings/fit', async (route) => {
    await gate
    await route.continue()
  })
  await page.goto('/')
  const second = page.locator('.skeleton-card').nth(1)
  await second.click()
  await expect(second).toHaveAttribute('aria-pressed', 'true')
  release()
  await expect(page.locator('.listings > li').nth(1)).toHaveClass(/open/)
  await expect(page.locator('.listings > li.open')).toHaveCount(1)
})

test('an inner scroll area bounces at its edge too', async ({ page }) => {
  await page.evaluate(() => {
    const doc = (globalThis as unknown as { document: { createElement(t: string): Styled & { id: string; innerHTML: string }; body: { append(e: unknown): void } } }).document
    const box = doc.createElement('div')
    box.id = 'inner-scroll'
    box.innerHTML = '<div style="height:600px">long</div>'
    box.style.transform = ''
    ;(box as unknown as { setAttribute(k: string, v: string): void }).setAttribute(
      'style',
      'position:fixed;left:40%;top:30%;width:200px;height:100px;overflow:auto;background:#fff;z-index:99',
    )
    doc.body.append(box)
  })
  const box = page.locator('#inner-scroll')
  await box.hover()
  await page.mouse.wheel(0, -120)
  const child = box.locator('> div')
  await expect.poll(() => child.evaluate((el) => (el as unknown as Styled).style.transform)).toMatch(/translateY\([1-9]/)
  await expect.poll(() => child.evaluate((el) => (el as unknown as Styled).style.transform), { timeout: 3000 }).toBe('')
})
