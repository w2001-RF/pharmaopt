import { describe, expect, it } from 'vitest'
import {
  buildSalesEntry, buildCorrection, buildCancellation, buildCreationAudit,
  parseSaleDate, parseQuantity, resolveDatePrecision,
  filterEntries, sortEntries, summarizeByDay, dataQuality,
  normalizeSearchText, suggestProducts, planImport, mapImportRow, entriesToExportRows
} from './salesEntries.js'

const NOW = new Date('2026-12-06T10:00:00')
const ctx = { userId: 'user-1', now: NOW }

function entry(overrides = {}) {
  const { entry: built } = buildSalesEntry({ label: 'Doliprane 1000', price: '25,50', ...overrides }, ctx)
  return { id: overrides.id || 'e1', ...built }
}

describe('buildSalesEntry', () => {
  it('records only the label and the price, nothing invented', () => {
    const { entry: e, errors } = buildSalesEntry({ label: '  Doliprane   1000 ', price: '25,50' }, ctx)
    expect(errors).toEqual({})
    expect(e).toMatchObject({
      label: 'Doliprane 1000',
      price_cents: 2550,
      quantity: null,
      sale_date: null,
      sale_date_precision: 'inconnue',
      product_id: null,
      status: 'active',
      entered_by: 'user-1',
      entered_at: NOW.toISOString()
    })
  })

  it('never pre-fills the quantity with 1', () => {
    expect(buildSalesEntry({ label: 'x', price: '10' }, ctx).entry.quantity).toBeNull()
    expect(buildSalesEntry({ label: 'x', price: '10', quantity: '' }, ctx).entry.quantity).toBeNull()
    expect(buildSalesEntry({ label: 'x', price: '10', quantity: '3' }, ctx).entry.quantity).toBe(3)
  })

  it('does not derive the sale date from the entry timestamp', () => {
    const { entry: e } = buildSalesEntry({ label: 'x', price: '10' }, ctx)
    expect(e.sale_date).toBeNull()
    expect(e.sale_date_precision).toBe('inconnue')
  })

  it('keeps the requested precision when a date is given', () => {
    const { entry: e } = buildSalesEntry({ label: 'x', price: '10', sale_date: '2026-12-01', sale_date_precision: 'approximative' }, ctx)
    expect(e).toMatchObject({ sale_date: '2026-12-01', sale_date_precision: 'approximative' })
    expect(buildSalesEntry({ label: 'x', price: '10', sale_date: '01/12/2026' }, ctx).entry.sale_date_precision).toBe('jour')
  })

  it('accepts free Arabic labels', () => {
    const { entry: e, errors } = buildSalesEntry({ label: 'دواء الكحة', price: '١٢٫٥٠' }, ctx)
    expect(errors).toEqual({})
    expect(e.label).toBe('دواء الكحة')
    expect(e.price_cents).toBe(1250)
  })

  it.each([
    [{ label: '', price: '10' }, 'label'],
    [{ label: 'x', price: '' }, 'price'],
    [{ label: 'x', price: '0' }, 'price'],
    [{ label: 'x', price: '-3' }, 'price'],
    [{ label: 'x', price: '12,345' }, 'price'],
    [{ label: 'x', price: 'abc' }, 'price'],
    [{ label: 'x', price: '10', quantity: '0' }, 'quantity'],
    [{ label: 'x', price: '10', quantity: '1,5' }, 'quantity'],
    [{ label: 'x', price: '10', sale_date: '2026-02-30' }, 'sale_date'],
    [{ label: 'x', price: '10', sale_date: '2026-12-07' }, 'sale_date'],
    [{ label: 'x', price: '10', sale_date: '2026-12-01', sale_date_precision: 'inconnue' }, 'sale_date_precision']
  ])('rejects invalid input %o', (input, field) => {
    const { entry: e, errors } = buildSalesEntry(input, ctx)
    expect(e).toBeNull()
    expect(errors).toHaveProperty(field)
  })

  it('requires an identified user', () => {
    expect(buildSalesEntry({ label: 'x', price: '10' }, { now: NOW }).errors).toHaveProperty('entered_by')
  })

  it('keeps two identical lines as two observations', () => {
    const a = buildSalesEntry({ label: 'Doliprane', price: '25' }, ctx).entry
    const b = buildSalesEntry({ label: 'Doliprane', price: '25' }, ctx).entry
    const entries = [{ ...a, id: '1' }, { ...b, id: '2' }]
    expect(filterEntries(entries)).toHaveLength(2)
    expect(summarizeByDay(entries)[0]).toMatchObject({ lines: 2, amount_cents: 5000 })
  })
})

