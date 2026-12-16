import type { Page } from '@playwright/test'
import { expect, test } from './open'

// Check compares WGs first (v1.5): pick from the list, up to four, plain-language differences,
// own addresses as extra places, shareable link.

const LINK =
  '/check#v=1&p=prog:bachelor-biologie;m:wt;d:campus_site.3,sport:climbing.2,grocery.2,main_station.1,mensa.2' +
  '&pl=9.05650,48.51080,Hechinger%2520Stra%25C3%259Fe%252012|9.05750,48.53180,Mohlstra%25C3%259Fe%25208&r=370,450'

test.beforeEach(async ({ page }) => {
  if (!process.env.BASE_URL) {
    await page.route('**/api/health', (route) =>
      route.fulfill({ json: { status: 'ok', version: '0.0.0', build_sha: 'fixture' } }),
    )
  }
})

async function showResults(page: Page) {
  const tab = page.getByRole('tab', { name: 'Results' })
  if (await tab.isVisible()) await tab.click()
}

test('a shared link restores both places, the rents and the comparison', async ({ page }) => {
  await page.goto(LINK)
  await showResults(page)
  await expect(page.getByTestId('place')).toHaveCount(2)
  const short = page.getByTestId('in-short')
  await expect(short).toContainText('fits your profile better')
  await expect(short).toContainText(/costs €80 less per month/)
  await expect(short).not.toContainText('per week')
  await expect(page.getByLabel('Include rents in the link')).toBeChecked()
  await expect(page).toHaveURL(/&r=370,450/)
})

test('rents leave the link when unticked', async ({ page }) => {
  await page.goto(LINK)
  await showResults(page)
  await page.getByLabel('Include rents in the link').uncheck()
  await expect(page).not.toHaveURL(/&r=/)
  await expect(page.getByTestId('compare')).toContainText('€450')
})

test('a fifth place is refused with a message', async ({ page }) => {
  await page.goto(LINK.replace('&r=370,450', '|9.0628,48.5262,Wilhelmstr|9.0701,48.5201,Neckarhalde'))
  await showResults(page)
  await expect(page.getByTestId('place')).toHaveCount(4)
  const toggle = page.getByRole('button', { name: 'Search an address' })
  if (await toggle.isVisible()) await toggle.click()
  await page.getByRole('combobox', { name: 'Address search' }).fill('nürtinger')
  await page.getByRole('option', { name: 'Nürtinger Straße 20, Tübingen' }).click()
  await expect(page.getByText('You can compare up to 4 at a time. Remove one first.')).toBeVisible()
  await expect(page.getByTestId('place')).toHaveCount(4)
})

test('WGs picked from the list are compared with their rent and facts', async ({ page }) => {
  await page.goto('/check')
  await showResults(page)
  const picker = page.getByTestId('listing-picker')
  await expect(picker).toBeVisible()
  const add = picker.getByRole('button', { name: /^Add .* to the comparison$/ })
  await add.nth(0).click()
  await add.nth(0).click()
  await expect(page.getByTestId('place')).toHaveCount(2)
  const table = page.getByTestId('compare')
  await expect(table).toBeVisible()
  for (const row of ['Rent per month', 'Room size', 'Available from', 'Ad']) {
    await expect(table.getByRole('rowheader', { name: row })).toBeVisible()
  }
  await expect(table.getByRole('link', { name: /Open ad/ }).first()).toBeVisible()
  // the rent comes from the ad: nobody types it in
  await expect(table.getByRole('row', { name: /Rent per month/ })).not.toContainText('–')
  // a WG in the comparison stays in the link and comes back
  await expect(page).toHaveURL(/pl=.*,fixture-\d/)
  await page.reload()
  await showResults(page)
  await expect(page.getByTestId('place')).toHaveCount(2)
  await expect(page.getByTestId('listing-picker').getByRole('button', { pressed: true })).toHaveCount(2)
})

test('a picked WG can be taken out again', async ({ page }) => {
  await page.goto('/check')
  await showResults(page)
  const picker = page.getByTestId('listing-picker')
  await picker.getByRole('button', { name: /^Add .* to the comparison$/ }).first().click()
  await expect(page.getByTestId('place')).toHaveCount(1)
  await picker.getByRole('button', { pressed: true }).click()
  await expect(page.getByTestId('place')).toHaveCount(0)
})

test('removing a place relabels the others', async ({ page }) => {
  await page.goto(LINK)
  await showResults(page)
  await page.getByRole('button', { name: 'Remove place A' }).click()
  await expect(page.getByTestId('place')).toHaveCount(1)
  await expect(page.getByTestId('place')).toContainText('Mohlstraße 8')
  await expect(page.getByRole('button', { name: 'Remove place A' })).toBeVisible()
})
