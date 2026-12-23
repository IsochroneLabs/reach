import { expect, test } from '@playwright/test'

// The Playwright build has the intro off (VITE_INTRO=0); `?intro=1` turns it on for these tests.
test.beforeEach(async ({ page }) => {
  await page.route('**/api/health', (route) =>
    route.fulfill({ json: { status: 'ok', version: '0.0.0', build_sha: 'fixture' } }),
  )
})

test('a first visit starts with the intro, one scroll hands over to the app', async ({ page }) => {
  await page.goto('/?intro=1')
  const intro = page.getByTestId('intro')
  await expect(intro).toBeVisible()
  await expect(intro.getByRole('heading', { name: /New in Tübingen/ })).toBeVisible()
  await intro.evaluate((el) => el.scrollTo(0, el.scrollHeight))
  await expect(intro).toHaveCount(0)
  await expect(page.getByRole('heading', { level: 1, name: 'reach' })).toBeVisible()
})

test('skip, and it does not come back in this visit', async ({ page }) => {
  await page.goto('/?intro=1')
  await page.getByRole('button', { name: 'Skip intro' }).click()
  await expect(page.getByTestId('intro')).toHaveCount(0)
  await page.reload()
  await expect(page.locator('.layout')).toBeVisible()
  await expect(page.getByTestId('intro')).toHaveCount(0)
})

test('the app below is not reachable while the intro is open', async ({ page }) => {
  await page.goto('/?intro=1')
  await expect(page.getByTestId('intro')).toBeVisible()
  await expect(page.locator('.app-root')).toHaveAttribute('inert', '')
})

test('shared links and direct paths skip the intro', async ({ page }) => {
  await page.goto('/?intro=1#v=1&p=m:w')
  await expect(page.locator('.layout')).toBeVisible()
  await expect(page.getByTestId('intro')).toHaveCount(0)
  await page.goto('/check?intro=1')
  await expect(page.getByTestId('intro')).toHaveCount(0)
})

test('a scroll that rests half way finishes the intro by itself', async ({ page }) => {
  await page.goto('/?intro=1')
  await expect(page.getByTestId('intro')).toBeVisible()
  // scroll to 60 % of the track and stop: no more events, like a thumb that lifts there
  await page.evaluate(`(() => {
    const el = document.querySelector('[data-testid="intro"]')
    el.scrollTo(0, 0.6 * (el.scrollHeight - el.clientHeight))
  })()`)
  await expect(page.getByTestId('intro')).toHaveCount(0, { timeout: 8000 })
  await expect(page.locator('.layout')).toBeVisible()
})

test('a short scroll does not finish it', async ({ page }) => {
  await page.goto('/?intro=1')
  await expect(page.getByTestId('intro')).toBeVisible()
  await page.evaluate(`(() => {
    const el = document.querySelector('[data-testid="intro"]')
    el.scrollTo(0, 0.2 * (el.scrollHeight - el.clientHeight))
  })()`)
  await page.waitForTimeout(800)
  await expect(page.getByTestId('intro')).toBeVisible()
})

test.describe('reduced motion', () => {
  test.use({ reducedMotion: 'reduce' })
  test('goes straight to the app', async ({ page }) => {
    await page.goto('/?intro=1')
    await expect(page.locator('.layout')).toBeVisible()
    await expect(page.getByTestId('intro')).toHaveCount(0)
  })
})
