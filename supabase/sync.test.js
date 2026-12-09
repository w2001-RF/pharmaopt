// @vitest-environment node
/**
 * Synchronisation hors ligne (migration 20261207000000_offline_sync.sql) dans un vrai
 * PostgreSQL (PGlite) : idempotence de sync_push, stock par variations, dernière
 * modification gagnante champ par champ avec trace des conflits, droits, curseur.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { PGlite } from '@electric-sql/pglite'
import { AUTH_STUB, migrationFiles } from './testHelpers.js'

const ids = {
  owner: '20000000-0000-0000-0000-000000000001',
  cashier: '20000000-0000-0000-0000-000000000002',
  otherOwner: '20000000-0000-0000-0000-000000000003'
}
const ORG = '00000000-0000-0000-0000-000000000001'
const OTHER_ORG = '00000000-0000-0000-0000-0000000000bb'

let pg

async function as(userId, fn) {
  return pg.transaction(async tx => {
    await tx.exec('SET LOCAL ROLE authenticated')
    await tx.query(`SELECT set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claim.role', 'authenticated', true)`, [userId])
    return fn(tx)
  })
}

const push = (userId, ops, device = 'poste-A') =>
  as(userId, async tx => (await tx.query('SELECT sync_push($1, $2::jsonb) AS r', [device, JSON.stringify(ops)])).rows[0].r)

const pull = (userId, table, after = '0', key = '', limit = 500) =>
  as(userId, async tx => (await tx.query('SELECT sync_pull($1, $2, $3, $4) AS r', [table, after, key, limit])).rows[0].r)

const op = (table, kind, rowId, data = {}, extra = {}) => ({ op_id: randomUUID(), table, kind, row_id: rowId, data, at: new Date().toISOString(), ...extra })

async function product(stock = 10, extra = {}) {
  const id = randomUUID()
  const res = await push(ids.owner, [op('products', 'insert', id, { id, name: `Produit ${id.slice(0, 4)}`, price: 20, stock, ...extra })])
  expect(res[0].status).toBe('applied')
  return id
}

const stockOf = async id => (await pg.query('SELECT stock FROM products WHERE id = $1', [id])).rows[0]?.stock

beforeAll(async () => {
  pg = new PGlite()
  await pg.exec(AUTH_STUB)
  for (const file of migrationFiles()) await pg.exec(file.sql)
  const signUp = (id, email) => pg.query('INSERT INTO auth.users (id, email) VALUES ($1, $2)', [id, email])
  await signUp(ids.owner, 'titulaire@sync.test')        // premier compte : titulaire de la pharmacie par défaut
  await signUp(ids.cashier, 'vendeur@sync.test')
  await signUp(ids.otherOwner, 'autre@sync.test')
  await pg.query(`INSERT INTO organization_members (organization_id, user_id, role) VALUES ($1, $2, 'cashier')`, [ORG, ids.cashier])
  await pg.query(`INSERT INTO organizations (id, name) VALUES ($1, 'Autre pharmacie')`, [OTHER_ORG])
  await pg.query(`INSERT INTO organization_members (organization_id, user_id, role) VALUES ($1, $2, 'owner')`, [OTHER_ORG, ids.otherOwner])
}, 60000)

describe('sync_push', () => {
  it('records an offline sale once, even when the batch is sent twice', async () => {
    const productId = await product(10)
    const invoiceId = randomUUID()
    const batch = [
      op('invoices', 'insert', invoiceId, {
        id: invoiceId, invoice_number: 'F-20261207-101500-A1B2-001', agent_id: ids.cashier,
        subtotal_amount: 40, discount_amount: 0, total_amount: 40, paid_amount: 40, payment_method: 'cash', status: 'paid',
        created_at: '2026-12-07T10:15:00Z', updated_at: '2026-12-07T10:15:00Z' // colonne inconnue du serveur : ignorée
      }),
      op('invoice_items', 'insert', 'i1', { id: randomUUID(), invoice_id: invoiceId, product_id: productId, product_name: 'P', quantity: 2, unit_price: 20, total_price: 40, stock_tracked: true }),
      op('payments', 'insert', 'p1', { id: randomUUID(), invoice_id: invoiceId, recorded_by: ids.cashier, amount: 40, method: 'cash' }),
      op('stock_movements', 'insert', 'm1', { id: randomUUID(), product_id: productId, type: 'sortie', quantity: -2, reason: 'sale', source_type: 'invoice', source_id: invoiceId, created_by: ids.cashier }),
      op('products', 'update', productId, { stock: 8 }, { base: { stock: 10 }, deltas: { stock: -2 } })
    ]
    const first = await push(ids.cashier, batch)
    expect(first.map(r => r.status)).toEqual(['applied', 'applied', 'applied', 'applied', 'applied'])
    expect(await stockOf(productId)).toBe(8)

    const again = await push(ids.cashier, batch)
    expect(again.map(r => r.status)).toEqual(first.map(r => r.status))
    expect(await stockOf(productId)).toBe(8)
    const { rows } = await pg.query('SELECT count(*)::int AS n FROM invoices WHERE id = $1', [invoiceId])
    expect(rows[0].n).toBe(1)
  })

  it('adds up stock changes from two devices that sold offline', async () => {
    const productId = await product(10)
    // Les deux postes ont lu 10 et vendu 2 chacun sans connexion.
    await push(ids.cashier, [op('products', 'update', productId, { stock: 8 }, { base: { stock: 10 }, deltas: { stock: -2 } })], 'poste-A')
    await push(ids.cashier, [op('products', 'update', productId, { stock: 8 }, { base: { stock: 10 }, deltas: { stock: -2 } })], 'poste-B')
    expect(await stockOf(productId)).toBe(6)
  })

  it('keeps the latest change of a field and logs the other value', async () => {
    const productId = await product(5, { price: 20 })
    // Poste A : nouveau prix à 10 h 05, envoyé en premier.
    const a = await push(ids.owner, [op('products', 'update', productId, { price: 25 }, { base: { price: 20 }, at: '2026-12-07T10:05:00Z' })], 'poste-A')
    expect(a[0].status).toBe('applied')
    // Poste B : prix modifié à 10 h 01 (plus ancien), arrivé plus tard : le prix de A reste.
    await push(ids.owner, [op('products', 'update', productId, { price: 22, name: 'Nom corrigé' }, { base: { price: 20 }, at: '2026-12-07T10:01:00Z' })], 'poste-B')
    const { rows: [p] } = await pg.query('SELECT price::float AS price, name FROM products WHERE id = $1', [productId])
    expect(p).toEqual({ price: 25, name: 'Nom corrigé' }) // l'autre champ du même envoi est appliqué
    const { rows: conflicts } = await pg.query(
      `SELECT field, resolution, device_value, server_value FROM sync_conflicts WHERE row_id = $1 ORDER BY created_at`, [productId])
    expect(conflicts).toEqual([{ field: 'price', resolution: 'server_kept', device_value: 22, server_value: 25 }])

    // Poste C, plus récent, n'avait pas vu le prix de A : il gagne, et 25 est consigné.
    await push(ids.owner, [op('products', 'update', productId, { price: 30 }, { base: { price: 20 }, at: '2026-12-07T10:09:00Z' })], 'poste-C')
    const { rows: [after] } = await pg.query('SELECT price::float AS price FROM products WHERE id = $1', [productId])
    expect(after.price).toBe(30)
    const { rows: last } = await pg.query(
      `SELECT resolution, server_value FROM sync_conflicts WHERE row_id = $1 AND resolution = 'device_applied'`, [productId])
    expect(last).toEqual([{ resolution: 'device_applied', server_value: 25 }])
  })

  it('applies the same rights as the online app', async () => {
    const productId = await product(4, { price: 20 })
    const [price] = await push(ids.cashier, [op('products', 'update', productId, { price: 1 }, { base: { price: 20 } })])
    expect(price).toMatchObject({ status: 'rejected', code: '42501' })
    const [stock] = await push(ids.cashier, [op('products', 'update', productId, { stock: 3 }, { base: { stock: 4 }, deltas: { stock: -1 } })])
    expect(stock.status).toBe('applied')
    // Annuler une vente : réservé au titulaire et au responsable par défaut.
    const invoiceId = randomUUID()
    await push(ids.cashier, [op('invoices', 'insert', invoiceId, { id: invoiceId, invoice_number: `F-${invoiceId}`, subtotal_amount: 10, total_amount: 10, status: 'paid' })])
    const [cancel] = await push(ids.cashier, [op('invoices', 'update', invoiceId, { status: 'cancelled', cancel_reason: 'erreur' })])
    expect(cancel.status).toBe('rejected')
    // Une opération refusée n'est pas mémorisée : elle peut être renvoyée plus tard.
    const owner = await push(ids.owner, [{ ...op('invoices', 'update', invoiceId, { status: 'cancelled', cancel_reason: 'erreur' }), op_id: cancel.op_id }])
    expect(owner[0].status).toBe('applied')
    // Personne extérieure à la pharmacie : refus.
    const [foreign] = await push(ids.cashier, [op('audit_log', 'insert', 'a', { id: randomUUID(), entity: 'x', entity_id: '1', action: 'test', performed_by: ids.otherOwner, performed_at: new Date().toISOString() })])
    expect(foreign).toMatchObject({ status: 'rejected', code: '42501' })
  })

  it('reuses the server record when two devices created the same category or barcode', async () => {
    const [first] = await push(ids.owner, [op('categories', 'insert', 'c', { id: randomUUID(), name: 'Bébé' })], 'poste-A')
    expect(first.status).toBe('applied')
    const { rows: [server] } = await pg.query(`SELECT id FROM categories WHERE name = 'Bébé'`)
    const [second] = await push(ids.owner, [op('categories', 'insert', 'c', { id: randomUUID(), name: 'Bébé' })], 'poste-B')
    expect(second).toMatchObject({ status: 'remapped', server_id: server.id })
  })

  it('keeps a sale whose product is unknown to the server', async () => {
    const invoiceId = randomUUID()
    const res = await push(ids.cashier, [
      op('invoices', 'insert', invoiceId, { id: invoiceId, invoice_number: `F-${invoiceId}`, subtotal_amount: 9, total_amount: 9, status: 'paid' }),
      op('invoice_items', 'insert', 'x', { id: randomUUID(), invoice_id: invoiceId, product_id: randomUUID(), product_name: 'Produit local', product_barcode: '6111111111111', quantity: 1, unit_price: 9, total_price: 9 })
    ])
    expect(res.map(r => r.status)).toEqual(['applied', 'applied'])
    const { rows } = await pg.query('SELECT product_id, product_name FROM invoice_items WHERE invoice_id = $1', [invoiceId])
    expect(rows).toEqual([{ product_id: null, product_name: 'Produit local' }])
  })

  it('deactivates instead of deleting a product with stock history', async () => {
    const productId = await product(3)
    await push(ids.owner, [op('stock_movements', 'insert', 'm', { id: randomUUID(), product_id: productId, type: 'ajustement', quantity: 1, reason: 'inventaire', created_by: ids.owner })])
    const [res] = await push(ids.owner, [op('products', 'delete', productId)])
    expect(res.status).toBe('deactivated')
    const { rows } = await pg.query('SELECT active FROM products WHERE id = $1', [productId])
    expect(rows).toEqual([{ active: false }])

    const free = await product(1)
    const [deleted] = await push(ids.owner, [op('products', 'delete', free)])
    expect(deleted.status).toBe('applied')
    const { rows: tomb } = await pg.query('SELECT table_name FROM sync_tombstones WHERE row_id = $1', [free])
    expect(tomb).toEqual([{ table_name: 'products' }])
  })

  it('saves POS settings for the pharmacy, owner only', async () => {
    const [cashier] = await push(ids.cashier, [op('pos_settings', 'update', 'local', { max_discount_percent: 50 })])
    expect(cashier.status).toBe('rejected')
    const [owner] = await push(ids.owner, [op('pos_settings', 'update', 'local', { max_discount_percent: 15, sell_roles: ['owner', 'cashier'] })])
    expect(owner.status).toBe('applied')
    const { rows } = await pg.query('SELECT max_discount_percent, sell_roles FROM pos_settings WHERE organization_id = $1', [ORG])
    expect(rows).toEqual([{ max_discount_percent: 15, sell_roles: ['owner', 'cashier'] }])
  })
})

describe('sync_pull', () => {
  it('pages through changes and never shows another pharmacy', async () => {
    await as(ids.otherOwner, tx => tx.query(`INSERT INTO products (name, price) VALUES ('Secret', 1)`))
    const seen = []
    let after = '0'
    let key = ''
    for (;;) {
      const page = await pull(ids.cashier, 'products', after, key, 2)
      seen.push(...page.rows)
      if (page.rows.length < 2) break
      const last = page.rows.at(-1)
      after = last.sync_txid
      key = last.id
    }
    const { rows } = await pg.query('SELECT count(*)::int AS n FROM products WHERE organization_id = $1', [ORG])
    expect(seen).toHaveLength(rows[0].n)
    expect(new Set(seen.map(r => r.id)).size).toBe(rows[0].n)
    expect(seen.some(r => r.name === 'Secret')).toBe(false)
    expect(seen[0]).not.toHaveProperty('field_clock')
  })

  it('returns only what changed after the cursor', async () => {
    const { xmin } = await pull(ids.owner, 'products')
    const productId = await product(7)
    const page = await pull(ids.owner, 'products', xmin)
    expect(page.rows.map(r => r.id)).toEqual([productId])
  })
})
