// Screenshots of the mockup for the PR (README.md). Needs the dev server: `npm run dev`.
// Usage: node scripts/screenshots.mjs [baseUrl] [outDir]
import { chromium } from '@playwright/test'

const base = process.argv[2] ?? 'http://localhost:5180/'
const out = process.argv[3] ?? 'screenshots'
const shots = [
  { name: 'find-3d', q: '?view=3d', vp: { width: 1440, height: 900 } },
  { name: 'check-3d-route', q: '?view=3d&mode=check&pin=9.0478,48.5228', vp: { width: 1440, height: 900 } },
  { name: 'find-flat', q: '?view=flat', vp: { width: 1440, height: 900 } },
  { name: 'find-3d-mobile', q: '?view=3d', vp: { width: 390, height: 844 } },
]
const only = process.env.ONLY
const browser = await chromium.launch({ args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] })
for (const s of shots.filter((x) => !only || x.name === only)) {
  const page = await browser.newPage({ viewport: s.vp, deviceScaleFactor: 1 })
  page.on('pageerror', (e) => console.error(s.name, 'pageerror', e.message))
  page.on('console', (m) => m.type() === 'error' && console.error(s.name, m.text().slice(0, 200)))
  await page.goto(base + s.q)
  await page.waitForSelector('body[data-ready="1"]', { timeout: 90_000, state: 'attached' })
  await page.waitForTimeout(4000) // camera easing and tiles
  await page.screenshot({ path: `${out}/${s.name}.jpg`, quality: 84 })
  console.log("saved", `${out}/${s.name}.jpg`)
  await page.close()
}
await browser.close()
