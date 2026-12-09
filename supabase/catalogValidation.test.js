// @vitest-environment node
/**
 * Données externes à valider (migration 20261209000000_catalog_validation.sql) dans un
 * vrai PostgreSQL (PGlite) : propositions de prix, droits, application différée jusqu'à
 * l'écoulement de l'ancien stock, validation d'un bon de livraison lu sur photo.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { PGlite } from '@electric-sql/pglite'
import { AUTH_STUB, migrationFiles } from './testHelpers.js'

const ids = {
  owner: '30000000-0000-0000-0000-000000000001',
  cashier: '30000000-0000-0000-0000-000000000002',
  otherOwner: '30000000-0000-0000-0000-000000000003'
}
const ORG = '00000000-0000-0000-0000-000000000001'
const OTHER_ORG = '00000000-0000-0000-0000-0000000000cc'

let pg

async function as(userId, fn) {
  return pg.transaction(async tx => {
    await tx.exec('SET LOCAL ROLE authenticated')
    await tx.query(`SELECT set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claim.role', 'authenticated', true)`, [userId])
    return fn(tx)
  })
}
const one = async (sql, params) => (await pg.query(sql, params)).rows[0]
const propose = async (item, org = ORG) => (await one('SELECT catalog_propose($1, $2::jsonb) AS r', [org, JSON.stringify(item)])).r
const review = (userId, proposalIds, decision) =>
  as(userId, async tx => (await tx.query('SELECT review_price_proposals($1::uuid[], $2) AS r', [proposalIds, decision])).rows[0].r)

async function product({ price = 20, stock = null, org = ORG } = {}) {
  return (await one(`INSERT INTO products (organization_id, name, price, ppv_cents, stock) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [org, `Produit ${randomUUID().slice(0, 6)}`, price, Math.round(price * 100), stock])).id
}
const openProposal = async productId =>
  one(`SELECT * FROM price_change_proposals WHERE product_id = $1 AND status IN ('pending','scheduled')`, [productId])
const sale = (productId, qty) => pg.query(
  `INSERT INTO stock_movements (organization_id, product_id, type, quantity, reason) VALUES ($1, $2, 'sortie', $3, 'vente')`,
  [ORG, productId, -qty])

beforeAll(async () => {
  pg = new PGlite()
  await pg.exec(AUTH_STUB)
  for (const file of migrationFiles()) await pg.exec(file.sql)
  const signUp = (id, email) => pg.query('INSERT INTO auth.users (id, email) VALUES ($1, $2)', [id, email])
  await signUp(ids.owner, 'titulaire@catalog.test')
  await signUp(ids.cashier, 'vendeur@catalog.test')
  await signUp(ids.otherOwner, 'autre@catalog.test')
  await pg.query(`INSERT INTO organization_members (organization_id, user_id, role) VALUES ($1, $2, 'cashier')`, [ORG, ids.cashier])
  await pg.query(`INSERT INTO organizations (id, name) VALUES ($1, 'Autre pharmacie')`, [OTHER_ORG])
  await pg.query(`INSERT INTO organization_members (organization_id, user_id, role) VALUES ($1, $2, 'owner')`, [OTHER_ORG, ids.otherOwner])
}, 60000)

describe('catalog_propose', () => {
  it('proposes only real changes, keeps one open proposal per product and remembers refusals', async () => {
    const id = await product({ price: 14 })
    expect(await propose({ product_id: id, source: 'ammps', ppv_cents: 1400 })).toBe('same')
    expect(await propose({ product_id: id, source: 'ammps', ppv_cents: 1310 })).toBe('created')
    expect(await propose({ product_id: id, source: 'ammps', ppv_cents: 1310 })).toBe('open')
    expect(await propose({ product_id: id, source: 'ammps', ppv_cents: 1290 })).toBe('created')
    const rows = (await pg.query('SELECT proposed_ppv_cents, status FROM price_change_proposals WHERE product_id = $1 ORDER BY created_at', [id])).rows
    expect(rows).toEqual([{ proposed_ppv_cents: 1310, status: 'superseded' }, { proposed_ppv_cents: 1290, status: 'pending' }])
    const open = await openProposal(id)
    expect(await review(ids.owner, [open.id], 'reject')).toEqual([{ id: open.id, result: 'reject' }])
    expect(await propose({ product_id: id, source: 'ammps', ppv_cents: 1290 })).toBe('rejected_before')
    // Le catalogue n'a pas bougé.
    expect(await one('SELECT price FROM products WHERE id = $1', [id])).toEqual({ price: '14.00' })
  })

  it('cannot be called by a signed-in user', async () => {
    const id = await product()
    await expect(as(ids.owner, tx => tx.query('SELECT catalog_propose($1, $2::jsonb)', [ORG, JSON.stringify({ product_id: id, ppv_cents: 999 })])))
      .rejects.toThrow(/permission denied/)
  })
})

describe('review_price_proposals', () => {
  it('lets only an owner or a manager of the same pharmacy decide', async () => {
    const id = await product({ price: 30 })
    await propose({ product_id: id, source: 'ammps', ppv_cents: 2800 })
    const p = await openProposal(id)
    expect(await review(ids.cashier, [p.id], 'apply_now')).toEqual([{ id: p.id, result: 'forbidden' }])
    expect(await review(ids.otherOwner, [p.id], 'apply_now')).toEqual([{ id: p.id, result: 'forbidden' }])
    const cashierView = await as(ids.cashier, async tx => (await tx.query('SELECT count(*)::int AS n FROM price_change_proposals')).rows[0].n)
    expect(cashierView).toBe(0)
  })

  it('applies a price now, with an audit trail and a field clock that beats older offline edits', async () => {
    const id = await product({ price: 49.8 })
    await propose({ product_id: id, source: 'delivery_note', source_ref: 'Kénipharma 2612044596', ppv_cents: 4650 })
    const p = await openProposal(id)
    expect(await review(ids.owner, [p.id], 'apply_now')).toEqual([{ id: p.id, result: 'apply_now' }])
    const row = await one('SELECT price, ppv_cents, source, field_clock ? $2 AS clocked FROM products WHERE id = $1', [id, 'price'])
    expect(row).toEqual({ price: '46.50', ppv_cents: 4650, source: 'delivery_note', clocked: true })
    const audit = await one(`SELECT action, old_values::jsonb->>'ppv_cents' AS old, new_values::jsonb->>'ppv_cents' AS new FROM audit_log WHERE entity_id = $1`, [id])
    expect(audit).toEqual({ action: 'price_change', old: '4980', new: '4650' })
    expect((await one('SELECT status FROM price_change_proposals WHERE id = $1', [p.id])).status).toBe('applied')
  })

  it('waits until the boxes already on the shelf are sold before changing the price', async () => {
    const id = await product({ price: 20, stock: 3 })
    await propose({ product_id: id, source: 'ammps', ppv_cents: 2200 })
    const p = await openProposal(id)
    expect(await review(ids.owner, [p.id], 'after_stock')).toEqual([{ id: p.id, result: 'after_stock' }])
    expect((await openProposal(id)).old_stock_remaining).toBe(3)

    // Une livraison arrive au nouveau prix : elle ne compte pas dans l'ancien stock.
    await pg.query(`INSERT INTO stock_movements (organization_id, product_id, type, quantity) VALUES ($1, $2, 'reception', 10)`, [ORG, id])
    await sale(id, 2)
    expect((await openProposal(id)).old_stock_remaining).toBe(1)
    expect((await one('SELECT price FROM products WHERE id = $1', [id])).price).toBe('20.00')

    await sale(id, 1) // dernière boîte à l'ancien prix
    expect(await openProposal(id)).toBeUndefined()
    expect((await one('SELECT price, ppv_cents FROM products WHERE id = $1', [id]))).toEqual({ price: '22.00', ppv_cents: 2200 })
  })

  it('counts boxes sold between the proposal and the decision', async () => {
    const id = await product({ price: 10, stock: 4 })
    await propose({ product_id: id, source: 'ammps', ppv_cents: 1100 })
    await sale(id, 4)
    const p = await openProposal(id)
    expect(await review(ids.owner, [p.id], 'after_stock')).toEqual([{ id: p.id, result: 'apply_now' }])
    expect((await one('SELECT price FROM products WHERE id = $1', [id])).price).toBe('11.00')
  })

  it('refuses to wait for an uncounted stock', async () => {
    const id = await product({ price: 10, stock: null })
    await propose({ product_id: id, source: 'ammps', ppv_cents: 1200 })
    const p = await openProposal(id)
    expect(await review(ids.owner, [p.id], 'after_stock')).toEqual([{ id: p.id, result: 'stock_unknown' }])
    expect((await openProposal(id)).status).toBe('pending')
  })

  it('creates a proposed new product with an unknown stock', async () => {
    expect(await propose({ kind: 'new_product', source: 'ammps', source_ref: 'ammps:999', ppv_cents: 6590,
      product_data: { name: 'STORIXIA 90 MG — 1 BOITE 7 COMPRIME', price: 65.9, ppv_cents: 6590, stock: 25, is_medicine: 1 } })).toBe('created')
    expect(await propose({ kind: 'new_product', source: 'ammps', source_ref: 'ammps:999', ppv_cents: 6590 })).toBe('open')
    const p = await one(`SELECT id FROM price_change_proposals WHERE source_ref = 'ammps:999'`)
    await review(ids.owner, [p.id], 'apply_now')
    const created = await one(`SELECT name, stock, is_medicine, source, source_ref FROM products WHERE source_ref = 'ammps:999'`)
    expect(created).toEqual({ name: 'STORIXIA 90 MG — 1 BOITE 7 COMPRIME', stock: null, is_medicine: true, source: 'ammps', source_ref: 'ammps:999' })
  })
})

describe('review_delivery_import', () => {
  async function stage(ref, lines, date = '2026-12-08') {
    return (await one(`INSERT INTO delivery_imports (organization_id, supplier_name, delivery_note_ref, delivery_date, lines, created_by)
                       VALUES ($1, 'Kénipharma', $2, $3, $4::jsonb, $5) RETURNING id`, [ORG, ref, date, JSON.stringify(lines), ids.owner])).id
  }

  it('receives a validated delivery note: reception, stock only when counted, supplier price, price proposals', async () => {
    const counted = await product({ price: 49.8, stock: 5 })
    const uncounted = await product({ price: 22.4, stock: null })
    const importId = await stage('2612044596', [])
    const lines = [
      { qty: 2, label: 'FLAGYL ^^500MG BT 20COMP', ppv_cents: 4650, pph_cents: 3074, supplier_code: '0001299', product_id: counted },
      { qty: 1, label: 'ASKARDIL 75 MG 30 CPS DISP', ppv_cents: 2240, pph_cents: 1480, supplier_code: '0006922', product_id: uncounted },
      { qty: 1, label: 'STORIXIA ** 90MG CP BT 7 (CT)', ppv_cents: 6590, pph_cents: 4353, supplier_code: '0004433', create: true }
    ]
    await expect(as(ids.cashier, tx => tx.query('SELECT review_delivery_import($1, $2, $3::jsonb)', [importId, 'apply', JSON.stringify(lines)])))
      .rejects.toThrow(/Droits insuffisants/)
    const result = await as(ids.owner, async tx => (await tx.query('SELECT review_delivery_import($1, $2, $3::jsonb) AS r', [importId, 'apply', JSON.stringify(lines)])).rows[0].r)
    expect(result).toMatchObject({ status: 'applied', units: 4, new_products: 1, price_proposals: 1 })

    expect(await one('SELECT stock FROM products WHERE id = $1', [counted])).toEqual({ stock: 7 })
    expect(await one('SELECT stock FROM products WHERE id = $1', [uncounted])).toEqual({ stock: null })
    const created = await one(`SELECT name, price, stock FROM products WHERE source_ref = 'kénipharma:0004433'`)
    expect(created).toEqual({ name: 'STORIXIA 90MG CP BT 7 (CT)', price: '65.90', stock: null })
    // Le nouveau PPV de Flagyl attend une décision ; l'ancien stock connu (5 boîtes) est retenu.
    const proposal = await openProposal(counted)
    expect(proposal).toMatchObject({ proposed_ppv_cents: 4650, current_ppv_cents: 4980, stock_snapshot: 5, status: 'pending' })
    expect((await one('SELECT price FROM products WHERE id = $1', [counted])).price).toBe('49.80')
    const ps = await one(`SELECT supplier_ref, purchase_price_cents FROM product_suppliers WHERE product_id = $1`, [counted])
    expect(ps).toEqual({ supplier_ref: '0001299', purchase_price_cents: 3074 })
    const moves = await one(`SELECT count(*)::int AS n, sum(quantity)::int AS units FROM stock_movements WHERE type = 'reception' AND reason LIKE 'BL Kénipharma 2612044596'`)
    expect(moves).toEqual({ n: 3, units: 4 })

    // Après écoulement : 5 boîtes à l'ancien prix, pas les 2 qui viennent d'arriver.
    expect(await review(ids.owner, [proposal.id], 'after_stock')).toEqual([{ id: proposal.id, result: 'after_stock' }])
    expect((await openProposal(counted)).old_stock_remaining).toBe(5)
  })

  it('refuses the same delivery note twice and lines without a product', async () => {
    await stage('2612047055', [])
    await expect(stage('2612047055', [])).rejects.toThrow(/delivery_imports_ref_idx/)
    const other = await stage('2612099999', [])
    await expect(as(ids.owner, tx => tx.query('SELECT review_delivery_import($1, $2, $3::jsonb)', [other, 'apply',
      JSON.stringify([{ qty: 1, label: 'INCONNU', ppv_cents: 1000 }])]))).rejects.toThrow(/Fiche à choisir/)
  })
})

describe('catalog_propose_many', () => {
  it('files a batch and counts each outcome', async () => {
    const a = await product({ price: 10 })
    const b = await product({ price: 10 })
    const r = await one('SELECT catalog_propose_many($1, $2::jsonb) AS r', [ORG, JSON.stringify([
      { product_id: a, source: 'ammps', ppv_cents: 1100 }, { product_id: b, source: 'ammps', ppv_cents: 1000 }, { product_id: a, source: 'ammps', ppv_cents: 1100 }
    ])])
    expect(r.r).toEqual({ created: 1, same: 1, open: 1 })
  })
})

describe('catalog_store_entries', () => {
  it('keeps the first-seen date and moves changed_at only on a real change', async () => {
    const row = (hash, ppv) => ({ source: 'ammps', source_key: 't1', data: { ppv_cents: ppv }, data_hash: hash })
    await one('SELECT catalog_store_entries($1::jsonb)', [JSON.stringify([row('h1', 100)])])
    const first = await one(`SELECT changed_at FROM catalog_source_entries WHERE source_key = 't1'`)
    await new Promise(resolve => setTimeout(resolve, 20))
    await one('SELECT catalog_store_entries($1::jsonb)', [JSON.stringify([row('h1', 100)])])
    expect((await one(`SELECT changed_at FROM catalog_source_entries WHERE source_key = 't1'`)).changed_at).toEqual(first.changed_at)
    await one('SELECT catalog_store_entries($1::jsonb)', [JSON.stringify([row('h2', 120)])])
    const after = await one(`SELECT changed_at, data FROM catalog_source_entries WHERE source_key = 't1'`)
    expect(after.data).toEqual({ ppv_cents: 120 })
    expect(after.changed_at > first.changed_at).toBe(true)
  })
})
