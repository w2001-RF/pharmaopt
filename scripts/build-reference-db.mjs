#!/usr/bin/env node
/**
 * Génère data/pharmaopt.db à partir de zéro :
 *   1. schéma complet créé par SQLiteAdapter (le même code que l'application) ;
 *   2. catégories et comptes de démonstration ;
 *   3. catalogue de référence importé du fichier officiel data/sources/*.xlsx.
 *
 * Usage : npm run db:build [-- chemin/vers/fichier.xlsx]
 * PHARMAOPT_DB_PATH=/tmp/x.db npm run db:build écrit la base ailleurs (CI, essais).
 * Aucun accès réseau : le fichier source est versionné dans data/sources/.
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as XLSX from 'xlsx'
import { SQLiteAdapter, createMemoryStorage, DEFAULT_DB_NAME } from '../src/services/database/SQLiteAdapter.js'
import { REFERENCE_SOURCE, REFERENCE_COLUMNS, mapReferenceRows, stableProductId, formatDosage } from '../src/services/catalog/referenceCatalog.js'
import { AMMPS_SOURCE, parseAmmpsPage, cnopsMatchKey, matchAmmps, ammpsUpdate, ammpsToProduct, ammpsStatus } from '../src/services/catalog/ammpsCatalog.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const sourcePath = path.resolve(process.argv[2] || path.join(root, 'data/sources/ref-des-medicaments-cnops-2014.xlsx'))
const outputPath = path.resolve(process.env.PHARMAOPT_DB_PATH || path.join(root, 'data', DEFAULT_DB_NAME))
const wasmDir = path.join(root, 'node_modules/sql.js/dist')

// --- 1. Lecture du fichier officiel ---
const sourceBytes = readFileSync(sourcePath)
const workbook = XLSX.read(sourceBytes, { type: 'buffer' })
const sheet = workbook.Sheets[workbook.SheetNames[0]]
const rows = XLSX.utils.sheet_to_json(sheet, { defval: null })
const missing = REFERENCE_COLUMNS.filter(column => !(column in (rows[0] || {})))
if (missing.length) throw new Error(`Colonnes absentes du fichier source : ${missing.join(', ')}`)
const { products, skipped } = mapReferenceRows(rows)

// --- 1 bis. Base publique AMMPS (facultative : npm run db:fetch-ammps) ---
const ammpsDir = path.join(root, 'data/sources/ammps/pages')
let ammps = null
if (existsSync(ammpsDir)) {
  const files = readdirSync(ammpsDir).filter(f => f.endsWith('.html')).sort()
  const byId = new Map()
  for (const f of files) for (const e of parseAmmpsPage(readFileSync(path.join(ammpsDir, f), 'utf8'))) byId.set(e.ammps_id, e)
  const entries = [...byId.values()]
  const keyByBarcode = new Map(rows.map(r => [String(r.CODE ?? '').trim(), cnopsMatchKey(r, formatDosage(r))]))
  const existing = products.map(product => ({ key: keyByBarcode.get(product.barcode), product }))
  const { matched, unmatched, ambiguous } = matchAmmps(existing, entries)
  for (const { product, entry } of matched) Object.assign(product, ammpsUpdate(entry))
  const added = []
  let withoutPpv = 0
  let notMarketed = 0
  for (const entry of unmatched) {
    // Nouvelle référence seulement si elle est commercialisée : une spécialité retirée ou
    // non commercialisée n'a rien à faire sur l'écran de caisse.
    if (ammpsStatus(entry.status_label) !== 'marketed') { notMarketed++; continue }
    const product = ammpsToProduct(entry)
    if (product) added.push(product)
    else withoutPpv++
  }
  products.push(...added)
  const fetchedAt = new Date(Math.max(...files.map(f => statSync(path.join(ammpsDir, f)).mtimeMs))).toISOString()
  ammps = { pages: files.length, entries: entries.length, matched: matched.length, added: added.length, ambiguous: ambiguous.length, withoutPpv, notMarketed, fetchedAt }
  writeFileSync(path.join(root, 'data/sources/ammps/report.json'), JSON.stringify({
    ...ammps,
    rule: 'Rapprochement exact (marque + dosage + conditionnement + famille de forme), puis sans la forme si un seul produit correspond des deux côtés. Clé en double = non rapprochée. Ajout seulement des spécialités commercialisées.',
    ambiguous: ambiguous.map(a => ({ reason: a.reason, ammps_id: a.entry.ammps_id, name: a.entry.name, dosage: a.entry.dosage, form: a.entry.form, presentation: a.entry.presentation }))
  }, null, 2))
}

// --- 2. Base neuve, schéma de l'application ---
const adapter = new SQLiteAdapter({
  storage: createMemoryStorage(),
  locateFile: file => path.join(wasmDir, file),
  sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} }
})
await adapter.ready
const db = adapter.db
const medicines = db.exec("SELECT id FROM categories WHERE name = 'Médicaments'")[0]?.values?.[0]?.[0]
if (!medicines) throw new Error('Catégorie « Médicaments » absente du schéma de départ')

// --- 3. Catalogue ---
const columns = ['id', 'category_id', 'active', ...new Set(products.flatMap(p => Object.keys(p)))]
const insert = db.prepare(`INSERT INTO products (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`)
db.run('BEGIN')
for (const product of products) {
  const values = { id: await stableProductId(product.barcode ?? product.source_ref), category_id: medicines, active: 1, ...product }
  insert.run(columns.map(column => values[column] ?? null))
}
insert.free()

const builtAt = new Date().toISOString()
const meta = {
  catalog_source: REFERENCE_SOURCE.id,
  catalog_title: REFERENCE_SOURCE.title,
  catalog_url: REFERENCE_SOURCE.url,
  catalog_license: REFERENCE_SOURCE.license,
  catalog_price_year: String(REFERENCE_SOURCE.priceYear),
  catalog_file_sha256: createHash('sha256').update(sourceBytes).digest('hex'),
  catalog_product_count: String(products.length),
  ...(ammps && {
    ammps_title: AMMPS_SOURCE.title,
    ammps_url: AMMPS_SOURCE.url,
    ammps_fetched_at: ammps.fetchedAt,
    ammps_matched: String(ammps.matched),
    ammps_added: String(ammps.added)
  }),
  database_built_at: builtAt
}
for (const [key, value] of Object.entries(meta)) {
  db.run('INSERT OR REPLACE INTO app_meta (key, value) VALUES (?, ?)', [key, value])
}
db.run('COMMIT')

const check = db.exec('PRAGMA integrity_check')[0].values[0][0]
if (check !== 'ok') throw new Error(`Contrôle d'intégrité : ${check}`)
db.run('VACUUM')

mkdirSync(path.dirname(outputPath), { recursive: true })
writeFileSync(outputPath, db.export())
db.close()

console.log(`✅ ${path.relative(root, outputPath)} généré`)
console.log(`   source  : ${path.relative(root, sourcePath)} (${rows.length} lignes, sha256 ${meta.catalog_file_sha256.slice(0, 12)}…)`)
console.log(`   produits: ${products.length}`)
for (const [reason, count] of Object.entries(skipped)) console.log(`   écartés : ${count} — ${reason}`)
if (ammps) {
  console.log(`   AMMPS   : ${ammps.entries} entrées (${ammps.pages} pages, ${ammps.fetchedAt.slice(0, 10)})`)
  console.log(`             ${ammps.matched} références mises à jour, ${ammps.added} ajoutées sans code-barres`)
  console.log(`             ${ammps.ambiguous} non rapprochées (doublons), ${ammps.withoutPpv} sans PPV, ${ammps.notMarketed} non commercialisées ou retirées : ignorées → data/sources/ammps/report.json`)
} else {
  console.log('   AMMPS   : absent (npm run db:fetch-ammps pour les prix à jour)')
}
