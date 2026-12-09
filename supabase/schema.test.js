// @vitest-environment node
/**
 * Exécute supabase/schema.sql dans un vrai PostgreSQL (PGlite, en mémoire) avec un
 * schéma `auth` minimal imitant Supabase, puis vérifie l'isolation entre pharmacies,
 * les rôles et les règles du journal. Aucun accès réseau.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { PGlite } from '@electric-sql/pglite'

vi.mock('../src/services/database/index.js', () => ({ db: {} }))
const { PRODUCT_LIST_COLUMNS } = await import('../src/services/catalog/productImage.js')

const dir = path.resolve(process.cwd(), 'supabase')
const schema = readFileSync(path.join(dir, 'schema.sql'), 'utf8')

const AUTH_STUB = `
  CREATE ROLE anon NOLOGIN;
  CREATE ROLE authenticated NOLOGIN;
  CREATE SCHEMA auth;
  CREATE TABLE auth.users (id UUID PRIMARY KEY, email TEXT, raw_user_meta_data JSONB DEFAULT '{}'::jsonb);
  CREATE FUNCTION auth.uid() RETURNS UUID LANGUAGE sql STABLE AS
    $$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  CREATE FUNCTION auth.role() RETURNS TEXT LANGUAGE sql STABLE AS
    $$ SELECT COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), 'anon') $$;
  GRANT USAGE ON SCHEMA public, auth TO anon, authenticated;
  GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA auth TO anon, authenticated;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated;
`

const ids = {
  owner: '10000000-0000-0000-0000-000000000001',
  cashier: '10000000-0000-0000-0000-000000000002',
  stranger: '10000000-0000-0000-0000-000000000003',
  otherOwner: '10000000-0000-0000-0000-000000000004'
}
const DEFAULT_ORG = '00000000-0000-0000-0000-000000000001'
const OTHER_ORG = '00000000-0000-0000-0000-0000000000aa'

let pg

/** Exécute `fn` en tant qu'utilisateur authentifié (RLS active). */
async function as(userId, fn) {
  return pg.transaction(async tx => {
    await tx.exec(`SET LOCAL ROLE authenticated`)
    await tx.query(`SELECT set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claim.role', 'authenticated', true)`, [userId])
    return fn(tx)
  })
}

async function signUp(id, email, meta = {}) {
  await pg.query('INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1, $2, $3)', [id, email, meta])
}

beforeAll(async () => {
  pg = new PGlite()
  await pg.exec(AUTH_STUB)
  await pg.exec(schema)

  await signUp(ids.owner, 'titulaire@pharmacie.test')
  // Tentative d'auto-promotion via les métadonnées d'inscription : doit être ignorée.
  await signUp(ids.cashier, 'vendeur@pharmacie.test', { role: 'manager', full_name: 'Vendeur' })
  await signUp(ids.stranger, 'inconnu@exemple.test', { role: 'manager' })
  await signUp(ids.otherOwner, 'autre@pharmacie.test')

  // Invitation du vendeur (équivalent de la fonction Edge, clé service = superuser ici)
  await pg.query(`INSERT INTO organization_members (organization_id, user_id, role) VALUES ($1, $2, 'cashier')`, [DEFAULT_ORG, ids.cashier])
  await pg.query(`INSERT INTO organizations (id, name) VALUES ($1, 'Autre pharmacie')`, [OTHER_ORG])
  await pg.query(`INSERT INTO organization_members (organization_id, user_id, role) VALUES ($1, $2, 'owner')`, [OTHER_ORG, ids.otherOwner])
}, 60000)

