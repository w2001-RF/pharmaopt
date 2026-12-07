#!/usr/bin/env node
/**
 * Télécharge, page par page, la base publique des médicaments de l'AMMPS
 * (https://www.ammps.gov.ma/recherche-medicaments) dans data/sources/ammps/pages/.
 *
 * - Lent et poli : une page toutes les 2 s, reprise automatique (les pages déjà
 *   téléchargées ne sont pas redemandées), arrêt après plusieurs échecs.
 * - N'écrit que des fichiers HTML bruts ; la lecture est faite par
 *   src/services/catalog/ammpsCatalog.js (npm run db:build).
 *
 * Usage : npm run db:fetch-ammps [-- --refresh]   (--refresh = tout retélécharger)
 */
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const BASE = 'https://www.ammps.gov.ma/recherche-medicaments'
const outDir = path.join(root, 'data/sources/ammps/pages')
const DELAY_MS = 2000
const HEADERS = { 'User-Agent': 'Mozilla/5.0 (compatible; PharmaOpt-catalogue/1.0)', 'Accept-Language': 'fr' }

if (process.argv.includes('--refresh')) rmSync(outDir, { recursive: true, force: true })
mkdirSync(outDir, { recursive: true })

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const file = n => path.join(outDir, `page-${String(n).padStart(4, '0')}.html`)

async function get(url) {
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const res = await fetch(url, { headers: HEADERS })
      if (res.ok) return await res.text()
      console.warn(`  HTTP ${res.status} (essai ${attempt})`)
    } catch (e) {
      console.warn(`  ${e.message} (essai ${attempt})`)
    }
    await sleep(DELAY_MS * 2 ** attempt)
  }
  throw new Error(`Échec définitif : ${url}`)
}

function lastPage(html) {
  return Math.max(1, ...[...html.matchAll(/recherche-medicaments\?page=(\d+)/g)].map(m => Number(m[1])))
}

const first = existsSync(file(1)) ? readFileSync(file(1), 'utf8') : await get(`${BASE}?page=1`)
writeFileSync(file(1), first)
const total = lastPage(first)
console.log(`AMMPS : ${total} pages`)

let fetched = 0
for (let n = 2; n <= total; n++) {
  if (existsSync(file(n))) continue
  await sleep(DELAY_MS)
  writeFileSync(file(n), await get(`${BASE}?page=${n}`))
  fetched++
  if (fetched % 25 === 0) console.log(`  ${n}/${total}`)
}
const have = readdirSync(outDir).filter(f => f.endsWith('.html')).length
console.log(`✅ ${have}/${total} pages dans ${path.relative(root, outDir)} (${fetched} téléchargées cette fois)`)
