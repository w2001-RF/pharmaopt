import { DatabaseAdapter } from './DatabaseAdapter.js'
import { STORAGE_KEYS } from '../../config/index.js'

export const DEFAULT_DB_NAME = 'pharmaopt.db'
export const LEGACY_DB_NAME = 'school_store.db'

/**
 * Stockage des fichiers SQLite dans l'OPFS (Origin Private File System), dossier `sqlite/`.
 * Les données sont liées à l'origine (URL) et au navigateur : voir docs/architecture.md.
 */
export function createOpfsStorage(directoryName = 'sqlite') {
  async function directory() {
    if (!navigator.storage?.getDirectory) {
      throw new Error('Le stockage local des fichiers n’est pas supporté par ce navigateur')
    }
    const root = await navigator.storage.getDirectory()
    return root.getDirectoryHandle(directoryName, { create: true })
  }
  return {
    async read(name) {
      try {
        const handle = await (await directory()).getFileHandle(name)
        return await (await handle.getFile()).arrayBuffer()
      } catch (error) {
        if (error.name === 'NotFoundError') return null
        throw error
      }
    },
    async write(name, bytes) {
      const handle = await (await directory()).getFileHandle(name, { create: true })
      const writable = await handle.createWritable()
      await writable.write(bytes)
      await writable.close()
    },
    async remove(name) {
      try { await (await directory()).removeEntry(name) } catch (error) {
        if (error.name !== 'NotFoundError') throw error
      }
    },
    async list() {
      const names = []
      for await (const [name, handle] of (await directory()).entries()) {
        if (handle.kind === 'file') names.push(name)
      }
      return names.sort()
    }
  }
}

/** Stockage en mémoire (tests, ou navigateur sans OPFS). */
export function createMemoryStorage(initial = {}) {
  const files = new Map(Object.entries(initial))
  return {
    files,
    async read(name) { return files.has(name) ? files.get(name).slice().buffer : null },
    async write(name, bytes) { files.set(name, new Uint8Array(bytes)) },
    async remove(name) { files.delete(name) },
    async list() { return [...files.keys()].sort() }
  }
}

/**
 * SQLiteAdapter - base de données SQL réelle via sql.js.
 *
 * Charge sql.js dynamiquement pour éviter les problèmes d'import Vite
 * et garantir que le WASM est correctement résolu en dev comme en prod.
 *
 * Options :
 *   dbName        nom du fichier (défaut pharmaopt.db)
 *   legacyDbName  ancien fichier repris (copié) si dbName n'existe pas encore
 *   storage       { read, write, remove, list } (défaut : OPFS)
 *   locateFile    résolution du .wasm (tests Node)
 *   seed          false pour ne pas créer les données de démonstration
 */
export class SQLiteAdapter extends DatabaseAdapter {
  constructor(config = {}) {
    super()
    this.dbName = config.dbName || DEFAULT_DB_NAME
    this.legacyDbName = config.legacyDbName === undefined ? LEGACY_DB_NAME : config.legacyDbName
    this.storage = config.storage || createOpfsStorage()
    this.locateFile = config.locateFile || null
    this.seedDemoData = config.seed !== false
    this.sessionStorage = config.sessionStorage || globalThis.sessionStorage
    this.migratedFromLegacy = false
    this.db = null
    this.SQL = null
    this.ready = this._init()
  }

  async _loadSqlJs() {
    const initSqlJs = (await import('sql.js')).default
    if (this.locateFile) return initSqlJs({ locateFile: this.locateFile })
    // Récupération de l'URL du WASM de manière fiable (Vite)
    const sqlWasmUrl = (await import('sql.js/dist/sql-wasm.wasm?url')).default
    return initSqlJs({ locateFile: () => sqlWasmUrl })
  }

  async _init() {
    try {
      this.SQL = await this._loadSqlJs()

      const fileBuffer = await this._loadFromFile()
      this.db = fileBuffer
        ? new this.SQL.Database(new Uint8Array(fileBuffer))
        : new this.SQL.Database()

      if (!fileBuffer) {
        this._createSchema()
        if (this.seedDemoData) this._seed()
      }
      this._ensureSchema()
      await this._saveToFile()

      console.log('✅ SQLite initialisé')
    } catch (e) {
      console.error('❌ Échec init SQLite :', e)
      throw e
    }
  }

  // ============== Persistance ==============
  async _loadFromFile() {
    const current = await this.storage.read(this.dbName)
    if (current || !this.legacyDbName || this.legacyDbName === this.dbName) return current
    // Reprise des données School Store : copie, l'ancien fichier est conservé (retour arrière).
    const legacy = await this.storage.read(this.legacyDbName)
    if (legacy) {
      await this.storage.write(this.dbName, new Uint8Array(legacy))
      this.migratedFromLegacy = true
      console.info(`[SQLite] Données reprises depuis ${this.legacyDbName}`)
    }
    return legacy
  }

