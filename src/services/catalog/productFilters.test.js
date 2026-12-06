import { describe, expect, it } from 'vitest'
import { countActiveFilters, emptyProductFilters, filterProducts } from './productFilters.js'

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
