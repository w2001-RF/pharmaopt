// Drive a running PharmaOpt dev server with headless Chromium (playwright-core).
//
//   node .claude/skills/run-pharmaopt/driver.mjs smoke [--base URL] [--out DIR] [--theme light|dark]
//   node .claude/skills/run-pharmaopt/driver.mjs shot <route> [--locale fr|ar] [--base URL] [--out DIR]
//   node .claude/skills/run-pharmaopt/driver.mjs pos [--base URL] [--out DIR] [--theme light|dark]
//
// smoke: login -> dashboard -> products (search "paracetamol") -> journal (2 lines,
//        cancel one, history) -> switch to Arabic (RTL) -> backup. Screenshot per step.
// shot:  login, open #/<route>, one screenshot. For checking a single screen.
// pos:   register (search "doliprane", add twice, F9, cash 100 DH) -> sale done ->
//        sales list -> detail -> cancel with a reason -> POS settings -> register in Arabic.
//
// Every run uses a fresh browser context, so the app starts from data/pharmaopt.db
// (OPFS is empty). Exit code 1 if a step fails or the page logged a console error.
import { createRequire } from 'node:module'
import { mkdirSync, existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = fileURLToPath(new URL('.', import.meta.url))
const { chromium } = createRequire(join(here, 'package.json'))('playwright-core')

const argv = process.argv.slice(2)
const cmd = argv[0] || 'smoke'
const opt = (name, def) => {
  const i = argv.indexOf(`--${name}`)
  return i > -1 ? argv[i + 1] : def
}
const BASE = opt('base', 'http://localhost:5188/').replace(/\/?$/, '/')
const OUT = resolve(opt('out', 'shots'))
const THEME = opt('theme', 'light')
const LOCALE = opt('locale', 'fr')
mkdirSync(OUT, { recursive: true })

// playwright-core asks for one exact Chromium build; reuse whatever headless shell is
// already in the Playwright cache instead of downloading again. Not Edge: on managed
// Windows machines Edge refuses automation ("DevTools remote debugging is disallowed").
function browserPath() {
  if (process.env.PW_EXE) return process.env.PW_EXE
  const cache =
    process.env.PLAYWRIGHT_BROWSERS_PATH ||
    (process.platform === 'win32'
      ? join(process.env.LOCALAPPDATA || '', 'ms-playwright')
      : join(homedir(), process.platform === 'darwin' ? 'Library/Caches' : '.cache', 'ms-playwright'))
  if (!existsSync(cache)) return undefined
  const exe = {
    win32: 'chrome-headless-shell-win64/chrome-headless-shell.exe',
    linux: 'chrome-headless-shell-linux64/chrome-headless-shell'
  }[process.platform]
  const builds = readdirSync(cache)
    .filter(d => d.startsWith('chromium_headless_shell-'))
    .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]))
  for (const d of builds) if (exe && existsSync(join(cache, d, exe))) return join(cache, d, exe)
  return undefined
}

const log = (...a) => console.log('>>', ...a)
const text = async loc => (await loc.innerText()).replace(/\s+/g, ' ').trim()

const browser = await chromium
  .launch({ headless: true, timeout: 30000 })
  .catch(() => chromium.launch({ headless: true, timeout: 30000, executablePath: browserPath() }))
const context = await browser.newContext({ viewport: { width: 1400, height: 950 } })
const page = await context.newPage()
const errors = []
page.on('console', m => m.type() === 'error' && errors.push(m.text()))
page.on('pageerror', e => errors.push(String(e)))
await page.addInitScript(
  ([theme, locale]) => {
    localStorage.setItem('pharmaopt-theme', theme)
    if (!localStorage.getItem('pharmaopt-locale')) localStorage.setItem('pharmaopt-locale', locale)
  },
  [THEME, LOCALE]
)
const shot = async name => {
  const file = join(OUT, `${name}.png`)
  await page.screenshot({ path: file })
  log('screenshot', file)
}

async function login() {
  await page.goto(BASE + '#/login')
  await page.waitForSelector('input[type=email]', { timeout: 20000 })
  await page.fill('input[type=email]', 'manager@demo.com')
  await page.fill('input[type=password]', 'demo1234')
  await page.click('button[type=submit]')
  await page.waitForURL(/dashboard/, { timeout: 20000 })
  await page.waitForTimeout(800)
}

