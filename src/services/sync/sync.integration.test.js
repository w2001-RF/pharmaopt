// @vitest-environment node
/**
 * Bout à bout : deux postes (SQLite local + file d'attente) synchronisés avec un vrai
 * PostgreSQL (PGlite) portant les migrations Supabase. Les postes travaillent hors ligne,
 * puis se synchronisent : rien n'est perdu, rien n'est compté deux fois.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { PGlite } from '@electric-sql/pglite'
import { AUTH_STUB, migrationFiles } from '../../../supabase/testHelpers.js'
import { createMemoryStorage } from '../database/SQLiteAdapter.js'
import { SyncedAdapter } from '../database/SyncedAdapter.js'
import { SyncEngine } from './SyncEngine.js'

const wasmDir = path.resolve(process.cwd(), 'node_modules/sql.js/dist')
const locateFile = file => path.join(wasmDir, file)

const OWNER = '30000000-0000-0000-0000-000000000001'
const CASHIER = '30000000-0000-0000-0000-000000000002'
const ORG = '00000000-0000-0000-0000-000000000001'

let pg

/** Supabase simulé : les appels passent par PostgreSQL avec la RLS de l'utilisateur. */
function pgRemote(userId) {
  const remote = {
    offline: false,
    failAfterPush: false,
    calls: 0,
    client: { auth: { getSession: async () => ({ data: { session: { user: { id: userId } } } }) } },
    async as(fn) {
      if (remote.offline) throw new TypeError('fetch failed')
      remote.calls++
      return pg.transaction(async tx => {
        await tx.exec('SET LOCAL ROLE authenticated')
        await tx.query(`SELECT set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claim.role', 'authenticated', true)`, [userId])
        return fn(tx)
      })
    },
    async rpc(name, params) {
      if (name === 'sync_push') {
        const result = await remote.as(async tx => (await tx.query('SELECT sync_push($1, $2::jsonb) AS r', [params.p_device_id, JSON.stringify(params.p_ops)])).rows[0].r)
        // Coupure juste après que le serveur a tout appliqué : le poste ne reçoit pas la réponse.
        if (remote.failAfterPush) { remote.failAfterPush = false; throw new TypeError('fetch failed') }
        return result
      }
      if (name === 'sync_pull') {
        return remote.as(async tx => (await tx.query('SELECT sync_pull($1, $2, $3, $4) AS r', [params.p_table, params.p_after_txid, params.p_after_key, params.p_limit])).rows[0].r)
      }
      throw new Error(`rpc ${name} non simulée`)
    },
    async find(table, { where = {} } = {}) {
      const conditions = []
      const values = []
      for (const [field, raw] of Object.entries(where)) {
        const [op, value] = Array.isArray(raw) ? raw : ['eq', raw]
        values.push(value)
        conditions.push(op === 'in' ? `${field}::text = ANY($${values.length}::text[])` : `${field}::text = $${values.length}::text`)
      }
      const sql = `SELECT * FROM ${table}${conditions.length ? ` WHERE ${conditions.join(' AND ')}` : ''}`
      // Comme PostgREST : du JSON (dates en texte).
      return remote.as(async tx => JSON.parse(JSON.stringify((await tx.query(sql, values)).rows)))
    }
  }
  return remote
}

function memoryStorage() {
  const map = new Map()
  return { getItem: k => map.get(k) ?? null, setItem: (k, v) => map.set(k, String(v)), removeItem: k => map.delete(k) }
}

async function device(userId, name) {
  const remote = pgRemote(userId)
  const local = new SyncedAdapter({ storage: createMemoryStorage(), locateFile, remote, deviceId: name, sessionStorage: memoryStorage() })
  await local.ready
  const engine = new SyncEngine({ local, remote, deviceId: name, batchSize: 50, pageSize: 3 })
  return { local, remote, engine, sync: () => engine.syncNow() }
}

const one = (adapter, sql, params = []) => adapter.db.exec(sql, params)[0]?.values?.[0]?.[0]