describe('supabase/schema.sql', () => {
  it('matches the database built by applying the migrations in order', async () => {
    const files = readdirSync(path.join(dir, 'migrations')).filter(f => f.endsWith('.sql')).sort()
    expect(files[0]).toBe('20261206000000_pharmaopt_init.sql')
    const fromMigrations = new PGlite()
    await fromMigrations.exec(AUTH_STUB)
    for (const f of files) await fromMigrations.exec(readFileSync(path.join(dir, 'migrations', f), 'utf8'))
    // Colonnes, contraintes, index et politiques RLS du schéma public.
    const shape = async db => {
      const q = async sql => (await db.query(sql)).rows.map(r => Object.values(r).join(' | '))
      return {
        columns: await q(`SELECT table_name, column_name, data_type, is_nullable, column_default
          FROM information_schema.columns WHERE table_schema = 'public' ORDER BY 1, 2`),
        constraints: await q(`SELECT conrelid::regclass::text, pg_get_constraintdef(oid) FROM pg_constraint
          WHERE connamespace = 'public'::regnamespace ORDER BY 1, 2`),
        indexes: await q(`SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' ORDER BY 1`),
        policies: await q(`SELECT tablename, policyname, cmd, qual, with_check FROM pg_policies
          WHERE schemaname = 'public' ORDER BY 1, 2`)
      }
    }
    expect(await shape(fromMigrations)).toEqual(await shape(pg))
    await fromMigrations.close()
  }, 60000)

  it('makes only the first account owner and ignores self-declared roles', async () => {
    const { rows } = await pg.query('SELECT id, role FROM profiles ORDER BY email')
    const role = Object.fromEntries(rows.map(r => [r.id, r.role]))
    expect(role[ids.owner]).toBe('manager')
    expect(role[ids.cashier]).toBe('agent')
    expect(role[ids.stranger]).toBe('agent')
    expect(role[ids.otherOwner]).toBe('manager') // owner de l'autre pharmacie
    const { rows: m } = await pg.query('SELECT role FROM organization_members WHERE user_id = $1', [ids.owner])
    expect(m).toEqual([{ role: 'owner' }])
  })

  it('isolates each pharmacy', async () => {
    await as(ids.owner, tx => tx.query(`INSERT INTO products (name, price, ppv_cents) VALUES ('Doliprane 1000 mg', 25.5, 2550)`))
    await as(ids.otherOwner, tx => tx.query(`INSERT INTO products (name, price) VALUES ('Produit B', 10)`))

    const own = await as(ids.owner, tx => tx.query('SELECT name, organization_id FROM products'))
    expect(own.rows).toEqual([{ name: 'Doliprane 1000 mg', organization_id: DEFAULT_ORG }])
    const other = await as(ids.otherOwner, tx => tx.query('SELECT name FROM products'))
    expect(other.rows.map(r => r.name)).toEqual(['Produit B'])
    const stranger = await as(ids.stranger, tx => tx.query('SELECT count(*)::int AS n FROM products'))
    expect(stranger.rows[0].n).toBe(0)
  })

  it('lets a cashier enter journal lines but not edit the catalogue or correct lines', async () => {
    await expect(as(ids.cashier, tx => tx.query(`INSERT INTO products (name) VALUES ('Interdit')`))).rejects.toThrow(/row-level security/)

    const { rows: [entry] } = await as(ids.cashier, tx => tx.query(
      `INSERT INTO sales_entries (entered_by, label, price_cents, sale_date_precision) VALUES ($1, 'دواء', 1200, 'inconnue') RETURNING id, quantity, sale_date`,
      [ids.cashier]
    ))
    expect(entry).toMatchObject({ quantity: null, sale_date: null })

    // Pas de saisie au nom d'un autre
    await expect(as(ids.cashier, tx => tx.query(
      `INSERT INTO sales_entries (entered_by, label, price_cents, sale_date_precision) VALUES ($1, 'x', 100, 'inconnue')`, [ids.owner]
    ))).rejects.toThrow(/row-level security/)

    // Correction réservée aux responsables : la mise à jour du vendeur ne touche aucune ligne
    const res = await as(ids.cashier, tx => tx.query(`UPDATE sales_entries SET status = 'annulee' WHERE id = $1`, [entry.id]))
    expect(res.affectedRows).toBe(0)
    const ok = await as(ids.owner, tx => tx.query(`UPDATE sales_entries SET status = 'annulee' WHERE id = $1`, [entry.id]))
    expect(ok.affectedRows).toBe(1)
    await expect(as(ids.owner, tx => tx.query(`UPDATE sales_entries SET status = 'active' WHERE id = $1`, [entry.id]))).rejects.toThrow(/annulée/)
    await expect(pg.query(`DELETE FROM sales_entries WHERE id = $1`, [entry.id])).rejects.toThrow(/Suppression interdite/)
  })

  it('keeps audit log and stock movements append-only', async () => {
    const { rows: [p] } = await as(ids.owner, tx => tx.query(`SELECT id FROM products LIMIT 1`))
    await as(ids.owner, tx => tx.query(
      `INSERT INTO stock_movements (product_id, type, quantity, created_by) VALUES ($1, 'reception', 10, $2)`, [p.id, ids.owner]
    ))
    await as(ids.owner, tx => tx.query(
      `INSERT INTO stock_movements (product_id, type, quantity, reason, created_by) VALUES ($1, 'ajustement', -12, 'casse constatée', $2)`, [p.id, ids.owner]
    ))
    // Un stock négatif reste visible (anomalie), il n'est pas ramené à zéro
    const { rows: [level] } = await as(ids.owner, tx => tx.query(`SELECT quantity FROM stock_levels WHERE product_id = $1`, [p.id]))
    expect(level.quantity).toBe(-2)
    await expect(pg.query(`UPDATE stock_movements SET quantity = 1`)).rejects.toThrow(/ajout seul/)

    await as(ids.cashier, tx => tx.query(
      `INSERT INTO audit_log (entity, entity_id, action, performed_by) VALUES ('sales_entries', 'x', 'create', $1)`, [ids.cashier]
    ))
    await expect(pg.query(`DELETE FROM audit_log`)).rejects.toThrow(/ajout seul/)
  })

  it('only lets owners grant the owner role', async () => {
    await pg.query(`INSERT INTO organization_members (organization_id, user_id, role) VALUES ($1, $2, 'manager')`, [OTHER_ORG, ids.stranger])
    await expect(as(ids.stranger, tx => tx.query(
      `INSERT INTO organization_members (organization_id, user_id, role) VALUES ($1, $2, 'owner')`, [OTHER_ORG, ids.cashier]
    ))).rejects.toThrow(/row-level security/)
    const { rows: [p] } = await pg.query('SELECT role FROM profiles WHERE id = $1', [ids.stranger])
    expect(p.role).toBe('manager') // dérivé de la nouvelle adhésion
  })
})