async function smoke() {
  await login()
  await shot('1-dashboard')

  await page.goto(BASE + '#/products')
  await page.waitForSelector('.product-card', { timeout: 20000 })
  await page.fill('.search', 'paracetamol')
  await page.waitForTimeout(600)
  log('products, first hit for "paracetamol":', await text(page.locator('.product-card').first()))
  await shot('2-products')

  // Filters: reimbursable = no, generic = yes, dosage 500 mg, price <= 50
  await page.fill('.search', '')
  await page.click('.filters-toggle')
  await page.selectOption('#pf-reimb', 'no')
  await page.selectOption('#pf-generic', 'yes')
  await page.fill('#pf-dosage', '500 mg')
  await page.fill('[aria-label="Prix maximum"]', '50')
  await page.waitForTimeout(600)
  log('filters:', await text(page.locator('.filters-footer span')), '| badge:', await text(page.locator('.filters-count')))
  await shot('2b-products-filters')
  await page.locator('.product-card .actions button', { hasText: '✏️' }).first().click()
  await page.waitForSelector('.product-sheet[open]')
  log('sheet open, reimbursable =', await page.locator('#pd-reimb option:checked').innerText(), '| ppv =', await page.inputValue('#pd-ppv'))
  await page.locator('.modal').screenshot({ path: join(OUT, '2c-product-sheet.png') })
  await page.keyboard.press('Escape')
  await page.click('.filters-footer button')

  await page.goto(BASE + '#/journal')
  await page.waitForSelector('#je-label')
  for (let i = 0; i < 2; i++) {
    await page.fill('#je-label', 'Doliprane')
    await page.fill('#je-price', '25,50')
    await page.press('#je-price', 'Enter')
    await page.waitForFunction(() => document.querySelector('#je-label').value === '')
  }
  const rows = page.locator('.journal-table tbody tr')
  log('journal rows after 2 entries:', await rows.count())
  await page.locator('.row-actions button.danger').first().click()
  await page.fill('#cancel-reason', 'doublon de saisie')
  await page.click('.modal button.btn-danger')
  await page.waitForTimeout(500)
  log('active rows after cancelling one:', await rows.count())
  await page.selectOption('.filters select >> nth=1', 'all')
  await page.waitForTimeout(300)
  await page.locator('tr.cancelled .row-actions button').last().click()
  await page.waitForSelector('.history-list li')
  log('history:', await text(page.locator('.history-list')))
  await shot('3-journal-history')
  await page.keyboard.press('Escape')

  await page.selectOption('.language-picker select', 'ar')
  await page.waitForTimeout(500)
  log('dir after switching to ar:', await page.evaluate(() => document.documentElement.dir))
  await shot('4-journal-ar')

  await page.goto(BASE + '#/backup')
  await page.waitForSelector('.backup')
  await page.waitForTimeout(500)
  await shot('5-backup-ar')
}

async function pos() {
  await login()
  await page.goto(BASE + '#/invoices/new')
  await page.waitForSelector('[data-testid=product-tiles] .tile', { timeout: 30000 })
  await shot('pos-1-register')
  await page.fill('[data-testid=register-search]', 'doliprane')
  await page.waitForTimeout(400)
  const tile = page.locator('[data-testid=product-tiles] .tile:not([disabled])').first()
  log('first tile:', await text(tile))
  await tile.click()
  await tile.click()
  await page.waitForSelector('[data-testid=ticket-lines] li')
  log('ticket total:', await text(page.locator('[data-testid=ticket-total]')))
  await shot('pos-2-ticket')

  await page.keyboard.press('F9')
  await page.waitForSelector('[data-testid=confirm-payment]')
  await page.locator('.notes button', { hasText: '100' }).first().click().catch(() => {})
  log('due:', await text(page.locator('[data-testid=amount-due]')), '| received:', await text(page.locator('[data-testid=amount-received]')))
  await shot('pos-3-payment')
  await page.click('[data-testid=confirm-payment]')
  await page.waitForSelector('[data-testid=sale-done]', { timeout: 15000 })
  log('sale done:', await text(page.locator('[data-testid=sale-done]')))
  await shot('pos-4-done')
  await page.click('[data-testid=new-sale]')

  await page.goto(BASE + '#/invoices')
  await page.waitForSelector('[data-testid=sales-table] tbody tr')
  log('sales today:', await text(page.locator('[data-testid=kpi-count]')))
  await shot('pos-5-sales')
  await page.click('[data-testid=sales-table] tbody tr')
  await page.waitForSelector('[data-testid=print-invoice]')
  await shot('pos-6-detail')
  await page.click('[data-testid=cancel-invoice]')
  await page.fill('[data-testid=cancel-reason]', 'Erreur de produit')
  await page.click('[data-testid=confirm-cancel]')
  await page.waitForSelector('[data-testid=cancel-banner]')
  log('after cancel:', await text(page.locator('[data-testid=invoice-status]')), '|', await text(page.locator('[data-testid=cancel-banner]')))
  await shot('pos-7-cancelled')

  await page.goto(BASE + '#/settings/pos')
  await page.waitForSelector('[data-testid=rights-matrix]')
  await page.fill('[data-testid=receipt-header]', ['Pharmacie Exemple', 'Av. Mohammed V, Kénitra', 'Tél. 05 37 00 00 00'].join(String.fromCharCode(10)))
  await page.click('[data-testid=save-pos-settings]')
  await page.waitForTimeout(500)
  await shot('pos-8-settings')

  await page.evaluate(() => localStorage.setItem('pharmaopt-locale', 'ar'))
  await page.goto(BASE + '#/invoices/new')
  await page.reload()
  await page.waitForSelector('[data-testid=product-tiles] .tile', { timeout: 30000 })
  await page.locator('[data-testid=product-tiles] .tile:not([disabled])').first().click()
  await page.waitForTimeout(300)
  log('dir:', await page.evaluate(() => document.documentElement.dir))
  await shot('pos-9-register-ar')
}

async function single(route) {
  await login()
  await page.goto(BASE + '#/' + route.replace(/^#?\//, ''))
  await page.waitForTimeout(1500)
  log('main text:', (await text(page.locator('main'))).slice(0, 300))
  await shot(`shot-${route.replace(/\W+/g, '-')}-${LOCALE}-${THEME}`)
}

let failed = false
try {
  if (cmd === 'smoke') await smoke()
  else if (cmd === 'shot') await single(argv[1] || 'dashboard')
  else if (cmd === 'pos') await pos()
  else throw new Error(`unknown command "${cmd}" (smoke | shot <route> | pos)`)
} catch (e) {
  failed = true
  console.error('!! step failed:', e.message)
  await shot('failure').catch(() => {})
}
log('console errors:', errors.length ? errors : 'none')
await browser.close()
process.exit(failed || errors.length ? 1 : 0)