describe('parsers', () => {
  it('parses dates in ISO and notebook formats', () => {
    expect(parseSaleDate('2026-01-05').value).toBe('2026-01-05')
    expect(parseSaleDate('5/1/2026').value).toBe('2026-01-05')
    expect(parseSaleDate('').value).toBeNull()
    expect(parseSaleDate('hier').error).toBe('date_invalid')
  })

  it('parses optional quantities', () => {
    expect(parseQuantity(undefined)).toEqual({ value: null, error: null })
    expect(parseQuantity('2')).toEqual({ value: 2, error: null })
    expect(parseQuantity('-1').error).toBe('quantity_invalid')
  })

  it('resolves date precision consistently', () => {
    expect(resolveDatePrecision(null, 'jour').value).toBe('inconnue')
    expect(resolveDatePrecision('2026-01-01', undefined).value).toBe('jour')
  })
})

describe('corrections and cancellation', () => {
  it('records old and new values for a correction', () => {
    const existing = entry()
    const { patch, audit, errors } = buildCorrection(existing, { price: '26' }, { userId: 'boss', reason: 'faute de frappe', now: NOW })
    expect(errors).toEqual({})
    expect(patch).toEqual({ price_cents: 2600 })
    expect(audit).toMatchObject({ entity: 'sales_entries', entity_id: 'e1', action: 'update', performed_by: 'boss', reason: 'faute de frappe' })
    expect(JSON.parse(audit.old_values)).toEqual({ price_cents: 2550 })
    expect(JSON.parse(audit.new_values)).toEqual({ price_cents: 2600 })
  })

  it('recomputes precision when the date is removed', () => {
    const existing = entry({ sale_date: '2026-12-01' })
    const { patch } = buildCorrection(existing, { sale_date: '' }, { userId: 'boss', now: NOW })
    expect(patch).toEqual({ sale_date: null, sale_date_precision: 'inconnue' })
  })

  it('refuses empty corrections and corrections of cancelled entries', () => {
    const existing = entry()
    expect(buildCorrection(existing, { label: 'Doliprane 1000' }, { userId: 'u', now: NOW }).errors).toEqual({ changes: 'no_changes' })
    expect(buildCorrection({ ...existing, status: 'annulee' }, { price: '1' }, { userId: 'u', now: NOW }).errors).toEqual({ status: 'cancelled' })
  })

  it('cancels without deleting and requires a reason', () => {
    const existing = entry()
    expect(buildCancellation(existing, { userId: 'u', reason: ' ', now: NOW }).errors).toEqual({ reason: 'reason_required' })
    const { patch, audit } = buildCancellation(existing, { userId: 'u', reason: 'doublon de saisie', now: NOW })
    expect(patch).toEqual({ status: 'annulee' })
    expect(audit.action).toBe('cancel')
    expect(buildCancellation({ ...existing, status: 'annulee' }, { userId: 'u', reason: 'x' }).errors).toEqual({ status: 'cancelled' })
  })

  it('builds a creation audit with initial values', () => {
    const audit = buildCreationAudit(entry(), { userId: 'u', now: NOW })
    expect(audit.action).toBe('create')
    expect(JSON.parse(audit.new_values)).toMatchObject({ label: 'Doliprane 1000', price_cents: 2550, quantity: null })
  })
})