describe('caisse (POS)', () => {
  const sell = (userId, lines, extra = {}) => as(userId, tx => tx.query(
    `SELECT * FROM create_invoice_transaction($1, $2, $3, $4::jsonb, $5, $6, $7, $8)`,
    [extra.number ?? null, extra.client ?? null, null, JSON.stringify(lines), extra.discount ?? 0, extra.paid ?? 1000, 'cash', null]
  ))
  let known, unknown

  beforeAll(async () => {
    const insert = (name, stock) => pg.query(
      `INSERT INTO products (organization_id, name, barcode, price, stock) VALUES ($1, $2, $3, 20, $4) RETURNING id`,
      [DEFAULT_ORG, name, `POS-${name}`, stock]
    )
    known = (await insert('Connu', 5)).rows[0].id
    unknown = (await insert('Inconnu', null)).rows[0].id
  })

  it('lets a cashier sell; stock decreases only when it is known', async () => {
    const { rows: [inv] } = await sell(ids.cashier, [{ product_id: known, quantity: 2 }, { product_id: unknown, quantity: 3 }])
    expect(inv).toMatchObject({ status: 'paid', total_amount: '100.00', paid_amount: '100.00', agent_id: ids.cashier })
    const { rows } = await pg.query(`SELECT id, stock FROM products WHERE id IN ($1, $2)`, [known, unknown])
    expect(Object.fromEntries(rows.map(r => [r.id, r.stock]))).toEqual({ [known]: 3, [unknown]: null })
    const { rows: moves } = await pg.query(`SELECT product_id, type, quantity FROM stock_movements WHERE source_id = $1`, [inv.id])
    expect(moves).toEqual([{ product_id: known, type: 'sortie', quantity: -2 }])
    const { rows: items } = await pg.query(`SELECT product_id, stock_tracked FROM invoice_items WHERE invoice_id = $1 ORDER BY stock_tracked`, [inv.id])
    expect(items.map(i => i.stock_tracked)).toEqual([false, true])
  })

  it('refuses a sale above a known stock, and writes nothing', async () => {
    await expect(sell(ids.cashier, [{ product_id: known, quantity: 99 }])).rejects.toThrow(/stock insuffisant/)
    const { rows: [p] } = await pg.query(`SELECT stock FROM products WHERE id = $1`, [known])
    expect(p.stock).toBe(3)
  })

  it('applies the pharmacy settings: discount and ceiling, configurable by the owner only', async () => {
    await expect(sell(ids.cashier, [{ product_id: unknown, quantity: 1 }], { discount: 1 })).rejects.toThrow(/remise non autorisée/)
    await expect(as(ids.cashier, tx => tx.query(
      `INSERT INTO pos_settings (organization_id, discount_roles) VALUES ($1, ARRAY['cashier'])`, [DEFAULT_ORG]
    ))).rejects.toThrow(/row-level security/)
    await expect(as(ids.cashier, tx => tx.query(
      `SELECT * FROM save_pos_settings(ARRAY['cashier'], ARRAY['cashier'], ARRAY['cashier'], 100)`
    ))).rejects.toThrow(/row-level security/)
    const { rows: [saved] } = await as(ids.owner, tx => tx.query(
      `SELECT * FROM save_pos_settings(ARRAY['owner','manager','cashier'], ARRAY['owner','cashier'], ARRAY['owner','manager'], 10, 'Pharmacie Test', 'Merci')`
    ))
    expect(saved).toMatchObject({ organization_id: DEFAULT_ORG, max_discount_percent: 10, receipt_footer: 'Merci', updated_by: ids.owner })
    const { rows: [inv] } = await sell(ids.cashier, [{ product_id: unknown, quantity: 1 }], { discount: 2 })
    expect(inv.total_amount).toBe('18.00')
    await expect(sell(ids.cashier, [{ product_id: unknown, quantity: 1 }], { discount: 5 })).rejects.toThrow(/plafond/)
    const { rows: [big] } = await sell(ids.owner, [{ product_id: unknown, quantity: 1 }], { discount: 15 })
    expect(big.total_amount).toBe('5.00')
  })

  it('a walk-in customer pays everything; invoices cannot be written directly', async () => {
    await expect(sell(ids.cashier, [{ product_id: unknown, quantity: 1 }], { paid: 5 })).rejects.toThrow(/passage/)
    await expect(as(ids.owner, tx => tx.query(
      `INSERT INTO invoices (organization_id, invoice_number, subtotal_amount, total_amount) VALUES ($1, 'X', 0, 0)`, [DEFAULT_ORG]
    ))).rejects.toThrow(/row-level security/)
    // Membre d'une autre pharmacie : le produit d'ici lui est invisible
    await expect(sell(ids.stranger, [{ product_id: unknown, quantity: 1 }])).rejects.toThrow(/introuvable/)
  })

  it('cancels with a reason, gives tracked stock back, and only for allowed roles', async () => {
    const { rows: [inv] } = await sell(ids.cashier, [{ product_id: known, quantity: 1 }])
    await expect(as(ids.cashier, tx => tx.query(`SELECT * FROM cancel_invoice($1, 'erreur')`, [inv.id]))).rejects.toThrow(/non autorisée/)
    await expect(as(ids.owner, tx => tx.query(`SELECT * FROM cancel_invoice($1, '  ')`, [inv.id]))).rejects.toThrow(/motif/)
    const before = (await pg.query(`SELECT stock FROM products WHERE id = $1`, [known])).rows[0].stock
    const { rows: [cancelled] } = await as(ids.owner, tx => tx.query(`SELECT * FROM cancel_invoice($1, 'erreur de saisie')`, [inv.id]))
    expect(cancelled).toMatchObject({ status: 'cancelled', cancel_reason: 'erreur de saisie', cancelled_by: ids.owner })
    expect((await pg.query(`SELECT stock FROM products WHERE id = $1`, [known])).rows[0].stock).toBe(before + 1)
    const { rows: audit } = await pg.query(`SELECT action FROM audit_log WHERE entity = 'invoice' AND entity_id = $1 ORDER BY performed_at, action`, [inv.id])
    expect(audit.map(a => a.action).sort()).toEqual(['cancel', 'create'])
  })

  it('lists every product column but the full photo (and the sync fields)', async () => {
    const { rows } = await pg.query(`SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'products'`)
    const all = rows.map(r => r.column_name).sort()
    expect([...PRODUCT_LIST_COLUMNS].sort()).toEqual(all.filter(c => !['image_url', 'field_clock', 'sync_txid'].includes(c)))
  })

  it('keeps the photo thumbnail in step with the photo', async () => {
    const thumbOf = async id => (await pg.query('SELECT image_thumb, has_image FROM products WHERE id = $1', [id])).rows[0]
    const online = 'https://images.openfoodfacts.org/images/products/611/000/000/0000/front_fr.3.400.jpg'
    const { rows: [p] } = await pg.query(
      `INSERT INTO products (organization_id, name, price, image_url) VALUES ($1, 'Photo en ligne', 10, $2) RETURNING id`, [DEFAULT_ORG, online]
    )
    expect(await thumbOf(p.id)).toEqual({ image_thumb: online, has_image: true })
    // Photo importée avec sa miniature, puis photo remplacée sans miniature : l'ancienne est effacée.
    await pg.query(`UPDATE products SET image_url = 'data:image/webp;base64,FULL', image_thumb = 'data:image/webp;base64,T' WHERE id = $1`, [p.id])
    expect(await thumbOf(p.id)).toEqual({ image_thumb: 'data:image/webp;base64,T', has_image: true })
    await pg.query(`UPDATE products SET image_url = 'data:image/webp;base64,OTHER' WHERE id = $1`, [p.id])
    expect(await thumbOf(p.id)).toEqual({ image_thumb: null, has_image: true })
    // Photo retirée : plus de miniature.
    await pg.query(`UPDATE products SET image_url = NULL, image_thumb = 'data:x' WHERE id = $1`, [p.id])
    expect(await thumbOf(p.id)).toEqual({ image_thumb: null, has_image: false })
    // Une application restée en cache renvoie has_image : la valeur est ignorée, l'écriture passe.
    await pg.query(`UPDATE products SET name = 'Renommé', has_image = true WHERE id = $1`, [p.id])
    expect(await thumbOf(p.id)).toEqual({ image_thumb: null, has_image: false })
    await pg.query(`UPDATE products SET image_url = $2, has_image = false WHERE id = $1`, [p.id, online])
    expect(await thumbOf(p.id)).toEqual({ image_thumb: online, has_image: true })
    // Une miniature trop lourde est refusée : la liste reste légère.
    await expect(pg.query(`UPDATE products SET image_url = 'data:y', image_thumb = repeat('x', 40001) WHERE id = $1`, [p.id])).rejects.toThrow(/check constraint/)
  })
})