/** Même suite d'écritures que le magasin des factures (stores/invoices.js, validate). */
async function sell(local, { productId, quantity, userId, number }) {
  const product = await local.findById('products', productId)
  const invoiceId = randomUUID()
  const total = product.price * quantity
  await local.transaction([
    { type: 'create', resource: 'invoices', data: { id: invoiceId, invoice_number: number, agent_id: userId, subtotal_amount: total, discount_amount: 0, total_amount: total, paid_amount: total, payment_method: 'cash', status: 'paid' } },
    { type: 'create', resource: 'invoice_items', data: { invoice_id: invoiceId, product_id: productId, product_name: product.name, quantity, unit_price: product.price, total_price: total, stock_tracked: 1 } },
    { type: 'create', resource: 'payments', data: { invoice_id: invoiceId, recorded_by: userId, amount: total, method: 'cash', paid_at: new Date().toISOString() } },
    { type: 'update', resource: 'products', id: productId, data: { stock: product.stock - quantity } },
    { type: 'create', resource: 'stock_adjustments', data: { product_id: productId, invoice_id: invoiceId, changed_by: userId, quantity_delta: -quantity, reason: 'sale' } },
    { type: 'create', resource: 'audit_log', data: { entity: 'invoice', entity_id: invoiceId, action: 'create', performed_by: userId, performed_at: new Date().toISOString() } }
  ])
  return invoiceId
}

beforeEach(async () => {
  pg = new PGlite()
  await pg.exec(AUTH_STUB)
  for (const file of migrationFiles()) await pg.exec(file.sql)
  await pg.query('INSERT INTO auth.users (id, email) VALUES ($1, $2), ($3, $4)', [OWNER, 'titulaire@poste.test', CASHIER, 'vendeur@poste.test'])
  await pg.query(`INSERT INTO organization_members (organization_id, user_id, role) VALUES ($1, $2, 'cashier')`, [ORG, CASHIER])
}, 60000)