  async _saveToFile() {
    if (!this.db) return
    await this.storage.write(this.dbName, this.db.export())
  }

  // ============== Schéma ==============
  _createSchema() {
    this.db.run(`
      CREATE TABLE profiles (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        full_name TEXT,
        password_hash TEXT,
        role TEXT NOT NULL DEFAULT 'agent' CHECK (role IN ('manager','agent')),
        active INTEGER DEFAULT 1,
        created_at TEXT DEFAULT (datetime('now'))
      );
      CREATE TABLE categories (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        description TEXT,
        created_at TEXT DEFAULT (datetime('now'))
      );
      CREATE TABLE clients (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        email TEXT,
        phone TEXT,
        address TEXT,
        notes TEXT,
        discount_percent REAL DEFAULT 0 CHECK (discount_percent >= 0 AND discount_percent <= 100),
        created_at TEXT DEFAULT (datetime('now'))
      );
      CREATE TABLE client_product_prices (
        id TEXT PRIMARY KEY,
        client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
        product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
        price REAL NOT NULL CHECK (price >= 0),
        UNIQUE(client_id, product_id)
      );
      CREATE TABLE products (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT,
        barcode TEXT UNIQUE,
        price REAL NOT NULL CHECK (price >= 0),
        stock INTEGER DEFAULT 0 CHECK (stock >= 0),
        low_stock_threshold INTEGER,
        category_id TEXT REFERENCES categories(id) ON DELETE SET NULL,
        image_url TEXT,
        active INTEGER DEFAULT 1,
        created_at TEXT DEFAULT (datetime('now')),
        updated_at TEXT DEFAULT (datetime('now'))
      );
      CREATE TABLE invoices (
        id TEXT PRIMARY KEY,
        invoice_number TEXT UNIQUE NOT NULL,
        agent_id TEXT REFERENCES profiles(id),
        client_id TEXT REFERENCES clients(id) ON DELETE SET NULL,
        customer_name TEXT,
        total_amount REAL NOT NULL DEFAULT 0,
        paid_amount REAL NOT NULL DEFAULT 0,
        discount_amount REAL NOT NULL DEFAULT 0,
        payment_method TEXT NOT NULL DEFAULT 'cash',
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','cancelled')),
        notes TEXT,
        created_at TEXT DEFAULT (datetime('now'))
      );
      CREATE TABLE invoice_items (
        id TEXT PRIMARY KEY,
        invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
        product_id TEXT REFERENCES products(id) ON DELETE SET NULL,
        product_name TEXT NOT NULL,
        product_barcode TEXT,
        quantity INTEGER NOT NULL CHECK (quantity > 0),
        unit_price REAL NOT NULL,
        total_price REAL NOT NULL,
        returned_quantity INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE payments (
        id TEXT PRIMARY KEY,
        invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
        recorded_by TEXT REFERENCES profiles(id) ON DELETE SET NULL,
        amount REAL NOT NULL CHECK (amount >= 0),
        method TEXT NOT NULL DEFAULT 'cash',
        payment_reference TEXT,
        paid_at TEXT DEFAULT (datetime('now')),
        created_at TEXT DEFAULT (datetime('now'))
      );
      CREATE TABLE stock_adjustments (
        id TEXT PRIMARY KEY,
        product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
        invoice_id TEXT REFERENCES invoices(id) ON DELETE SET NULL,
        changed_by TEXT REFERENCES profiles(id) ON DELETE SET NULL,
        quantity_delta INTEGER NOT NULL,
        reason TEXT NOT NULL DEFAULT 'sale',
        created_at TEXT DEFAULT (datetime('now'))
      );
      CREATE INDEX idx_products_barcode ON products(barcode);
      CREATE INDEX idx_invoices_agent ON invoices(agent_id);
      CREATE INDEX idx_invoices_status ON invoices(status);
      CREATE INDEX idx_invoice_items_invoice ON invoice_items(invoice_id);
      CREATE INDEX idx_payments_invoice ON payments(invoice_id);
      CREATE INDEX idx_stock_adjustments_product ON stock_adjustments(product_id);

      CREATE TRIGGER trg_products_updated AFTER UPDATE ON products
      BEGIN UPDATE products SET updated_at = datetime('now') WHERE id = NEW.id; END;
    `)
  }