describe('search and summaries', () => {
  const entries = [
    { ...entry({ id: 'a', sale_date: '2026-12-01' }), id: 'a' },
    { ...entry({ id: 'b', label: 'Éfferalgan', price: '18', sale_date: '2026-12-02', sale_date_precision: 'approximative' }), id: 'b', product_id: 'p1' },
    { ...entry({ id: 'c', label: 'شراب السعال', price: '40' }), id: 'c' },
    { ...entry({ id: 'd', label: 'Annulé', price: '5' }), id: 'd', status: 'annulee' }
  ]

  it('ignores accents and Arabic letter variants', () => {
    expect(normalizeSearchText('Éfferalgan')).toBe('efferalgan')
    expect(normalizeSearchText('صيدلِيَّة')).toBe(normalizeSearchText('صيدليه'))
    expect(normalizeSearchText('إسعاف')).toBe(normalizeSearchText('اسعاف'))
    expect(filterEntries(entries, { text: 'efferal' }).map(e => e.id)).toEqual(['b'])
    expect(filterEntries(entries, { text: 'السعال' }).map(e => e.id)).toEqual(['c'])
  })

  it('filters by date range, link, price and status', () => {
    expect(filterEntries(entries, { dateFrom: '2026-12-02' }).map(e => e.id)).toEqual(['b'])
    expect(filterEntries(entries, { dateFrom: '2026-12-02', includeUnknownDates: true }).map(e => e.id)).toEqual(['b', 'c'])
    expect(filterEntries(entries, { link: 'unlinked' }).map(e => e.id)).toEqual(['a', 'c'])
    expect(filterEntries(entries, { priceMinCents: 2000, priceMaxCents: 3000 }).map(e => e.id)).toEqual(['a'])
    expect(filterEntries(entries, { status: 'annulee' }).map(e => e.id)).toEqual(['d'])
    expect(filterEntries(entries, { status: 'all' })).toHaveLength(4)
  })

  it('sorts unknown dates last', () => {
    expect(sortEntries(entries).map(e => e.id)).toEqual(['b', 'a', 'c', 'd'])
  })

  it('summarises recorded lines per day, excluding cancelled ones', () => {
    expect(summarizeByDay(entries)).toEqual([
      { day: '2026-12-02', lines: 1, amount_cents: 1800, approximate: 1 },
      { day: '2026-12-01', lines: 1, amount_cents: 2550, approximate: 0 },
      { day: null, lines: 1, amount_cents: 4000, approximate: 0 }
    ])
  })

  it('reports data quality ratios', () => {
    const q = dataQuality(entries)
    expect(q).toMatchObject({ total: 3, amount_cents: 8350, linked: 1, dated: 2, exactDate: 1, withQuantity: 0 })
    expect(q.linkedRatio).toBeCloseTo(1 / 3)
  })
})

describe('product suggestions', () => {
  const products = [
    { id: '1', name: 'Doliprane 1000 mg comprimés' },
    { id: '2', name: 'Dolirhume' },
    { id: '3', name: 'Smecta' },
    { id: '4', name: 'Doliprane 500', active: 0 }
  ]

  it('suggests close products and skips inactive ones', () => {
    const suggestions = suggestProducts('doliprane', products)
    expect(suggestions[0].product.id).toBe('1')
    expect(suggestions.map(s => s.product.id)).not.toContain('4')
    expect(suggestions.map(s => s.product.id)).not.toContain('3')
  })

  it('returns nothing for an empty label', () => {
    expect(suggestProducts('  ', products)).toEqual([])
  })
})

describe('historical import', () => {
  const base = { userId: 'u', batchId: 'batch-1', fileName: 'carnet.csv', now: NOW }

  it('maps French, English and Arabic headers', () => {
    expect(mapImportRow({ 'Libellé': 'A', 'Prix': '10', 'Date': '01/12/2026', 'Quantité': '' })).toMatchObject({ label: 'A', price: '10', sale_date: '01/12/2026', quantity: '' })
    expect(mapImportRow({ 'الدواء': 'ب', 'الثمن': '5' })).toMatchObject({ label: 'ب', price: '5' })
  })

  it('keeps identical rows without reference as distinct observations', () => {
    const rows = [{ libelle: 'A', prix: '10' }, { libelle: 'A', prix: '10' }]
    const { valid, rejected } = planImport(rows, base)
    expect(rejected).toEqual([])
    expect(valid.map(v => v.source_ref)).toEqual(['carnet.csv #2', 'carnet.csv #3'])
    expect(valid.every(v => v.import_batch_id === 'batch-1' && v.quantity === null)).toBe(true)
  })

  it('detects duplicates by source reference, not by content', () => {
    const rows = [
      { libelle: 'A', prix: '10', ref: 'p1-l1' },
      { libelle: 'B', prix: '12', ref: 'P1-L1' },
      { libelle: 'C', prix: '15', ref: 'p1-l2' }
    ]
    const { valid, rejected } = planImport(rows, { ...base, existingRefs: new Set(['p1-l2']) })
    expect(valid.map(v => v.label)).toEqual(['A'])
    expect(rejected.map(r => r.errors.source_ref)).toEqual(['duplicate_in_file', 'already_imported'])
  })

  it('reports invalid rows with their line number and skips blank rows', () => {
    const { valid, rejected } = planImport([{ libelle: '', prix: '10' }, { libelle: '', prix: '' }, { libelle: 'Z', prix: '3' }], base)
    expect(valid).toHaveLength(1)
    expect(rejected).toEqual([{ row: 2, errors: { label: 'label_required' }, source: { libelle: '', prix: '10' } }])
  })
})

describe('export', () => {
  it('keeps unknown values empty and prices in DH', () => {
    const [row] = entriesToExportRows([entry()], { usersById: { 'user-1': { full_name: 'Pharmacien' } } })
    expect(row).toMatchObject({ date_vente: '', quantite: '', prix_dh: '25.50', precision_date: 'inconnue', saisi_par: 'Pharmacien' })
  })
})
