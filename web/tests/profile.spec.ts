import type { Page } from '@playwright/test'
import { expect, placeNames, test } from './open'

// Profile panel (S2.3) on sample data. On phones the panel is the "Profile" tab of the sheet.

test.beforeEach(async ({ page }) => {
  if (!process.env.BASE_URL) {
    await page.route('**/api/health', (route) =>
      route.fulfill({ json: { status: 'ok', version: '0.0.0', build_sha: 'fixture' } }),
    )
  }
  await page.goto('/')
})

async function openProfile(page: Page) {
  const tab = page.getByRole('tab', { name: 'Profile' })
  if (await tab.isVisible()) await tab.click()
  await expect(page.getByTestId('profile-panel')).toBeVisible()
}

test('opens with the default profile and the programme hint', async ({ page }) => {
  await openProfile(page)
  await expect(page.getByTestId('programme-hint-panel')).toBeVisible()
  await expect(page.getByText('Campus: mix of Tal and Morgenstelle (no programme chosen)')).toBeVisible()
  for (const t of ['campus_site', 'mensa', 'grocery', 'main_station']) {
    await expect(page.getByTestId(`dest-${t}`)).toBeVisible()
  }
})

test('choosing a programme removes the hint and keeps it in the link', async ({ page }) => {
  await openProfile(page)
  const box = page.getByRole('combobox', { name: 'Programme' })
  await box.fill('biol')
  await page.getByRole('option', { name: 'Biologie (Bachelor)' }).click()
  await expect(page.getByTestId('programme-hint-panel')).toHaveCount(0)
  await expect(page).toHaveURL(/#v=1&p=prog:bachelor-biologie;/)
  await expect(page.getByTestId('programme-buildings')).toContainText('Hörsaalzentrum Morgenstelle 100 %')
  await page.reload()
  await openProfile(page)
  await expect(box).toHaveValue('Biologie (Bachelor)')
})

test('the programme search ignores case and accents and works with the keyboard', async ({ page }) => {
  await openProfile(page)
  const box = page.getByRole('combobox', { name: 'Programme' })
  await box.fill('ECONOMICS bach')
  await expect(page.getByRole('listbox', { name: 'Programme' }).getByRole('option')).toHaveCount(1)
  await box.press('Enter')
  await expect(box).toHaveValue('Economics and Business Administration (Bachelor)')
  await expect(page.getByTestId('programme-buildings')).toContainText('Compulsory courses in Alma')
  await page.getByRole('button', { name: 'Clear programme' }).click()
  await expect(page.getByTestId('programme-hint-panel')).toBeVisible()
  await box.fill('zzz')
  await expect(page.getByText('No programme found')).toBeVisible()
})

test('an example profile replaces the profile and can be undone', async ({ page }) => {
  await openProfile(page)
  await page.getByText('Example profiles').click()
  await page.getByRole('button', { name: 'Lena, first semester biology' }).click()
  await expect(page.getByTestId('dest-sport:climbing')).toBeVisible()
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(page.getByTestId('dest-sport:climbing')).toHaveCount(0)
})

test('the last mode cannot be switched off', async ({ page }) => {
  await openProfile(page)
  await page.getByRole('button', { name: 'Bike', exact: true }).click()
  await page.getByRole('button', { name: 'Bus', exact: true }).click()
  const walk = page.getByRole('button', { name: 'Walk', exact: true })
  await expect(walk).toHaveAttribute('aria-disabled', 'true')
  await walk.click({ force: true })
  await expect(walk).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByText('Choose at least one way of getting around')).toBeVisible()
})

test('all destinations "not important" asks for one', async ({ page }) => {
  await openProfile(page)
  for (const name of ['Campus', 'Mensa', 'Supermarket', 'Main station']) {
    await page.getByRole('radiogroup', { name: `How important is ${name}?` }).getByTitle('Not important').click()
  }
  const tab = page.getByRole('tab', { name: 'Results' })
  if (await tab.isVisible()) await tab.click()
  await expect(page.getByText('Mark at least one destination as important to see where you fit')).toBeVisible()
})