  _ensureSchema() {
    try {
      const columns = this.db.exec('PRAGMA table_info(profiles)')[0]?.values || []
      const hasPasswordHash = columns.some(([,, name]) => name === 'password_hash')
      if (!hasPasswordHash) this.db.run('ALTER TABLE profiles ADD COLUMN password_hash TEXT')
      const productColumns = this.db.exec('PRAGMA table_info(products)')[0]?.values || []
      if (!productColumns.some(([,, name]) => name === 'low_stock_threshold')) {
        this.db.run('ALTER TABLE products ADD COLUMN low_stock_threshold INTEGER')
      }
      this.db.run(
        'UPDATE profiles SET password_hash = ? WHERE email = ? AND password_hash IS NULL',
        [this._hashPassword('demo1234'), 'manager@demo.com']
      )
      this.db.run(`CREATE TABLE IF NOT EXISTS clients (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        email TEXT,
        phone TEXT,
        address TEXT,
        notes TEXT,
        discount_percent REAL DEFAULT 0 CHECK (discount_percent >= 0 AND discount_percent <= 100),
        created_at TEXT DEFAULT (datetime('now'))
      )`)
      const clientColumns = this.db.exec('PRAGMA table_info(clients)')[0]?.values || []
      if (!clientColumns.some(([,, name]) => name === 'discount_percent')) {
        this.db.run('ALTER TABLE clients ADD COLUMN discount_percent REAL DEFAULT 0')
      }
      this.db.run(`CREATE TABLE IF NOT EXISTS client_product_prices (
        id TEXT PRIMARY KEY,
        client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
        product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
        price REAL NOT NULL CHECK (price >= 0),
        UNIQUE(client_id, product_id)
      )`)
      const invoiceColumns = this.db.exec('PRAGMA table_info(invoices)')[0]?.values || []
      if (!invoiceColumns.some(([,, name]) => name === 'client_id')) {
        this.db.run('ALTER TABLE invoices ADD COLUMN client_id TEXT REFERENCES clients(id) ON DELETE SET NULL')
      }
      if (!invoiceColumns.some(([,, name]) => name === 'discount_amount')) {
        this.db.run('ALTER TABLE invoices ADD COLUMN discount_amount REAL NOT NULL DEFAULT 0')
      }
      if (!invoiceColumns.some(([,, name]) => name === 'payment_method')) {
        this.db.run('ALTER TABLE invoices ADD COLUMN payment_method TEXT NOT NULL DEFAULT "cash"')
      }
      const invoiceItemColumns = this.db.exec('PRAGMA table_info(invoice_items)')[0]?.values || []
      if (!invoiceItemColumns.some(([,, name]) => name === 'returned_quantity')) {
        this.db.run('ALTER TABLE invoice_items ADD COLUMN returned_quantity INTEGER NOT NULL DEFAULT 0')
      }
      this.db.run(`CREATE TABLE IF NOT EXISTS payments (
        id TEXT PRIMARY KEY,
        invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
        recorded_by TEXT REFERENCES profiles(id) ON DELETE SET NULL,
        amount REAL NOT NULL CHECK (amount >= 0),
        method TEXT NOT NULL DEFAULT 'cash',
        payment_reference TEXT,
        paid_at TEXT DEFAULT (datetime('now')),
        created_at TEXT DEFAULT (datetime('now'))
      )`)
      this.db.run('CREATE INDEX IF NOT EXISTS idx_payments_invoice ON payments(invoice_id)')
      this.db.run(`CREATE TABLE IF NOT EXISTS stock_adjustments (
        id TEXT PRIMARY KEY,
        product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
        invoice_id TEXT REFERENCES invoices(id) ON DELETE SET NULL,
        changed_by TEXT REFERENCES profiles(id) ON DELETE SET NULL,
        quantity_delta INTEGER NOT NULL,
        reason TEXT NOT NULL DEFAULT 'sale',
        created_at TEXT DEFAULT (datetime('now'))
      )`)
      this.db.run('CREATE INDEX IF NOT EXISTS idx_stock_adjustments_product ON stock_adjustments(product_id)')
      this.db.run(
        `INSERT INTO clients (id, name, discount_percent)
         SELECT ?, 'Passager', 0
         WHERE NOT EXISTS (SELECT 1 FROM clients WHERE LOWER(name) = 'passager')`,
        [this._uid()]
      )
    } catch (e) { console.warn('Migration check failed', e) }
  }

