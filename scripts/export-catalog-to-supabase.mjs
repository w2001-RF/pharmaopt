#!/usr/bin/env node
/**
 * Exporte les catégories et le catalogue de data/pharmaopt.db en fichiers SQL pour une
 * pharmacie (organisation) d'un projet Supabase.
 *
 * Usage :
 *   npm run db:export-supabase -- <organization_id> [dossier_de_sortie]
 *   supabase db query --linked -f <dossier>/01-categories.sql   (puis chaque fichier, dans l'ordre)
 *
 * Règles :
 *   - rejouable : ON CONFLICT DO NOTHING, rien n'est jamais écrasé (un prix corrigé par
 *     le pharmacien reste corrigé) ;
 *   - le stock reste NULL (inconnu), jamais 0 ;
 *   - l'identifiant d'un produit est dérivé de (organisation, code-barres) : deux
 *     pharmacies du même projet ne se marchent pas dessus ;
 *   - la catégorie est retrouvée par son nom dans la pharmacie visée.
 * Aucun accès réseau : le script n'écrit que des fichiers.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import initSqlJs from 'sql.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const [org, outArg] = process.argv.slice(2)
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
if (!UUID.test(org || '')) {
  console.error('Usage : npm run db:export-supabase -- <organization_id> [dossier_de_sortie]')
  process.exit(1)
}
const outDir = path.resolve(outArg || path.join(root, 'supabase/.temp/catalog-export'))
const CHUNK = 500

const SQL = await initSqlJs({ locateFile: f => path.join(root, 'node_modules/sql.js/dist', f) })
const db = new SQL.Database(readFileSync(path.join(root, 'data/pharmaopt.db')))
const all = sql => {
  const [res] = db.exec(sql)
  return res ? res.values.map(v => Object.fromEntries(res.columns.map((c, i) => [c, v[i]]))) : []
}

const lit = v => {
  if (v === null || v === undefined) return 'NULL'
  if (typeof v === 'number') return String(v)
  return `'${String(v).replace(/'/g, "''")}'`
}
const bool = v => (v === null || v === undefined ? 'NULL' : v ? 'TRUE' : 'FALSE')
function remoteId(barcode) {
  const b = createHash('sha1').update(`pharmaopt:${org.toLowerCase()}:${barcode}`).digest()
  b[6] = (b[6] & 0x0f) | 0x50
  b[8] = (b[8] & 0x3f) | 0x80
  const h = b.subarray(0, 16).toString('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

mkdirSync(outDir, { recursive: true })
const files = []
const write = (name, body) => {
  writeFileSync(path.join(outDir, name), body)
  files.push(name)
}

const categories = all('SELECT name, description FROM categories ORDER BY name')
write(
  '01-categories.sql',
  `INSERT INTO public.categories (organization_id, name, description) VALUES\n` +
    categories.map(c => `  (${lit(org)}, ${lit(c.name)}, ${lit(c.description)})`).join(',\n') +
    `\nON CONFLICT (organization_id, name) DO NOTHING;\n`
)

const products = all(`
  SELECT p.*, c.name AS category_name FROM products p
  LEFT JOIN categories c ON c.id = p.category_id
  ORDER BY p.name, p.barcode`)
const COLS = [
  'id', 'name', 'description', 'barcode', 'category_name', 'active', 'price', 'dci', 'dosage',
  'dosage_form', 'presentation', 'laboratory', 'therapeutic_class', 'ppv_cents',
  'hospital_price_cents', 'practiced_price_cents', 'reimbursement_rate', 'is_generic',
  'is_medicine', 'requires_prescription', 'stock', 'low_stock_threshold', 'source', 'source_ref',
  'composition', 'atc_code', 'market_status', 'tableau', 'product_nature', 'is_reimbursable', 'notice_url'
]
const BOOLS = new Set(['active', 'is_generic', 'is_medicine', 'requires_prescription', 'is_reimbursable'])
const TYPES = { id: 'uuid', active: 'boolean', is_generic: 'boolean', is_reimbursable: 'boolean', is_medicine: 'boolean', requires_prescription: 'boolean', price: 'numeric', ppv_cents: 'integer', hospital_price_cents: 'integer', practiced_price_cents: 'integer', reimbursement_rate: 'integer', stock: 'integer', low_stock_threshold: 'integer' }
const row = p =>
  '  (' +
  COLS.map(c => {
    if (c === 'id') return lit(remoteId(p.source_ref || p.barcode || p.id))
    return BOOLS.has(c) ? bool(p[c]) : lit(p[c])
  }).join(', ') +
  ')'

// Sans type explicite, Postgres lit les VALUES comme du texte : on caste dans le SELECT.
const target = COLS.filter(c => !['id', 'category_name'].includes(c))
const cast = c => `v.${c}${TYPES[c] ? `::${TYPES[c]}` : ''}`
for (let i = 0; i < products.length; i += CHUNK) {
  const chunk = products.slice(i, i + CHUNK)
  const n = String(files.length + 1).padStart(2, '0')
  write(
    `${n}-products.sql`,
    [
      `INSERT INTO public.products (id, organization_id, category_id, ${target.join(', ')})`,
      `SELECT ${cast('id')}, ${lit(org)}::uuid, c.id, ${target.map(cast).join(', ')}`,
      'FROM (VALUES',
      chunk.map(row).join(',\n'),
      `) AS v(${COLS.join(', ')})`,
      `LEFT JOIN public.categories c ON c.organization_id = ${lit(org)}::uuid AND c.name = v.category_name`,
      'ON CONFLICT DO NOTHING; -- id ou code-barres déjà présent : on garde la fiche existante',
      ''
    ].join('\n')
  )
}

console.log(`✅ ${categories.length} catégories, ${products.length} produits → ${outDir}`)
console.log('Appliquer, dans l’ordre :')
for (const f of files) console.log(`  supabase db query --linked -f "${path.join(outDir, f)}"`)
