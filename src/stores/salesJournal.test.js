import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useSalesJournalStore, SalesValidationError } from './salesJournal.js'
import { useAuthStore } from './auth.js'
import { db } from '../services/database/index.js'

function file(name, text) {
  return new File([text], name, { type: 'text/csv' })
}

describe('sales journal store', () => {
  let store
  let auth

  beforeEach(async () => {
    localStorage.clear()
    // Réinitialise la base locale de test
    db._write({ profiles: [], categories: [], products: [{ id: 'p1', name: 'Doliprane 1000', stock: 7, price: 25.5 }], invoices: [], invoice_items: [] })
    setActivePinia(createPinia())
    auth = useAuthStore()
    auth.user = { id: 'pharmacien', role: 'manager', fullName: 'Pharmacien' }
    store = useSalesJournalStore()
    await store.fetchAll()
  })

  it('records a line with its creation audit and never touches stock', async () => {
    const created = await store.add({ label: 'Doliprane', price: '25,50' })
    expect(created).toMatchObject({ price_cents: 2550, quantity: null, sale_date: null, entered_by: 'pharmacien' })
    expect(await db.find('audit_log', { where: { entity_id: created.id } })).toHaveLength(1)
    expect((await db.findById('products', 'p1')).stock).toBe(7)
    expect(await db.find('stock_adjustments')).toEqual([])
  })

  it('keeps identical lines as separate observations', async () => {
    await store.add({ label: 'Doliprane', price: '25,50' })
    await store.add({ label: 'Doliprane', price: '25,50' })
    expect(await db.count('sales_entries')).toBe(2)
  })

  it('rejects invalid input with field codes', async () => {
    await expect(store.add({ label: '', price: '0' })).rejects.toBeInstanceOf(SalesValidationError)
    await expect(store.add({ label: '', price: '0' })).rejects.toMatchObject({ errors: { label: 'label_required', price: 'price_invalid' } })
  })

  it('traces corrections, links and cancellations', async () => {
    const created = await store.add({ label: 'Dolipran', price: '25' })
    await store.correct(created.id, { label: 'Doliprane' }, 'orthographe')
    await store.linkProduct(created.id, 'p1')
    const cancelled = await store.cancel(created.id, 'doublon')
    expect(cancelled).toMatchObject({ status: 'annulee', label: 'Doliprane', product_id: 'p1' })
    const history = await store.history(created.id)
    expect(history.map(item => item.action)).toEqual(['create', 'update', 'update', 'cancel'])
    expect(JSON.parse(history[1].old_values)).toEqual({ label: 'Dolipran' })
    await expect(store.correct(created.id, { price: '30' }, 'x')).rejects.toMatchObject({ errors: { status: 'cancelled' } })
  })

  it('lets an assistant record lines but not correct them', async () => {
    auth.user = { id: 'assistant', role: 'agent' }
    const created = await store.add({ label: 'Smecta', price: '30' })
    await expect(store.correct(created.id, { price: '31' }, 'x')).rejects.toThrow(/Permission refusée/)
    await expect(store.cancel(created.id, 'x')).rejects.toThrow(/Permission refusée/)
  })

  it('imports a notebook file once, by batch and source reference', async () => {
    const csv = ['date;libellé;prix;ref', '01/12/2026;Doliprane;25,50;p1-l1', '01/12/2026;Doliprane;25,50;p1-l2', ';Sirop;;p1-l3'].join('\n')
    const prepared = await store.prepareImport(file('carnet.csv', csv))
    expect(prepared.valid).toHaveLength(2)
    expect(prepared.rejected.map(r => r.row)).toEqual([4])
    const batch = await store.commitImport(prepared)
    expect(batch).toMatchObject({ row_count: 2, rejected_count: 1 })
    expect(await db.count('sales_entries')).toBe(2)

    const again = await store.prepareImport(file('carnet-copie.csv', csv))
    expect(again.alreadyImported).toBeTruthy()
    await expect(store.commitImport(again)).rejects.toMatchObject({ errors: { file: 'already_imported' } })

    const overlap = await store.prepareImport(file('autre.csv', ['libellé;prix;ref', 'Smecta;30;P1-L2'].join('\n')))
    expect(overlap.rejected[0].errors.source_ref).toBe('already_imported')
  })
})
