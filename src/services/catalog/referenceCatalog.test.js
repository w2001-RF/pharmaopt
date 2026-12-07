// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import initSqlJs from 'sql.js'
import { displayName, mapReferenceRow, mapReferenceRows, parseRate, priceToCents, stableProductId, formatDosage } from './referenceCatalog.js'

const row = {
  CODE: '6118000040972', NOM: 'DOLIPRANE 1 G', DCI1: 'PARACETAMOL', DOSAGE1: '1', UNITE_DOSAGE1: 'G',
  FORME: 'COMPRIME', PRESENTATION: '1 BOITE 10 COMPRIME', PPV: 14, PH: 8.7, PRIX_BR: 14,
  PRINCEPS_GENERIQUE: 'P', TAUX_REMBOURSEMENT: '70%'
}

describe('referenceCatalog', () => {
  it('maps an official row without inventing anything', () => {
    const { product } = mapReferenceRow(row)
    expect(product).toMatchObject({
      name: 'DOLIPRANE 1 G — 1 BOITE 10 COMPRIME',
      barcode: '6118000040972',
      price: 14,
      ppv_cents: 1400,
      hospital_price_cents: 870,
      reimbursement_rate: 70,
      is_reimbursable: 1,
      is_generic: 0,
      stock: null,
      source: 'cnops-2014'
    })
  })

  it('keeps unknown values empty', () => {
    const { product } = mapReferenceRow({ ...row, PH: 0, DCI1: '  ', TAUX_REMBOURSEMENT: null, PRINCEPS_GENERIQUE: null })
    expect(product).toMatchObject({ hospital_price_cents: null, dci: null, reimbursement_rate: null, is_reimbursable: null, is_generic: null })
  })

  it('reads a 0 % rate as "not reimbursed", not as unknown', () => {
    const { product } = mapReferenceRow({ ...row, TAUX_REMBOURSEMENT: '0%' })
    expect(product).toMatchObject({ reimbursement_rate: 0, is_reimbursable: 0 })
  })

  it('skips hospital-only medicines (no PPV) and invalid barcodes', () => {
    expect(mapReferenceRow({ ...row, PPV: 0 })).toEqual({ skipped: 'sans PPV (usage hospitalier)' })
    expect(mapReferenceRow({ ...row, CODE: 'ABC' })).toEqual({ skipped: 'code-barres invalide' })
  })

  it('does not merge duplicate barcodes', () => {
    const { products, skipped } = mapReferenceRows([row, { ...row, NOM: 'AUTRE' }])
    expect(products).toHaveLength(1)
    expect(skipped).toEqual({ 'code-barres en double': 1 })
  })

  it('builds distinct, readable names', () => {
    expect(displayName({ NOM: 'ZELDOX', DOSAGE1: '40', UNITE_DOSAGE1: 'MG', PRESENTATION: '1 BOITE 14 GELULE' })).toBe('ZELDOX 40 MG — 1 BOITE 14 GELULE')
    expect(formatDosage({ DOSAGE1: '500 / 150', UNITE_DOSAGE1: 'MG / MG' })).toBe('500 MG / 150 MG')
  })

  it('parses prices and rates', () => {
    expect(priceToCents(12.85)).toBe(1285)
    expect(priceToCents('12,50')).toBe(1250)
    expect(priceToCents(0)).toBeNull()
    expect(parseRate('70%')).toBe(70)
    expect(parseRate('abc')).toBeNull()
  })

  it('derives a stable UUID from the barcode', async () => {
    const id = await stableProductId('6118000040972')
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(await stableProductId('6118000040972')).toBe(id)
  })
})

// PHARMAOPT_DB_PATH : base générée ailleurs (la CI la construit dans un fichier temporaire).
const dbPath = path.resolve(process.cwd(), process.env.PHARMAOPT_DB_PATH || 'data/pharmaopt.db')

describe('data/pharmaopt.db (fichier livré)', () => {
  it('contains the reference catalogue, its provenance and an empty journal', async () => {
    const SQL = await initSqlJs({ locateFile: f => path.resolve(process.cwd(), 'node_modules/sql.js/dist', f) })
    const db = new SQL.Database(readFileSync(dbPath))
    const one = sql => db.exec(sql)[0]?.values?.[0]?.[0]
    const meta = Object.fromEntries(db.exec('SELECT key, value FROM app_meta')[0].values)
    expect(meta).toMatchObject({ catalog_source: 'cnops-2014', catalog_price_year: '2014' })
    // CNOPS 2014, mis à jour (source 'ammps') ou complété par la base AMMPS quand elle a été téléchargée.
    const total = Number(meta.catalog_product_count)
    expect(one('SELECT COUNT(*) FROM products')).toBe(total)
    expect(one("SELECT COUNT(*) FROM products WHERE source IN ('cnops-2014', 'ammps')")).toBe(total)
    expect(one("SELECT COUNT(*) FROM products WHERE source_ref LIKE 'ammps:%'")).toBe(Number(meta.ammps_added || 0))
    expect(one('SELECT COUNT(*) FROM products WHERE stock IS NOT NULL')).toBe(0)
    expect(one('SELECT COUNT(*) FROM products WHERE ppv_cents IS NULL OR ppv_cents <= 0')).toBe(0)
    expect(one('SELECT COUNT(*) FROM sales_entries')).toBe(0)
    expect(one('SELECT COUNT(*) FROM audit_log')).toBe(0)
    expect(one('PRAGMA integrity_check')).toBe('ok')
    db.close()
  })
})
