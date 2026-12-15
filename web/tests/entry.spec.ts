import { expect, test } from '@playwright/test'

// The entry of Find (docs/product.md, Entry; notes N51): the profile is open until a programme is
// chosen, the answer is the three best areas (numbered on the map), no WG opens by itself.
// Plain `test`: no helper unfolds columns here, the start state is what is tested.

test.beforeEach(async ({ page }) => {
  if (!process.env.BASE_URL) {
    await page.route('**/api/health', (route) =>
      route.fulfill({ json: { status: 'ok', version: '0.0.0', build_sha: 'fixture' } }),
    )
  }
  await page.addInitScript(() => localStorage.setItem('reach.v1.view', 'flat'))
  await page.goto('/')
})

const pick = async (page: import('@playwright/test').Page) => {
  const box = page.getByRole('combobox', { name: 'Programme' })
  await box.fill('biol')
  await page.getByRole('option', { name: 'Biologie (Bachelor)' }).click()
}

test('a first visit opens the profile with the question and asks for the programme', async ({ page, isMobile }) => {
  await expect(page.getByTestId('profile-panel')).toBeVisible()
  await expect(page.getByTestId('profile-lede')).toContainText('Where should you live in Tübingen?')
  await expect(page.getByRole('combobox', { name: 'Programme' })).toBeVisible()
  await expect(page.getByTestId('profile-chip')).toContainText('Select your programme')
  if (!isMobile) await expect(page.locator('#results')).toBeVisible()
})

test('the best areas come first, numbered on the map, and no WG opens by itself', async ({ page, isMobile }) => {
  if (isMobile) await page.getByRole('tab', { name: 'Results' }).click()
  await expect(page.getByTestId('area')).toHaveCount(3)
  const results = page.locator('#results')
  // the areas are above the WG list
  const area = (await page.getByTestId('area').first().boundingBox())!
  const card = (await page.locator('.listing-card').first().boundingBox())!
  expect(area.y).toBeLessThan(card.y)
  await expect(page.locator('.rank-marker')).toHaveCount(3)
  await expect(page.getByTestId('listing-detail')).toHaveCount(0)
  await expect(page.locator('.listing-marker.is-selected')).toHaveCount(0)
  await expect(results.locator('h2').first()).toHaveText('Best areas for you')
})

test('choosing the programme keeps the profile and shows the best areas, not a WG', async ({ page, isMobile }) => {
  await pick(page)
  await expect(page).toHaveURL(/#v=1&p=prog:bachelor-biologie;/)
  await expect(page.getByTestId('profile-chip')).toContainText('Biologie')
  await expect(page.getByTestId('profile-lede')).toHaveCount(0)
  await expect(page.getByTestId('listing-detail')).toHaveCount(0)
  if (isMobile) {
    await page.getByTestId('show-areas').click()
    await expect(page.getByTestId('area')).toHaveCount(3)
  } else {
    await expect(page.getByTestId('profile-panel')).toBeVisible()
    await expect(page.getByTestId('area')).toHaveCount(3)
  }
  await expect(page.getByTestId('listing-detail')).toHaveCount(0)
})

test('the profile chip brings the profile back after it was folded', async ({ page, isMobile }) => {
  test.skip(!!isMobile, 'phones: the sheet carries the profile tab')
  await pick(page)
  await page.getByRole('button', { name: 'Hide profile' }).click()
  await expect(page.getByTestId('profile-panel')).toBeHidden()
  await page.getByTestId('profile-chip').click()
  await expect(page.getByTestId('profile-panel')).toBeVisible()
})

test('a click on a numbered area shows its card', async ({ page, isMobile }) => {
  test.skip(!!isMobile, 'the map is covered by the sheet on phones')
  await page.locator('.rank-marker').nth(1).click()
  await expect(page.getByTestId('area').nth(1)).toBeInViewport()
})

test('Check has no profile chip', async ({ page }) => {
  await page.goto('/check')
  await expect(page.getByTestId('profile-chip')).toHaveCount(0)
})
