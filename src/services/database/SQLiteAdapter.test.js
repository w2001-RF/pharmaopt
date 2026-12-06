// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import path from 'node:path'
import initSqlJs from 'sql.js'
import { SQLiteAdapter, createMemoryStorage, DEFAULT_DB_NAME, LEGACY_DB_NAME } from './SQLiteAdapter.js'
import { buildSalesEntry, buildCreationAudit, buildCancellation } from '../sales/salesEntries.js'

const wasmDir = path.resolve(process.cwd(), 'node_modules/sql.js/dist')
const locateFile = file => path.join(wasmDir, file)

async function makeAdapter(options = {}) {
  const adapter = new SQLiteAdapter({ storage: createMemoryStorage(), locateFile, ...options })
  await adapter.ready
  return adapter
}

function scalar(adapter, sql, params = []) {
  return adapter.db.exec(sql, params)[0]?.values?.[0]?.[0]
}

async function addEntry(adapter, input = { label: 'Doliprane', price: '25,50' }) {
  const { entry } = buildSalesEntry(input, { userId: 'u1', id: crypto.randomUUID() })
  const [created] = await adapter.transaction([
    { type: 'create', resource: 'sales_entries', data: entry },
    { type: 'create', resource: 'audit_log', data: buildCreationAudit(entry, { userId: 'u1' }) }
  ])
  return created
}

