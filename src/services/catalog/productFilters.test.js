import { describe, expect, it } from 'vitest'
import { countActiveFilters, emptyProductFilters, filterProducts, matchesProductSearch, productSearchOrFilter } from './productFilters.js'

describe('matchesProductSearch', () => {
  const otrivine = { name: 'OTRIVINE 0.1 % — 1 FLACON 10 ML', dci: 'Xylométazoline', laboratory: 'GSK', atc_code: 'R01AA07', barcode: '6118000220138' }

  it('matches name, DCI, laboratory, ATC prefix and barcode, ignoring case and accents', () => {
    expect(matchesProductSearch(otrivine, 'otrivine')).toBe(true)
    expect(matchesProductSearch(otrivine, 'xylometazoline')).toBe(true)
    expect(matchesProductSearch(otrivine, 'gsk')).toBe(true)
    expect(matchesProductSearch(otrivine, 'r01')).toBe(true)
    expect(matchesProductSearch(otrivine, 'AA07')).toBe(false) // ATC : préfixe seulement
    expect(matchesProductSearch(otrivine, ' 6118000220138 ')).toBe(true)
    expect(matchesProductSearch(otrivine, 'doliprane')).toBe(false)
    expect(matchesProductSearch(otrivine, '')).toBe(true)
  })
})

describe('productSearchOrFilter', () => {
  it('returns null for an empty term', () => {
    expect(productSearchOrFilter('  ')).toBeNull()
  })

  it('searches the same columns server-side, with an accent-free variant', () => {
    expect(productSearchOrFilter('décon')).toBe([
      'name.ilike."%décon%"', 'dci.ilike."%décon%"', 'laboratory.ilike."%décon%"', 'atc_code.ilike."décon%"', 'barcode.ilike."%décon%"',
      'name.ilike."%decon%"', 'dci.ilike."%decon%"', 'laboratory.ilike."%decon%"', 'atc_code.ilike."decon%"', 'barcode.ilike."%decon%"'
    ].join(','))
  })

  it('escapes LIKE wildcards and PostgREST reserved characters', () => {
    const filter = productSearchOrFilter('50%_a,(b)"*')
    expect(filter.split(',dci.')[0]).toBe('name.ilike."%50\\\\%\\\\_a,(b)\\"\\\\*%"')
  })
})

const items = [
  { id: 'a', category_id: 'med', price: 14, stock: 2, dosage: '1 G', dci: 'PARACETAMOL', is_reimbursable: 1, is_generic: 0 },
  { id: 'b', category_id: 'med', price: 32.7, stock: null, dosage: '500 MG', dci: 'AMOXICILLINE', is_reimbursable: 0, is_generic: 1 },
  { id: 'c', category_id: 'para', price: 95, stock: 40, dosage: null, dci: null, is_reimbursable: null, is_generic: null },
  { id: 'd', category_id: null, price: 5.1, stock: 0, dosage: '500 mg', dci: 'Paracétamol', is_reimbursable: true, is_generic: true }
]
const isLowStock = p => p.stock !== null && p.stock <= 5
const run = criteria => filterProducts(items, { ...emptyProductFilters(), ...criteria }, { isLowStock }).map(p => p.id)

describe('filterProducts', () => {
  it('keeps everything without criteria', () => {
    expect(run({})).toEqual(['a', 'b', 'c', 'd'])
    expect(countActiveFilters(emptyProductFilters())).toBe(0)
  })

  it('filters by category, including "no category"', () => {
    expect(run({ categoryId: 'med' })).toEqual(['a', 'b'])
    expect(run({ categoryId: 'none' })).toEqual(['d'])
  })

  it('filters by price interval, bounds included, comma decimals accepted', () => {
    expect(run({ priceMin: '14', priceMax: '32,70' })).toEqual(['a', 'b'])
    expect(run({ priceMax: 10 })).toEqual(['d'])
  })

  it('low stock never includes unknown stock', () => {
    expect(run({ lowStock: true })).toEqual(['a', 'd'])
  })

  it('matches dosage ignoring case and spaces, and DCI ignoring accents', () => {
    expect(run({ dosage: '500mg' })).toEqual(['b', 'd'])
    expect(run({ dci: 'paracetamol' })).toEqual(['a', 'd'])
  })

  it('filters reimbursable and generic as yes / no / unknown', () => {
    expect(run({ reimbursable: 'yes' })).toEqual(['a', 'd'])
    expect(run({ reimbursable: 'no' })).toEqual(['b'])
    expect(run({ reimbursable: 'unknown' })).toEqual(['c'])
    expect(run({ generic: 'yes', reimbursable: 'yes' })).toEqual(['d'])
  })

  it('counts active criteria', () => {
    expect(countActiveFilters({ ...emptyProductFilters(), lowStock: true, dci: 'x', generic: 'no' })).toBe(3)
  })
})