describe('offline sync between two devices', () => {
  it('merges offline sales from two devices without losing or double counting stock', async () => {
    const a = await device(OWNER, 'poste-A')
    const b = await device(CASHIER, 'poste-B')

    // Le titulaire crée la fiche sur le poste A, puis les deux postes se synchronisent.
    const created = await a.local.create('products', { name: 'Doliprane 1000 mg', barcode: '6118000041047', price: 25.5, stock: 10 })
    await a.sync()
    expect(a.engine.state).toMatchObject({ status: 'idle', pending: 0, blocked: 0 })
    await b.sync()
    expect(one(b.local, 'SELECT stock FROM products WHERE id = ?', [created.id])).toBe(10)

    // Coupure : chaque poste vend 2 boîtes.
    a.remote.offline = true
    b.remote.offline = true
    await sell(a.local, { productId: created.id, quantity: 2, userId: OWNER, number: 'F-20261207-100000-AAAA-001' })
    await sell(b.local, { productId: created.id, quantity: 2, userId: CASHIER, number: 'F-20261207-100000-BBBB-001' })
    await a.sync()
    expect(a.engine.state.status).toBe('offline')
    expect(a.engine.state.pending).toBeGreaterThan(0)
    expect(one(a.local, 'SELECT stock FROM products WHERE id = ?', [created.id])).toBe(8)

    // Retour de la connexion.
    a.remote.offline = false
    b.remote.offline = false
    await a.sync()
    await b.sync()
    await a.sync()

    const server = await pg.query('SELECT stock FROM products WHERE id = $1', [created.id])
    expect(server.rows[0].stock).toBe(6)
    for (const d of [a, b]) {
      expect(one(d.local, 'SELECT stock FROM products WHERE id = ?', [created.id])).toBe(6)
      expect(one(d.local, 'SELECT COUNT(*) FROM invoices')).toBe(2)
      expect(one(d.local, 'SELECT COUNT(*) FROM stock_adjustments')).toBe(2)
      expect(one(d.local, "SELECT COUNT(*) FROM sync_outbox")).toBe(0)
    }
    const { rows } = await pg.query('SELECT count(*)::int AS n, sum(quantity)::int AS q FROM stock_movements WHERE product_id = $1', [created.id])
    expect(rows[0]).toEqual({ n: 2, q: -4 })
  }, 60000)

  it('does not apply a sale twice when the connection drops before the answer', async () => {
    const a = await device(OWNER, 'poste-A')
    const created = await a.local.create('products', { name: 'Smecta', price: 30, stock: 5 })
    await a.sync()
    await sell(a.local, { productId: created.id, quantity: 1, userId: OWNER, number: 'F-1' })
    a.remote.failAfterPush = true
    await a.sync()                                  // le serveur a appliqué, le poste n'en sait rien
    expect(a.engine.state.status).toBe('offline')
    expect(a.engine.state.pending).toBeGreaterThan(0)
    await a.sync()                                  // nouvel envoi des mêmes opérations
    const { rows } = await pg.query('SELECT stock FROM products WHERE id = $1', [created.id])
    expect(rows[0].stock).toBe(4)
    expect((await pg.query('SELECT count(*)::int AS n FROM invoices')).rows[0].n).toBe(1)
    expect(one(a.local, 'SELECT COUNT(*) FROM sync_outbox')).toBe(0)
  }, 60000)

  it('reuses the categories and walk-in client already on the server instead of duplicating them', async () => {
    const a = await device(OWNER, 'poste-A')
    const b = await device(OWNER, 'poste-B')
    await a.sync()
    await b.sync()
    const { rows: categories } = await pg.query('SELECT name FROM categories ORDER BY name')
    expect(categories.map(c => c.name)).toEqual(['Dispositifs médicaux', 'Médicaments', 'Parapharmacie'])
    const { rows: clients } = await pg.query(`SELECT count(*)::int AS n FROM clients WHERE lower(name) = 'passager'`)
    expect(clients[0].n).toBe(1)
    // Le poste B utilise désormais les identifiants du serveur.
    const serverId = (await pg.query(`SELECT id FROM categories WHERE name = 'Médicaments'`)).rows[0].id
    expect(one(b.local, "SELECT id FROM categories WHERE name = 'Médicaments'")).toBe(serverId)
    expect(one(b.local, 'SELECT COUNT(*) FROM sync_outbox')).toBe(0)
  }, 60000)

  it('keeps local edits that are not sent yet when newer server data arrives', async () => {
    const a = await device(OWNER, 'poste-A')
    const created = await a.local.create('products', { name: 'Vogalène', price: 40, stock: 10 })
    await a.sync()
    // Changement local en attente : stock 10 → 7 et nouveau prix.
    await a.local.update('products', created.id, { stock: 7, price: 42 })
    // Le serveur renvoie l'ancienne fiche (avec un autre champ modifié ailleurs).
    await a.local.applyRemote('products', [{ id: created.id, name: 'Vogalène 7,5 mg', price: 40, stock: 10, barcode: null }])
    expect(one(a.local, 'SELECT stock FROM products WHERE id = ?', [created.id])).toBe(7)
    expect(one(a.local, 'SELECT price FROM products WHERE id = ?', [created.id])).toBe(42)
    expect(one(a.local, 'SELECT name FROM products WHERE id = ?', [created.id])).toBe('Vogalène 7,5 mg')
  }, 60000)

  it('blocks what the user may not do and keeps the rest flowing', async () => {
    const a = await device(OWNER, 'poste-A')
    const b = await device(CASHIER, 'poste-B')
    const created = await a.local.create('products', { name: 'Gaviscon', price: 50, stock: 3 })
    await a.sync()
    await b.sync()
    await b.local.update('products', created.id, { price: 1 })     // un vendeur ne change pas les prix
    await sell(b.local, { productId: created.id, quantity: 1, userId: CASHIER, number: 'F-B-1' })
    await b.sync()
    expect(b.engine.state).toMatchObject({ blocked: 1, pending: 0 })
    const [blocked] = await b.local.blockedOps()
    expect(blocked).toMatchObject({ table_name: 'products', kind: 'update' })
    const { rows } = await pg.query('SELECT price::float AS price, stock FROM products WHERE id = $1', [created.id])
    expect(rows[0]).toEqual({ price: 50, stock: 2 })
  }, 60000)

  it('replays deletions and records conflicts for review', async () => {
    const a = await device(OWNER, 'poste-A')
    const b = await device(OWNER, 'poste-B')
    const keep = await a.local.create('products', { name: 'Produit A', price: 10, stock: 1 })
    const drop = await a.local.create('products', { name: 'Produit B', price: 10, stock: 1 })
    await a.sync()
    await b.sync()
    await a.local.delete('products', drop.id)
    await a.local.update('products', keep.id, { price: 12 })
    await new Promise(resolve => setTimeout(resolve, 5))
    await b.local.update('products', keep.id, { price: 15 })           // plus récent
    await a.sync()
    await b.sync()
    await a.sync()
    for (const d of [a, b]) {
      expect(one(d.local, 'SELECT COUNT(*) FROM products WHERE id = ?', [drop.id])).toBe(0)
      expect(one(d.local, 'SELECT price FROM products WHERE id = ?', [keep.id])).toBe(15)
    }
    const conflicts = await a.local.listConflicts()
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0]).toMatchObject({ field: 'price', resolution: 'device_applied', server_value: '12', device_value: '15' })
  }, 60000)
})