  _seed() {
    // Catégories de départ. Aucun produit n'est créé : le catalogue réel est importé
    // ou saisi par la pharmacie (ne jamais fabriquer de références).
    const categories = [
      { id: this._uid(), name: 'Médicaments', description: 'Spécialités pharmaceutiques' },
      { id: this._uid(), name: 'Parapharmacie', description: 'Hygiène, soins, cosmétique' },
      { id: this._uid(), name: 'Dispositifs médicaux', description: 'Matériel et accessoires' }
    ]
    for (const c of categories) {
      this.db.run(
        'INSERT INTO categories (id, name, description) VALUES (?, ?, ?)',
        [c.id, c.name, c.description]
      )
    }
    this.db.run(
      'INSERT INTO clients (id, name, discount_percent) VALUES (?, ?, 0)',
      [this._uid(), 'Passager']
    )
    // Manager démo
    const demoManager = {
      id: this._uid(),
      email: 'manager@demo.com',
      password_hash: this._hashPassword('demo1234'),
      full_name: 'Pharmacien Démo',
      role: 'manager'
    }
    this.db.run(
      'INSERT INTO profiles (id, email, full_name, password_hash, role, active) VALUES (?,?,?,?,?,1)',
      [demoManager.id, demoManager.email, demoManager.full_name, demoManager.password_hash, demoManager.role]
    )
    this._demoManagerId = demoManager.id
    this._demoPasswords = { [demoManager.email]: 'demo1234' }

    // Agent démo
    const demoAgent = {
      id: this._uid(),
      email: 'agent@demo.com',
      password_hash: this._hashPassword('demo1234'),
      full_name: 'Assistant Démo',
      role: 'agent'
    }
    this.db.run(
      'INSERT INTO profiles (id, email, full_name, password_hash, role, active) VALUES (?,?,?,?,?,1)',
      [demoAgent.id, demoAgent.email, demoAgent.full_name, demoAgent.password_hash, demoAgent.role]
    )
    this._demoAgentId = demoAgent.id
    this._demoPasswords = { ...this._demoPasswords, [demoAgent.email]: 'demo1234' }
  }

  // ============== Utilitaires ==============
  _uid() {
    return crypto.randomUUID
      ? crypto.randomUUID()
      : 'id-' + Date.now() + '-' + Math.random().toString(36).slice(2)
  }

  // Hash simple pour démo uniquement - NE PAS UTILISER EN PRODUCTION
  _hashPassword(password) {
    let hash = 0
    for (let i = 0; i < password.length; i++) {
      hash = ((hash << 5) - hash) + password.charCodeAt(i)
      hash |= 0
    }
    return 'h_' + Math.abs(hash).toString(16)
  }

  _verifyPassword(password, hash) {
    return this._hashPassword(password) === hash
  }

  _rowsFromStmt(stmt) {
    const rows = []
    while (stmt.step()) rows.push(stmt.getAsObject())
    stmt.free()
    return rows
  }

  _buildWhereClause(where = {}) {
    const conds = []
    const params = []
    for (const [field, raw] of Object.entries(where)) {
      if (Array.isArray(raw)) {
        const [op, value] = raw
        switch (op) {
          case 'eq':    conds.push(`${field} = ?`); params.push(value); break
          case 'neq':   conds.push(`${field} != ?`); params.push(value); break
          case 'gt':    conds.push(`${field} > ?`);  params.push(value); break
          case 'gte':   conds.push(`${field} >= ?`); params.push(value); break
          case 'lt':    conds.push(`${field} < ?`);  params.push(value); break
          case 'lte':   conds.push(`${field} <= ?`); params.push(value); break
          case 'like':  conds.push(`${field} LIKE ?`);  params.push(`%${value}%`); break
          case 'ilike': conds.push(`LOWER(${field}) LIKE LOWER(?)`); params.push(`%${value}%`); break
          case 'in':
            const placeholders = value.map(() => '?').join(',')
            conds.push(`${field} IN (${placeholders})`)
            params.push(...value)
            break
        }
      } else {
        conds.push(`${field} = ?`)
        params.push(raw)
      }
    }
    return { clause: conds.length ? ' WHERE ' + conds.join(' AND ') : '', params }
  }
  // ============== Auth ==============
  async signIn({ email, password }) {
    await this.ready
    const stmt = this.db.prepare('SELECT * FROM profiles WHERE email = ? AND active = 1')
    stmt.bind([email])
    const user = stmt.step() ? stmt.getAsObject() : null
    stmt.free()
    if (!user || !this._verifyPassword(password, user.password_hash)) {
      throw new Error('Identifiants invalides')
    }
    const session = {
      id: user.id,
      email: user.email,
      fullName: user.full_name,
      role: user.role
    }
    this.sessionStorage?.setItem(STORAGE_KEYS.session, JSON.stringify(session))
    return session
  }

