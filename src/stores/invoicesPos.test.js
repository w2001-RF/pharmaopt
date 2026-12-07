import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useInvoicesStore, toPosError } from './invoices.js'
import { usePosSettingsStore } from './posSettings.js'
import { useAuthStore } from './auth.js'
import { db } from '../services/database/index.js'

const seed = () => db._write({
  profiles: [], categories: [], clients: [{ id: 'c1', name: 'Mme Alaoui', discount_percent: 0 }],
  products: [
    { id: 'known', name: 'Doliprane 1000', price: 25.3, stock: 5, barcode: '6118000040972' },
    { id: 'unknown', name: 'Smecta', price: 33.2, stock: null, barcode: null },
    { id: 'short', name: 'Augmentin', price: 80, stock: 1, barcode: '611' }
  ],
  invoices: [], invoice_items: [], payments: [], stock_adjustments: [], audit_log: [], pos_settings: []
})

describe('caisse : encaissement local', () => {
  let store, auth

  beforeEach(async () => {
    localStorage.clear()
    seed()
    setActivePinia(createPinia())
    auth = useAuthStore()
    auth.user = { id: 'agent-1', role: 'agent', fullName: 'Caissier' } // agent → caissier
    store = useInvoicesStore()
    store.newDraft()
  })

  const product = id => db.findById('products', id)

  it('decrements only a known stock and keeps an unknown stock unknown', async () => {
    await store.addProduct(await product('known'))
    await store.addProduct(await product('known'))
    await store.addProduct(await product('unknown'))
    const invoice = await store.validate({ paid_amount: 100, payment_method: 'cash' })

    expect(invoice).toMatchObject({ status: 'paid', total_amount: 83.8, paid_amount: 83.8, change_due: 16.2 })
    expect(invoice.invoice_number).toMatch(/^F-\d{8}-\d{6}-\d{3}$/)
    expect((await product('known')).stock).toBe(3)
    expect((await product('unknown')).stock).toBeNull()
    const items = await db.find('invoice_items', { where: { invoice_id: invoice.id } })
    expect(items.map(i => [i.product_id, i.stock_tracked]).sort()).toEqual([['known', 1], ['unknown', 0]])
    expect(await db.find('stock_adjustments')).toHaveLength(1)
    expect(await db.find('audit_log', { where: { entity_id: invoice.id } })).toHaveLength(1)
  })

  it('blocks a sale above a known stock and writes nothing', async () => {
    await store.addProduct(await product('short'))
    await store.addProduct(await product('short'))
    await expect(store.validate({ paid_amount: 200 })).rejects.toMatchObject({ code: 'stock', params: { available: 1, requested: 2 } })
    expect(await db.find('invoices')).toEqual([])
    expect((await product('short')).stock).toBe(1)
  })

  it('applies the pharmacy discount rights and ceiling', async () => {
    await store.addProduct(await product('known'))
    await expect(store.validate({ paid_amount: 25.3, discount_amount: 1 })).rejects.toMatchObject({ code: 'discountNotAllowed' })

    auth.user = { id: 'owner-1', role: 'manager', fullName: 'Titulaire' } // manager local → titulaire
    const settings = usePosSettingsStore()
    await settings.save({ sell_roles: ['cashier'], discount_roles: ['cashier'], cancel_roles: [], max_discount_percent: 5 })
    auth.user = { id: 'agent-1', role: 'agent', fullName: 'Caissier' }
    await expect(store.validate({ paid_amount: 25.3, discount_amount: 2 })).rejects.toMatchObject({ code: 'discountTooHigh', params: { max: 5 } })
    const ok = await store.validate({ paid_amount: 24.3, discount_amount: 1 })
    expect(ok).toMatchObject({ discount_amount: 1, total_amount: 24.3 })
  })

  it('requires full payment from a walk-in customer but allows credit on a client file', async () => {
    await store.addProduct(await product('known'))
    await expect(store.validate({ paid_amount: 10 })).rejects.toMatchObject({ code: 'walkInPaysAll' })
    await store.applyClientPricing('c1')
    const invoice = await store.validate({ paid_amount: 0, payment_method: 'credit' })
    expect(invoice).toMatchObject({ status: 'pending', paid_amount: 0, client_id: 'c1' })
    expect(await db.find('payments')).toEqual([])
  })

  it('cancels with a reason, puts tracked stock back, never deletes', async () => {
    await store.addProduct(await product('known'))
    const invoice = await store.validate({ paid_amount: 25.3 })
    expect((await product('known')).stock).toBe(4)

    await expect(store.cancelInvoice(invoice.id, 'erreur')).rejects.toMatchObject({ code: 'forbidden' }) // caissier : pas d'annulation par défaut
    auth.user = { id: 'owner-1', role: 'manager', fullName: 'Titulaire' }
    await expect(store.cancelInvoice(invoice.id, '  ')).rejects.toMatchObject({ code: 'reason' })
    const cancelled = await store.cancelInvoice(invoice.id, 'erreur de produit')

    expect(cancelled).toMatchObject({ status: 'cancelled', cancel_reason: 'erreur de produit', cancelled_by: 'owner-1' })
    expect((await product('known')).stock).toBe(5)
    expect(await db.find('invoices')).toHaveLength(1)
    await expect(store.cancelInvoice(invoice.id, 'encore')).rejects.toMatchObject({ code: 'cancelled' })
  })

  it('refuses to sell when the role has no sell right', async () => {
    auth.user = { id: 'x', role: 'viewer', fullName: 'Lecture' }
    await store.addProduct(await product('known'))
    await expect(store.validate({ paid_amount: 30 })).rejects.toMatchObject({ code: 'forbidden' })
  })
})

it('maps Supabase POS errors to translatable codes', () => {
  const e = toPosError(new Error('pos_stock: stock insuffisant pour Doliprane (2 disponible(s), 3 demandé(s))'))
  expect(e).toMatchObject({ code: 'stock', params: { product_name: 'Doliprane', available: 2, requested: 3 } })
  expect(toPosError(new Error('pos_discount_ceiling: plafond'))).toMatchObject({ code: 'discountTooHigh' })
  const other = new Error('réseau')
  expect(toPosError(other)).toBe(other)
})
