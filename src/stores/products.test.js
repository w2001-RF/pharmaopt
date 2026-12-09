import { describe, expect, it } from 'vitest'
import { isLowStock, isDuplicateKeyError } from './products.js'

describe('isDuplicateKeyError', () => {
  it('recognises Postgres and SQLite unique violations', () => {
    expect(isDuplicateKeyError({ code: '23505', message: 'duplicate key value violates unique constraint "products_org_barcode_key"' })).toBe(true)
    expect(isDuplicateKeyError(new Error('UNIQUE constraint failed: products.barcode'))).toBe(true)
    expect(isDuplicateKeyError(new Error('network down'))).toBe(false)
    expect(isDuplicateKeyError(null)).toBe(false)
  })
})


describe('isLowStock', () => {
  it('uses the app threshold when no product override exists', () => {
    expect(isLowStock({ stock: 9 })).toBe(true)
    expect(isLowStock({ stock: 10 })).toBe(false)
  })

  it('uses the product-specific threshold when provided', () => {
    expect(isLowStock({ stock: 4, low_stock_threshold: 5 })).toBe(true)
    expect(isLowStock({ stock: 5, low_stock_threshold: 5 })).toBe(false)
  })

  it('does not alert on unknown stock (never assume zero)', () => {
    expect(isLowStock({})).toBe(false)
    expect(isLowStock({ stock: null })).toBe(false)
    expect(isLowStock({ stock: 0 })).toBe(true)
  })
})