  async signUp({ email, password, fullName, role = 'agent' }) {
    await this.ready
    try {
      const id = this._uid()
      this.db.run(
        'INSERT INTO profiles (id, email, full_name, role, password_hash, active) VALUES (?,?,?,?,?,1)',
        [id, email, fullName || email, role, this._hashPassword(password)]
      )
      await this._saveToFile()
      return { id, email, fullName: fullName || email, role }
    } catch (e) {
      if (String(e.message).includes('UNIQUE')) {
        throw new Error('Cet email est déjà utilisé')
      }
      throw e
    }
  }

  async signOut() {
    this.sessionStorage?.removeItem(STORAGE_KEYS.session)
    return true
  }

  async getCurrentUser() {
    const raw = this.sessionStorage?.getItem(STORAGE_KEYS.session)
    return raw ? JSON.parse(raw) : null
  }

  onAuthStateChange(callback) {
    this.getCurrentUser().then(callback)
    return () => {}
  }

  // ============== CRUD ==============
  async find(resource, options = {}) {
    await this.ready
    const { clause, params } = this._buildWhereClause(options.where)
    let sql = `SELECT ${options.select || '*'} FROM ${resource}${clause}`
    if (options.orderBy) {
      const dir = options.orderBy.ascending === false ? 'DESC' : 'ASC'
      sql += ` ORDER BY ${options.orderBy.field} ${dir}`
    }
    if (options.limit != null) {
      sql += ` LIMIT ${options.limit}`
      if (options.offset) sql += ` OFFSET ${options.offset}`
    }
    const stmt = this.db.prepare(sql)
    stmt.bind(params)
    return this._rowsFromStmt(stmt)
  }

  async findById(resource, id) {
    await this.ready
    const stmt = this.db.prepare(`SELECT * FROM ${resource} WHERE id = ?`)
    stmt.bind([id])
    const row = stmt.step() ? stmt.getAsObject() : null
    stmt.free()
    return row
  }

  async findOne(resource, filters = {}) {
    const rows = await this.find(resource, { where: filters, limit: 1 })
    return rows[0] || null
  }

  async create(resource, data) {
    await this.ready
    const id = data.id || this._uid()
    const record = { ...data, id, created_at: new Date().toISOString() }
    const fields = Object.keys(record)
    const placeholders = fields.map(() => '?').join(',')
    const values = fields.map(f => record[f])
    try {
      this.db.run(
        `INSERT INTO ${resource} (${fields.join(',')}) VALUES (${placeholders})`,
        values
      )
      await this._saveToFile()
      return record
    } catch (e) {
      if (String(e.message).includes('UNIQUE')) {
        throw new Error(`Violation de contrainte d'unicité sur ${resource}`)
      }
      throw e
    }
  }

  async update(resource, id, data) {
    await this.ready
    const fields = Object.keys(data)
    if (fields.length === 0) return await this.findById(resource, id)
    const setClause = fields.map(f => `${f} = ?`).join(', ')
    const values = fields.map(f => data[f])
    this.db.run(
      `UPDATE ${resource} SET ${setClause}, updated_at = datetime('now') WHERE id = ?`,
      [...values, id]
    )
    await this._saveToFile()
    return await this.findById(resource, id)
  }

  async delete(resource, id) {
    await this.ready
    this.db.run(`DELETE FROM ${resource} WHERE id = ?`, [id])
    await this._saveToFile()
    return true
  }

  async count(resource, filters = {}) {
    const rows = await this.find(resource, { where: filters })
    return rows.length
  }

  // ============== Real-time (polling simple) ==============
  // SQLite n'a pas de pub/sub natif. On émule via polling.
  _pollingChannels = new Map()

  subscribe(resource, callback) {
    const intervalId = setInterval(async () => {
      const rows = await this.find(resource)
      callback({ event: 'sync', new: rows, old: null })
    }, 3000)
    const channel = { intervalId, resource }
    this._pollingChannels.set(resource, channel)
    return channel
  }

  unsubscribe(channel) {
    if (channel && channel.intervalId) {
      clearInterval(channel.intervalId)
      this._pollingChannels.delete(channel.resource)
    }
  }

  // ============== Utilitaires de dev ==============
  async reset() {
    this.db.run('DELETE FROM invoice_items')
    this.db.run('DELETE FROM invoices')
    this.db.run('DELETE FROM products')
    this.db.run('DELETE FROM client_product_prices')
    this.db.run('DELETE FROM categories')
    this.db.run('DELETE FROM profiles')
    this._seed()
    await this._saveToFile()
  }

  async rpc() { throw new Error('RPC non supporté en SQLite (utilisez les transactions)') }
}
