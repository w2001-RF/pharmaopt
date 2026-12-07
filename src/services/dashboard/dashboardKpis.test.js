import { describe, expect, it } from 'vitest'
import { catalogKpis, eventDay, journalKpis, lastDays, percentChange, salesKpis, toCents } from './dashboardKpis.js'

const NOW = new Date(2026, 11, 7, 15, 0) // 7 déc. 2026, 15 h (heure locale)
const at = (d, h = 10) => new Date(2026, 11, d, h).toISOString()

describe('helpers', () => {
  it('converts amounts to integer cents', () => {
    expect(toCents('12.345')).toBe(1235)
    expect(toCents(0.1 + 0.2)).toBe(30)
    expect(toCents(null)).toBe(0)
    expect(toCents('abc')).toBe(0)
  })
  it('reads SQLite timestamps without zone as UTC', () => {
    expect(eventDay('2026-12-07 10:00:00')).toBe(eventDay('2026-12-07T10:00:00Z'))
    expect(eventDay(null)).toBeNull()
    expect(eventDay('nope')).toBeNull()
  })
  it('lists the last 7 local days ending today', () => {
    expect(lastDays(NOW, 7)).toEqual(['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07'])
    expect(lastDays(new Date(2026, 2, 2), 3)).toEqual(['2026-02-28', '2026-03-01', '2026-03-02'])
  })
  it('gives no percentage when the base is zero', () => {
    expect(percentChange(150, 100)).toBe(50)
    expect(percentChange(50, 0)).toBeNull()
  })
})

describe('salesKpis', () => {
  const invoices = [
    { id: 'a', created_at: at(7), total_amount: 100, paid_amount: 100, discount_amount: 5, payment_method: 'cash', status: 'paid' },
    { id: 'b', created_at: at(7, 11), total_amount: '50.50', paid_amount: 20, discount_amount: 0, payment_method: 'credit', status: 'pending' },
    { id: 'c', created_at: at(6), total_amount: 80, paid_amount: 80, payment_method: 'card', status: 'paid' },
    { id: 'd', created_at: at(7), total_amount: 999, paid_amount: 999, payment_method: 'cash', status: 'cancelled', cancelled_at: at(7, 12) },
    { id: 'e', created_at: new Date(2026, 10, 30, 10).toISOString(), total_amount: 40, paid_amount: 40, payment_method: 'cash', status: 'paid' }
  ]
  const items = [
    { invoice_id: 'a', product_id: 'p1', product_name: 'Doliprane', quantity: 2, returned_quantity: 1, total_price: 60 },
    { invoice_id: 'a', product_id: 'p2', product_name: 'Smecta', quantity: 1, total_price: 40 },
    { invoice_id: 'c', product_id: 'p1', product_name: 'Doliprane', quantity: 1, total_price: 30 },
    { invoice_id: 'd', product_id: 'p3', product_name: 'Annulé', quantity: 9, total_price: 999 },
    { invoice_id: 'e', product_id: 'p4', product_name: 'Novembre', quantity: 1, total_price: 40 }
  ]
  const k = salesKpis({ invoices, items, now: NOW })

  it('counts today, yesterday and the month without cancelled tickets', () => {
    expect(k.today).toMatchObject({ tickets: 2, revenueCents: 15050, discountCents: 500, avgBasketCents: 7525 })
    expect(k.yesterday).toMatchObject({ tickets: 1, revenueCents: 8000 })
    expect(k.today.change).toBe(88)
    expect(k.month).toMatchObject({ tickets: 3, revenueCents: 23050, cancelled: 1, cancelledCents: 99900, returnedUnits: 1 })
  })
  it('splits today by payment method and tracks what is still due', () => {
    expect(k.paymentsToday).toMatchObject({ cash: 10000, credit: 5050, card: 0 })
    expect(k.outstanding).toEqual({ count: 1, cents: 3050 })
  })
  it('builds a 7-day series ending today', () => {
    expect(k.week).toHaveLength(7)
    expect(k.week.at(-1)).toEqual({ day: '2026-12-07', tickets: 2, revenueCents: 15050 })
    expect(k.week.at(-2)).toEqual({ day: '2026-12-06', tickets: 1, revenueCents: 8000 })
  })
  it('ranks this month’s products by revenue, net of returns, ignoring cancelled and older tickets', () => {
    expect(k.topProducts).toEqual([
      { productId: 'p1', name: 'Doliprane', units: 2, revenueCents: 9000 },
      { productId: 'p2', name: 'Smecta', units: 1, revenueCents: 4000 }
    ])
  })
  it('handles no data', () => {
    const empty = salesKpis({ invoices: [], now: NOW })
    expect(empty.today).toMatchObject({ tickets: 0, revenueCents: 0, avgBasketCents: 0, change: null })
    expect(empty.topProducts).toEqual([])
  })
})

describe('journalKpis', () => {
  it('separates entry day, sale month and data-quality counts', () => {
    const entries = [
      { status: 'active', entered_at: at(7), sale_date: '2026-12-07', sale_date_precision: 'jour', price_cents: 2550, product_id: 'p1', quantity: 1 },
      { status: 'active', entered_at: at(7), sale_date: null, sale_date_precision: 'inconnue', price_cents: 1000, product_id: null, quantity: null },
      { status: 'active', entered_at: at(1), sale_date: '2026-12-01', sale_date_precision: 'approximative', price_cents: 500, product_id: 'p2', quantity: null },
      { status: 'active', entered_at: at(7), sale_date: '2026-11-20', sale_date_precision: 'jour', price_cents: 700, product_id: 'p2', quantity: 2 },
      { status: 'annulee', entered_at: at(7), sale_date: '2026-12-07', sale_date_precision: 'jour', price_cents: 9999 }
    ]
    expect(journalKpis(entries, NOW)).toEqual({
      todayLines: 3, todayAmount: 4250, monthLines: 2, monthAmount: 3050,
      unlinked: 1, undated: 1, approximate: 1, unknownQuantity: 2, total: 4
    })
  })
})

describe('catalogKpis', () => {
  it('counts what is missing without treating unknown stock as zero', () => {
    const products = [
      { barcode: '611', price: 10, category_id: 'c', stock: 5, low_stock_threshold: 10 },
      { barcode: '', price: 0, category_id: null, stock: null, source: 'cnops-2014' },
      { barcode: null, price: 12, category_id: 'c', stock: -2 },
      { barcode: '612', price: 9, category_id: 'c', stock: 0, active: false }
    ]
    expect(catalogKpis(products)).toEqual({
      total: 3, missingBarcode: 2, missingPrice: 1, missingCategory: 1,
      unknownStock: 1, negativeStock: 1, lowStock: 1, oldReferencePrice: 1
    })
  })
})