test('favourite supermarkets and a sport category: reasons, map and link', async ({ page }) => {
  await openProfile(page)
  // only the supermarket and tennis count
  for (const name of ['Campus', 'Mensa', 'Main station']) {
    await page.getByRole('radiogroup', { name: `How important is ${name}?` }).getByTitle('Not important').click()
  }
  await page.getByRole('button', { name: 'Details for Supermarket' }).click()
  const favourites = page.getByTestId('favourite-supermarkets')
  await favourites.getByRole('button', { name: 'Lidl', exact: true }).click()
  await expect(favourites.getByRole('button', { name: 'Lidl', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByTestId('dest-grocery').getByText('Lidl', { exact: true }).first()).toBeVisible()

  // the add menu opens clusters, not one long list: Sport first, then Tennis
  await page.getByRole('button', { name: 'Add destination' }).click()
  await expect(page.getByRole('button', { name: 'Tennis', exact: true })).toBeHidden()
  await page.getByRole('button', { name: /^Sport/ }).click()
  await page.getByRole('button', { name: 'Tennis', exact: true }).click()
  const tennis = page.getByTestId('dest-sport:tennis')
  await expect(tennis).toBeVisible()
  await page.getByRole('button', { name: 'Details for Tennis' }).click()
  await expect(tennis.getByText('Trips per week')).toHaveCount(0)
  await expect(page).toHaveURL(/d:[^;&]*sport:tennis\.2[^;&]*;g:lidl/)

  const tab = page.getByRole('tab', { name: 'Results' })
  if (await tab.isVisible()) await tab.click()
  const first = page.getByTestId('area').first()
  await expect(first.getByText(/Lidl/)).toBeVisible()
  await expect(first.getByText(/Tennis club/)).toBeVisible()
  // the favourite supermarkets and the tennis clubs are place pins (N42) unless a trip of the open
  // WG already labels them; the other supermarkets are not
  await expect.poll(async () => (await placeNames(page)).some((n) => n.startsWith('Lidl'))).toBe(true)
  const names = await placeNames(page)
  expect(names.some((n) => n.startsWith('Tennis club'))).toBe(true)
  expect(names.filter((n) => /Rewe|Edeka|Aldi|Alnatura|Fitness/i.test(n))).toHaveLength(0)

  await page.reload()
  await openProfile(page)
  await expect(page.getByTestId('dest-sport:tennis')).toBeVisible()
  await expect(page.getByTestId('dest-grocery').getByText('Lidl', { exact: true }).first()).toBeVisible()
})

test('an own destination (any address) shows its walk and bike times for the open WG', async ({ page }) => {
  await openProfile(page)
  const own = page.getByTestId('own-places')
  await own.getByRole('combobox').fill('hechinger')
  await own.getByRole('option', { name: 'Hechinger Straße 12, Tübingen' }).click()
  await expect(own.getByRole('listitem')).toHaveText(/Hechinger Straße 12/)
  // the open WG lists it with a time on foot and by bike (live routes, not in the fit)
  const detail = page.getByTestId('listing-detail')
  if (!(await detail.isVisible())) await page.getByRole('tab', { name: 'Results' }).click()
  const trips = detail.getByTestId('own-trips')
  await expect(trips).toContainText('Hechinger Straße 12')
  await expect(trips).toContainText(/\d+ min/)
  await expect(trips).toContainText('time only, not part of the fit')
  // kept after a reload, removed with its button
  await page.reload()
  await openProfile(page)
  await page.getByTestId('own-places').getByRole('button', { name: 'Remove Hechinger Straße 12' }).click()
  await expect(page.getByTestId('own-places').getByRole('listitem')).toHaveCount(0)
})
