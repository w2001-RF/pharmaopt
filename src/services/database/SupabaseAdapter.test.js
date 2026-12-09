import { describe, expect, it } from 'vitest'
import { SupabaseAdapter, FIND_PAGE_SIZE } from './SupabaseAdapter.js'

/** Faux client PostgREST : applique range() sur `rows` et note les appels. */
function fakeClient(rows) {
  const calls = []
  const builder = () => {
    const state = { range: null, limit: null, orders: [] }
    const q = {
      select: () => q,
      eq: () => q,
      in: () => q,
      order: (field) => { state.orders.push(field); return q },
      limit: (n) => { state.limit = n; return q },
      range: (from, to) => { state.range = [from, to]; return q },
      then: (resolve) => {
        calls.push(state)
        let data = rows
        if (state.range) data = rows.slice(state.range[0], state.range[1] + 1)
        else data = rows.slice(0, state.limit ?? FIND_PAGE_SIZE) // plafond max-rows
        return resolve({ data, error: null })
      }
    }
    return q
  }
  return { client: { from: () => builder() }, calls }
}

function adapterWith(rows) {
  const adapter = new SupabaseAdapter({ url: 'http://localhost', anonKey: 'test' })
  const fake = fakeClient(rows)
  adapter.client = fake.client
  return { adapter, calls: fake.calls }
}

const makeRows = (n) => Array.from({ length: n }, (_, i) => ({ id: String(i).padStart(5, '0') }))

describe('SupabaseAdapter.find', () => {
  it('reads past the PostgREST max-rows cap when no limit is given', async () => {
    const { adapter, calls } = adapterWith(makeRows(FIND_PAGE_SIZE * 2 + 713))
    const result = await adapter.find('products', { orderBy: { field: 'name' } })
    expect(result).toHaveLength(FIND_PAGE_SIZE * 2 + 713)
    expect(new Set(result.map(r => r.id)).size).toBe(result.length)
    expect(calls).toHaveLength(3)
    expect(calls[0].orders).toEqual(['name', 'id'])
  })

  it('stops after one request when the table fits in one page', async () => {
    const { adapter, calls } = adapterWith(makeRows(12))
    expect(await adapter.find('products')).toHaveLength(12)
    expect(calls).toHaveLength(1)
  })

  it('makes one extra empty request when the size is an exact multiple of the page', async () => {
    const { adapter, calls } = adapterWith(makeRows(FIND_PAGE_SIZE))
    expect(await adapter.find('products')).toHaveLength(FIND_PAGE_SIZE)
    expect(calls).toHaveLength(2)
  })

  it('keeps an explicit limit as a single request', async () => {
    const { adapter, calls } = adapterWith(makeRows(50))
    expect(await adapter.find('products', { limit: 5 })).toHaveLength(5)
    expect(calls).toHaveLength(1)
  })
})
