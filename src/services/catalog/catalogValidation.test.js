import { describe, expect, it, vi } from 'vitest'

vi.mock('../database/index.js', () => ({ db: {} }))

const {
  catalogValidationAvailable, lineReady, linesForReview, listDeliveryImports, listProposals,
  lookupBarcode, priceChangePercent, productPriceCents, reviewProposals, submitDeliveryNote
} = await import('./catalogValidation.js')

const ORG = '00000000-0000-0000-0000-000000000001'

describe('catalogValidation', () => {
  it('is available with Supabase or the synced adapter, not with a local-only base', () => {
    expect(catalogValidationAvailable({ engine: 'supabase' })).toBe(true)
    expect(catalogValidationAvailable({ engine: null, isSynced: true, remote: {} })).toBe(true)
    expect(catalogValidationAvailable({ engine: null })).toBe(false)
    expect(catalogValidationAvailable({ engine: null, isSynced: true, remote: null })).toBe(false)
  })

  it('reads proposals from the remote base in synced mode, open = pending + scheduled', async () => {
    const remote = { find: vi.fn().mockResolvedValue([{ id: 'a' }]) }
    const local = { isSynced: true, remote, find: vi.fn() }
    expect(await listProposals(ORG, { status: 'open', database: local })).toEqual([{ id: 'a' }])
    expect(local.find).not.toHaveBeenCalled()
    const [table, options] = remote.find.mock.calls[0]
    expect(table).toBe('price_change_proposals')
    expect(options.where).toEqual({ organization_id: ORG, status: ['in', ['pending', 'scheduled']] })
    expect(options.select).toContain('product:products(')
  })

  it('lists pending delivery imports of the organization', async () => {
    const database = { engine: 'supabase', find: vi.fn().mockResolvedValue([]) }
    await listDeliveryImports(ORG, { database })
    expect(database.find).toHaveBeenCalledWith('delivery_imports', expect.objectContaining({ where: { organization_id: ORG, status: 'pending' } }))
  })

  it('sends decisions to review_price_proposals and skips empty selections', async () => {
    const database = { rpc: vi.fn().mockResolvedValue([{ id: 'a', result: 'after_stock' }]) }
    expect(await reviewProposals([], 'apply_now', null, database)).toEqual([])
    expect(database.rpc).not.toHaveBeenCalled()
    await reviewProposals(['a'], 'after_stock', '', database)
    expect(database.rpc).toHaveBeenCalledWith('review_price_proposals', { p_ids: ['a'], p_decision: 'after_stock', p_note: null })
  })

  it('surfaces the edge function errors', async () => {
    const database = { invoke: vi.fn().mockResolvedValue({ error: 'ALREADY_IMPORTED' }) }
    await expect(submitDeliveryNote({}, database)).rejects.toThrow('ALREADY_IMPORTED')
    database.invoke.mockResolvedValue({ status: 'not_found' })
    expect(await lookupBarcode(ORG, '6111000000000', database)).toEqual({ status: 'not_found' })
    expect(database.invoke).toHaveBeenLastCalledWith('catalog-sync', { action: 'barcode', organizationId: ORG, barcode: '6111000000000' })
  })

  it('computes price changes without inventing values', () => {
    expect(priceChangePercent(4650, 4890)).toBe(5.2)
    expect(priceChangePercent(null, 4890)).toBeNull()
    expect(productPriceCents({ ppv_cents: 4650, price: 40 })).toBe(4650)
    expect(productPriceCents({ ppv_cents: null, price: 12.5 })).toBe(1250)
    expect(productPriceCents({ ppv_cents: null, price: null })).toBeNull()
  })

  it('prepares the reviewed lines: chosen product, create or skip', () => {
    const lines = [
      { qty: 2, label: 'FLAGYL 500MG', ppv_cents: 4650, product_id: 'p1', candidates: [{}], match_status: 'matched' },
      { qty: 1, label: 'ACOL', product_id: 'p2', create: true },
      { qty: 1, label: 'X', product_id: 'p3', skip: true }
    ]
    const out = linesForReview(lines)
    expect(out[0]).toMatchObject({ qty: 2, product_id: 'p1', create: false, skip: false, pph_cents: null })
    expect(out[0]).not.toHaveProperty('candidates')
    expect(out[1]).toMatchObject({ product_id: null, create: true })
    expect(out[2]).toMatchObject({ product_id: null, create: false, skip: true })
  })

  it('a line is ready when skipped, created or linked, with a quantity', () => {
    expect(lineReady({ qty: 1, product_id: 'p' })).toBe(true)
    expect(lineReady({ qty: 1, create: true })).toBe(true)
    expect(lineReady({ qty: null, skip: true })).toBe(true)
    expect(lineReady({ qty: 1 })).toBe(false)
    expect(lineReady({ qty: 0, product_id: 'p' })).toBe(false)
  })
})