describe('SQLiteAdapter (schéma réel)', () => {
  it('creates a fresh pharmacy database without fictitious products', async () => {
    const adapter = await makeAdapter()
    expect(scalar(adapter, 'SELECT COUNT(*) FROM products')).toBe(0)
    expect(scalar(adapter, "SELECT COUNT(*) FROM categories WHERE name = 'Médicaments'")).toBe(1)
    expect(scalar(adapter, "SELECT COUNT(*) FROM sqlite_master WHERE name IN ('sales_entries','import_batches','audit_log')")).toBe(3)
    expect(adapter.storage.files.has(DEFAULT_DB_NAME)).toBe(true)
  })

  it('takes over an existing School Store database and keeps the original', async () => {
    const SQL = await initSqlJs({ locateFile })
    const legacy = new SQL.Database()
    legacy.run(`CREATE TABLE profiles (id TEXT PRIMARY KEY, email TEXT, full_name TEXT, password_hash TEXT, role TEXT, active INTEGER, created_at TEXT);
      CREATE TABLE categories (id TEXT PRIMARY KEY, name TEXT, description TEXT, created_at TEXT);
      CREATE TABLE products (id TEXT PRIMARY KEY, name TEXT, price REAL, stock INTEGER, created_at TEXT, updated_at TEXT);
      CREATE TABLE invoices (id TEXT PRIMARY KEY, invoice_number TEXT, created_at TEXT);
      CREATE TABLE invoice_items (id TEXT PRIMARY KEY, invoice_id TEXT, product_id TEXT);
      INSERT INTO products (id, name, price, stock) VALUES ('p1', 'Produit existant', 12.5, 3);`)
    const storage = createMemoryStorage({ [LEGACY_DB_NAME]: legacy.export() })
    legacy.close()

    const warn = vi.spyOn(console, 'warn')
    const adapter = await makeAdapter({ storage })
    // Les migrations héritées doivent toutes s'appliquer (régression : index de colonne PRAGMA)
    expect(warn).not.toHaveBeenCalledWith('Migration check failed', expect.anything())
    warn.mockRestore()
    const productColumns = adapter.db.exec('PRAGMA table_info(products)')[0].values.map(([, name]) => name)
    expect(productColumns).toContain('low_stock_threshold')
    expect(scalar(adapter, "SELECT COUNT(*) FROM sqlite_master WHERE name IN ('clients','payments','stock_adjustments')")).toBe(3)
    expect(adapter.migratedFromLegacy).toBe(true)
    expect((await adapter.findById('products', 'p1')).name).toBe('Produit existant')
    expect(storage.files.has(LEGACY_DB_NAME)).toBe(true)
    expect(scalar(adapter, "SELECT COUNT(*) FROM sqlite_master WHERE name = 'sales_entries'")).toBe(1)
  })

  it('stores a journal line with its audit record atomically', async () => {
    const adapter = await makeAdapter()
    const created = await addEntry(adapter)
    const row = await adapter.findById('sales_entries', created.id)
    expect(row).toMatchObject({ label: 'Doliprane', price_cents: 2550, quantity: null, sale_date: null, sale_date_precision: 'inconnue', status: 'active' })
    expect(scalar(adapter, 'SELECT COUNT(*) FROM audit_log WHERE entity_id = ?', [created.id])).toBe(1)
  })

  it('rolls back every write when one operation fails', async () => {
    const adapter = await makeAdapter()
    const { entry } = buildSalesEntry({ label: 'A', price: '10' }, { userId: 'u1', id: 'ok-1' })
    await expect(adapter.transaction([
      { type: 'create', resource: 'sales_entries', data: entry },
      { type: 'create', resource: 'sales_entries', data: { ...entry, id: 'bad', price_cents: 0 } }
    ])).rejects.toThrow()
    expect(await adapter.findById('sales_entries', 'ok-1')).toBeNull()
  })

  it('enforces journal rules in the database itself', async () => {
    const adapter = await makeAdapter()
    const created = await addEntry(adapter)
    const base = { ...created, id: 'x' }
    await expect(adapter.create('sales_entries', { ...base, id: 'x1', price_cents: 12.5 })).rejects.toThrow()
    await expect(adapter.create('sales_entries', { ...base, id: 'x2', quantity: 0 })).rejects.toThrow()
    await expect(adapter.create('sales_entries', { ...base, id: 'x3', sale_date: '2026-01-01', sale_date_precision: 'inconnue' })).rejects.toThrow()
    await expect(adapter.delete('sales_entries', created.id)).rejects.toThrow(/Suppression interdite/)
    await expect(adapter.update('sales_entries', created.id, { entered_by: 'someone-else' })).rejects.toThrow()

    const { patch, audit } = buildCancellation(created, { userId: 'u1', reason: 'erreur' })
    await adapter.transaction([
      { type: 'update', resource: 'sales_entries', id: created.id, data: patch },
      { type: 'create', resource: 'audit_log', data: audit }
    ])
    await expect(adapter.update('sales_entries', created.id, { status: 'active' })).rejects.toThrow()
    const auditId = scalar(adapter, 'SELECT id FROM audit_log LIMIT 1')
    expect(() => adapter.db.run('DELETE FROM audit_log WHERE id = ?', [auditId])).toThrow()
  })

  it('restores a backup on a blank machine and keeps a safety copy', async () => {
    const source = await makeAdapter()
    await addEntry(source, { label: 'دواء', price: '12' })
    await addEntry(source, { label: 'Smecta', price: '30', sale_date: '2026-01-02' })
    const backup = await source.exportBackup()

    const blank = await makeAdapter()
    const check = await blank.validateBackup(backup)
    expect(check).toMatchObject({ ok: true, counts: { sales_entries: 2 } })

    const result = await blank.restoreBackup(backup)
    expect(result.safetyCopy).toMatch(/avant-restauration/)
    const rows = await blank.find('sales_entries', { orderBy: { field: 'label' } })
    expect(rows.map(r => r.label)).toEqual(['Smecta', 'دواء'])
    expect(await blank.listSnapshots()).toContain(result.safetyCopy)

    // Persisté : une nouvelle instance sur le même stockage relit les données restaurées
    const reopened = await makeAdapter({ storage: blank.storage })
    expect(await reopened.count('sales_entries')).toBe(2)
  })

  it('rejects files that are not valid backups without touching the data', async () => {
    const adapter = await makeAdapter()
    await addEntry(adapter)
    expect(await adapter.validateBackup(new TextEncoder().encode('pas une base'))).toMatchObject({ ok: false })
    await expect(adapter.restoreBackup(new TextEncoder().encode('pas une base'))).rejects.toThrow(/invalide/)
    expect(await adapter.count('sales_entries')).toBe(1)
  })

  it('takes one automatic snapshot per day', async () => {
    const adapter = await makeAdapter()
    await adapter._autoSnapshot()
    const autos = (await adapter.listSnapshots()).filter(name => name.includes('.auto-'))
    expect(autos).toHaveLength(1)
  })
})
