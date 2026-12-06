#!/usr/bin/env node
/**
 * Génère data/pharmaopt.db à partir de zéro :
 *   1. schéma complet créé par SQLiteAdapter (le même code que l'application) ;
 *   2. catégories et comptes de démonstration ;
 *   3. catalogue de référence importé du fichier officiel data/sources/*.xlsx.
 *
 * Usage : npm run db:build [-- chemin/vers/fichier.xlsx]
 * Aucun accès réseau : le fichier source est versionné dans data/sources/.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as XLSX from 'xlsx'
import { SQLiteAdapter, createMemoryStorage, DEFAULT_DB_NAME } from '../src/services/database/SQLiteAdapter.js'
import { REFERENCE_SOURCE, REFERENCE_COLUMNS, mapReferenceRows, stableProductId } from '../src/services/catalog/referenceCatalog.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const sourcePath = path.resolve(process.argv[2] || path.join(root, 'data/sources/ref-des-medicaments-cnops-2014.xlsx'))
const outputPath = path.join(root, 'data', DEFAULT_DB_NAME)
const wasmDir = path.join(root, 'node_modules/sql.js/dist')

// --- 1. Lecture du fichier officiel ---
const sourceBytes = readFileSync(sourcePath)
const workbook = XLSX.read(sourceBytes, { type: 'buffer' })
const sheet = workbook.Sheets[workbook.SheetNames[0]]
const rows = XLSX.utils.sheet_to_json(sheet, { defval: null })
const missing = REFERENCE_COLUMNS.filter(column => !(column in (rows[0] || {})))
if (missing.length) throw new Error(`Colonnes absentes du fichier source : ${missing.join(', ')}`)
const { products, skipped } = mapReferenceRows(rows)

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
const columns = ['id', 'category_id', 'active', ...Object.keys(products[0])]
const insert = db.prepare(`INSERT INTO products (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`)
db.run('BEGIN')
for (const product of products) {
  const values = { id: await stableProductId(product.barcode), category_id: medicines, active: 1, ...product }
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
