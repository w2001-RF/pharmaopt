import { describe, expect, it } from 'vitest'
import { canPos, checkDiscount, computeTotals, effectivePosRole, newInvoiceNumber, normalizePosSettings, planStock } from './posRules.js'

describe('roles and rights', () => {
  it('maps local roles and keeps pharmacy roles', () => {
    expect(effectivePosRole({ membershipRole: 'cashier', profileRole: 'manager' })).toBe('cashier')
    expect(effectivePosRole({ profileRole: 'manager' })).toBe('owner')
    expect(effectivePosRole({ profileRole: 'agent' })).toBe('cashier')
    expect(effectivePosRole({})).toBeNull()
  })

  it('follows the pharmacy settings, owner always allowed', () => {
    const settings = { sell_roles: ['cashier'], discount_roles: [], cancel_roles: ['manager'] }
    expect(canPos('sell', 'cashier', settings)).toBe(true)
    expect(canPos('sell', 'manager', settings)).toBe(false)
    expect(canPos('cancel', 'manager', settings)).toBe(true)
    expect(canPos('discount', 'owner', settings)).toBe(true)
    expect(canPos('sell', null, settings)).toBe(false)
  })

  it('cleans stored settings (JSON text from SQLite, unknown roles, bounds)', () => {
    expect(normalizePosSettings({ sell_roles: '["cashier","hacker","cashier"]', max_discount_percent: 250 }))
      .toMatchObject({ sell_roles: ['cashier'], max_discount_percent: 100 })
  })
})

describe('amounts and discount', () => {
  it('computes totals in DH with 2 decimals', () => {
    expect(computeTotals([{ quantity: 2, unit_price: 13.1 }, { quantity: 1, unit_price: 0.35 }], 1.5))
      .toEqual({ subtotal: 26.55, discount: 1.5, total: 25.05 })
  })

  it('checks discount right and ceiling', () => {
    const settings = { discount_roles: ['manager'], max_discount_percent: 10 }
    expect(checkDiscount({ discount: 0, subtotal: 100, role: 'cashier', settings })).toBeNull()
    expect(checkDiscount({ discount: 5, subtotal: 100, role: 'cashier', settings })).toBe('discountNotAllowed')
    expect(checkDiscount({ discount: 10, subtotal: 100, role: 'manager', settings })).toBeNull()
    expect(checkDiscount({ discount: 11, subtotal: 100, role: 'manager', settings })).toBe('discountTooHigh')
    expect(checkDiscount({ discount: 50, subtotal: 100, role: 'owner', settings })).toBeNull()
    expect(checkDiscount({ discount: 120, subtotal: 100, role: 'owner', settings })).toBe('discountRange')
  })
})

describe('planStock', () => {
  const products = new Map([['known', { stock: 5 }], ['unknown', { stock: null }], ['short', { stock: 1 }]])

  it('only moves products whose stock is known, summing repeated lines', () => {
    const { moves, errors } = planStock([
      { product_id: 'known', product_name: 'A', quantity: 2 },
      { product_id: 'known', product_name: 'A', quantity: 3 },
      { product_id: 'unknown', product_name: 'B', quantity: 40 }
    ], products)
    expect(moves).toEqual([{ product_id: 'known', quantity: 5 }])
    expect(errors).toEqual([])
  })

  it('blocks a sale above a known stock instead of going negative', () => {
    const { errors } = planStock([{ product_id: 'short', product_name: 'C', quantity: 2 }], products)
    expect(errors).toEqual([{ product_name: 'C', available: 1, requested: 2 }])
  })
})

it('builds sortable invoice numbers', () => {
  expect(newInvoiceNumber(new Date(2026, 11, 6, 9, 5, 7), () => 0.042)).toBe('F-20261206-090507-042')
  expect(newInvoiceNumber(new Date(2026, 11, 6, 9, 5, 7), () => 0.042, 'A1B2')).toBe('F-20261206-090507-A1B2-042')
})
