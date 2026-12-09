import { DatabaseAdapter } from './DatabaseAdapter.js'
import { STORAGE_KEYS } from '../../config/index.js'
import { uuid } from '../../utils/uuid.js'

export const DEFAULT_DB_NAME = 'pharmaopt.db'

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

/** Colonnes ajoutées à products pour le catalogue des médicaments (phase 3). */
export const PRODUCT_REFERENCE_COLUMNS = [
  ['dci', 'TEXT'],
  ['dosage', 'TEXT'],
  ['dosage_form', 'TEXT'],
  ['presentation', 'TEXT'],
  ['laboratory', 'TEXT'],
  ['therapeutic_class', 'TEXT'],
  ['ppv_cents', 'INTEGER CHECK (ppv_cents IS NULL OR ppv_cents > 0)'],
  ['hospital_price_cents', 'INTEGER CHECK (hospital_price_cents IS NULL OR hospital_price_cents > 0)'],
  ['practiced_price_cents', 'INTEGER CHECK (practiced_price_cents IS NULL OR practiced_price_cents > 0)'],
  ['reimbursement_rate', 'INTEGER CHECK (reimbursement_rate IS NULL OR reimbursement_rate BETWEEN 0 AND 100)'],
  ['is_generic', 'INTEGER'],
  ['is_medicine', 'INTEGER'],
  ['requires_prescription', 'INTEGER'],
  ['source', 'TEXT'],
  ['source_ref', 'TEXT'],
  // Fiche réglementaire (vides tant qu'une source autorisée ou le pharmacien ne les remplit pas)
  ['composition', 'TEXT'],
  ['atc_code', 'TEXT'],
  ['market_status', "TEXT CHECK (market_status IS NULL OR market_status IN ('marketed', 'not_marketed', 'withdrawn'))"],
  ['tableau', "TEXT CHECK (tableau IS NULL OR tableau IN ('A', 'B', 'C'))"],
  ['product_nature', 'TEXT'],
  ['is_reimbursable', 'INTEGER'],
  ['notice_url', 'TEXT'],
  // Miniature de la photo (la photo complète reste dans image_url)
  ['image_thumb', 'TEXT']
]

/**
 * SQLiteAdapter - base de données SQL réelle via sql.js.
 *
 * Charge sql.js dynamiquement pour éviter les problèmes d'import Vite
 * et garantir que le WASM est correctement résolu en dev comme en prod.
 *
 * Options :
 *   dbName        nom du fichier (défaut pharmaopt.db)
 *   storage       { read, write, remove, list } (défaut : OPFS)
 *   initialData   async () => Uint8Array | null : base de départ utilisée au tout premier
 *                 lancement (data/pharmaopt.db, catalogue de référence inclus). À défaut,
 *                 la base est créée vide.
 *   locateFile    résolution du .wasm (tests Node)
 *   seed          false pour ne pas créer les données de démonstration
 */
export class SQLiteAdapter extends DatabaseAdapter {
  constructor(config = {}) {
    super()
    this.dbName = config.dbName || DEFAULT_DB_NAME
    this.storage = config.storage || createOpfsStorage()
    this.locateFile = config.locateFile || null
    this.seedDemoData = config.seed !== false
    this.sessionStorage = config.sessionStorage || globalThis.sessionStorage
    this.initialData = config.initialData || null
    this.startedFromInitialData = false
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

      let fileBuffer = await this._loadFromFile()
      if (!fileBuffer && this.initialData) {
        fileBuffer = await this._loadInitialData()
        this.startedFromInitialData = !!fileBuffer
      }
      this.db = fileBuffer
        ? new this.SQL.Database(new Uint8Array(fileBuffer))
        : new this.SQL.Database()

      if (!fileBuffer) {
        this._createSchema()
        if (this.seedDemoData) this._seed()
      }
      this._ensureSchema()
      this._ensurePharmaOptSchema()
      await this._saveToFile()
      await this._autoSnapshot()

      console.log('✅ SQLite initialisé')
    } catch (e) {
      console.error('❌ Échec init SQLite :', e)
      throw e
    }
  }

  // ============== Persistance ==============
  async _loadFromFile() {
    return this.storage.read(this.dbName)
  }

  /** Base de départ (data/pharmaopt.db). Un échec n'empêche pas de démarrer avec une base vide. */
  async _loadInitialData() {
    try {
      const bytes = await this.initialData()
      if (!bytes?.byteLength) return null
      const probe = new this.SQL.Database(new Uint8Array(bytes))
      try { probe.exec('PRAGMA schema_version') } finally { probe.close() }
      return bytes
    } catch (e) {
      console.warn('[SQLite] Base de départ illisible, création d’une base vide :', e.message)
      return null
    }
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
      const hasPasswordHash = columns.some(([, name]) => name === 'password_hash')
      if (!hasPasswordHash) this.db.run('ALTER TABLE profiles ADD COLUMN password_hash TEXT')
      const productColumns = this.db.exec('PRAGMA table_info(products)')[0]?.values || []
      if (!productColumns.some(([, name]) => name === 'low_stock_threshold')) {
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
      if (!clientColumns.some(([, name]) => name === 'discount_percent')) {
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
      if (!invoiceColumns.some(([, name]) => name === 'client_id')) {
        this.db.run('ALTER TABLE invoices ADD COLUMN client_id TEXT REFERENCES clients(id) ON DELETE SET NULL')
      }
      if (!invoiceColumns.some(([, name]) => name === 'discount_amount')) {
        this.db.run('ALTER TABLE invoices ADD COLUMN discount_amount REAL NOT NULL DEFAULT 0')
      }
      if (!invoiceColumns.some(([, name]) => name === 'payment_method')) {
        this.db.run('ALTER TABLE invoices ADD COLUMN payment_method TEXT NOT NULL DEFAULT "cash"')
      }
      const invoiceItemColumns = this.db.exec('PRAGMA table_info(invoice_items)')[0]?.values || []
      if (!invoiceItemColumns.some(([, name]) => name === 'returned_quantity')) {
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

  /**
   * Tables PharmaOpt (journal des ventes, imports, audit). Idempotent.
   * Les erreurs ne sont pas masquées : sans ces tables, le journal ne doit pas démarrer.
   * Les règles métier critiques sont aussi garanties par des contraintes et triggers.
   */
  _ensurePharmaOptSchema() {
    // Champs médicament du catalogue (mêmes noms que supabase/schema.sql). Facultatifs.
    const productColumns = new Set((this.db.exec('PRAGMA table_info(products)')[0]?.values || []).map(([, name]) => name))
    for (const [name, type] of PRODUCT_REFERENCE_COLUMNS) {
      if (!productColumns.has(name)) this.db.run(`ALTER TABLE products ADD COLUMN ${name} ${type}`)
    }
    this.db.run(`
      CREATE INDEX IF NOT EXISTS idx_products_dci ON products(dci);

      CREATE TABLE IF NOT EXISTS app_meta (
        key TEXT PRIMARY KEY,
        value TEXT,
        updated_at TEXT DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS import_batches (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL DEFAULT 'sales_entries',
        file_name TEXT NOT NULL,
        file_hash TEXT,
        row_count INTEGER NOT NULL DEFAULT 0,
        rejected_count INTEGER NOT NULL DEFAULT 0,
        imported_by TEXT,
        created_at TEXT DEFAULT (datetime('now')),
        updated_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_import_batches_hash ON import_batches(file_hash);

      CREATE TABLE IF NOT EXISTS sales_entries (
        id TEXT PRIMARY KEY,
        sale_date TEXT CHECK (sale_date IS NULL OR sale_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
        sale_date_precision TEXT NOT NULL CHECK (sale_date_precision IN ('jour','approximative','inconnue')),
        entered_at TEXT NOT NULL,
        entered_by TEXT NOT NULL,
        label TEXT NOT NULL CHECK (length(trim(label)) > 0),
        product_id TEXT REFERENCES products(id) ON DELETE SET NULL,
        price_cents INTEGER NOT NULL CHECK (typeof(price_cents) = 'integer' AND price_cents > 0),
        quantity INTEGER CHECK (quantity IS NULL OR (typeof(quantity) = 'integer' AND quantity > 0)),
        comment TEXT,
        source_ref TEXT,
        import_batch_id TEXT REFERENCES import_batches(id),
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','annulee')),
        created_at TEXT DEFAULT (datetime('now')),
        updated_at TEXT,
        CHECK ((sale_date IS NULL) = (sale_date_precision = 'inconnue'))
      );
      CREATE INDEX IF NOT EXISTS idx_sales_entries_sale_date ON sales_entries(sale_date);
      CREATE INDEX IF NOT EXISTS idx_sales_entries_entered_at ON sales_entries(entered_at);
      CREATE INDEX IF NOT EXISTS idx_sales_entries_product ON sales_entries(product_id);
      CREATE INDEX IF NOT EXISTS idx_sales_entries_source_ref ON sales_entries(source_ref);

      CREATE TRIGGER IF NOT EXISTS trg_sales_entries_no_delete
      BEFORE DELETE ON sales_entries
      BEGIN SELECT RAISE(ABORT, 'Suppression interdite : annuler l''entrée'); END;

      CREATE TRIGGER IF NOT EXISTS trg_sales_entries_immutable
      BEFORE UPDATE ON sales_entries
      WHEN NEW.entered_at IS NOT OLD.entered_at
        OR NEW.entered_by IS NOT OLD.entered_by
        OR NEW.import_batch_id IS NOT OLD.import_batch_id
        OR (OLD.status = 'annulee' AND NEW.status IS NOT 'annulee')
      BEGIN SELECT RAISE(ABORT, 'Champ non modifiable ou entrée annulée'); END;

      CREATE TABLE IF NOT EXISTS audit_log (
        id TEXT PRIMARY KEY,
        entity TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        action TEXT NOT NULL,
        old_values TEXT,
        new_values TEXT,
        reason TEXT,
        performed_by TEXT,
        performed_at TEXT NOT NULL,
        created_at TEXT DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_audit_log_entity ON audit_log(entity, entity_id);

      CREATE TRIGGER IF NOT EXISTS trg_audit_log_no_update
      BEFORE UPDATE ON audit_log
      BEGIN SELECT RAISE(ABORT, 'Journal d''audit en ajout seul'); END;

      CREATE TRIGGER IF NOT EXISTS trg_audit_log_no_delete
      BEFORE DELETE ON audit_log
      BEGIN SELECT RAISE(ABORT, 'Journal d''audit en ajout seul'); END;
    `)
    this._ensurePosSchema()
  }

  /** Caisse (POS) : mêmes champs que supabase/migrations/20261206030000_pos.sql. */
  _ensurePosSchema() {
    const addColumns = (table, columns) => {
      const existing = new Set((this.db.exec(`PRAGMA table_info(${table})`)[0]?.values || []).map(([, name]) => name))
      for (const [name, type] of columns) {
        if (!existing.has(name)) this.db.run(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`)
      }
    }
    addColumns('clients', [['ice', 'TEXT'], ['updated_at', 'TEXT']])
    addColumns('payments', [['updated_at', 'TEXT']])
    // updated_at : l'adaptateur le met à jour à chaque modification (absent du schéma hérité).
    addColumns('invoices', [['subtotal_amount', 'REAL'], ['cancel_reason', 'TEXT'], ['cancelled_at', 'TEXT'], ['cancelled_by', 'TEXT'], ['updated_at', 'TEXT']])
    // 1 = la vente a décrémenté un stock connu ; 0 = stock inconnu, rien à remettre en cas d'annulation.
    // created_at / updated_at : renseignés par l'adaptateur (absents du schéma hérité).
    addColumns('invoice_items', [['stock_tracked', 'INTEGER NOT NULL DEFAULT 0'], ['created_at', 'TEXT'], ['updated_at', 'TEXT']])
    // Une seule ligne (id 'local') : rôles en texte JSON.
    this.db.run(`CREATE TABLE IF NOT EXISTS pos_settings (
      id TEXT PRIMARY KEY,
      sell_roles TEXT NOT NULL,
      discount_roles TEXT NOT NULL,
      cancel_roles TEXT NOT NULL,
      max_discount_percent INTEGER NOT NULL DEFAULT 10 CHECK (max_discount_percent BETWEEN 0 AND 100),
      receipt_header TEXT,
      receipt_footer TEXT,
      updated_by TEXT,
      updated_at TEXT DEFAULT (datetime('now')),
      created_at TEXT DEFAULT (datetime('now'))
    )`)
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
    return uuid()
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

  _insertSync(resource, data) {
    const id = data.id || this._uid()
    const record = { ...data, id, created_at: new Date().toISOString() }
    const fields = Object.keys(record)
    const placeholders = fields.map(() => '?').join(',')
    const values = fields.map(f => record[f] === undefined ? null : record[f])
    try {
      this.db.run(
        `INSERT INTO ${resource} (${fields.join(',')}) VALUES (${placeholders})`,
        values
      )
      return record
    } catch (e) {
      if (String(e.message).includes('UNIQUE')) {
        throw new Error(`Violation de contrainte d'unicité sur ${resource}`)
      }
      throw e
    }
  }

  _updateSync(resource, id, data) {
    const fields = Object.keys(data)
    if (fields.length) {
      const setClause = fields.map(f => `${f} = ?`).join(', ')
      const values = fields.map(f => data[f] === undefined ? null : data[f])
      this.db.run(
        `UPDATE ${resource} SET ${setClause}, updated_at = datetime('now') WHERE id = ?`,
        [...values, id]
      )
    }
    const stmt = this.db.prepare(`SELECT * FROM ${resource} WHERE id = ?`)
    stmt.bind([id])
    const row = stmt.step() ? stmt.getAsObject() : null
    stmt.free()
    return row
  }

  async create(resource, data) {
    await this.ready
    const record = this._insertSync(resource, data)
    await this._saveToFile()
    return record
  }

  async update(resource, id, data) {
    await this.ready
    if (Object.keys(data).length === 0) return await this.findById(resource, id)
    const row = this._updateSync(resource, id, data)
    await this._saveToFile()
    return row
  }

  /**
   * Écritures atomiques : tout ou rien (BEGIN/COMMIT, ROLLBACK en cas d'erreur),
   * puis une seule persistance du fichier.
   */
  async transaction(operations) {
    await this.ready
    const results = []
    this.db.run('BEGIN')
    try {
      for (const op of operations) {
        if (op.type === 'create') results.push(this._insertSync(op.resource, op.data))
        else if (op.type === 'update') {
          const row = this._updateSync(op.resource, op.id, op.data)
          if (!row) throw new Error(`${op.resource} ${op.id} introuvable`)
          results.push(row)
        } else throw new Error(`Opération de transaction inconnue : ${op.type}`)
      }
      this.db.run('COMMIT')
    } catch (e) {
      this.db.run('ROLLBACK')
      throw e
    }
    await this._saveToFile()
    return results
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

  // ============== Sauvegarde / restauration ==============
  get backupFormat() {
    return { format: 'sqlite', extension: '.sqlite', mime: 'application/vnd.sqlite3' }
  }

  /** Copie binaire complète de la base (fichier .sqlite ouvrable par tout outil SQLite). */
  async exportBackup() {
    await this.ready
    return this.db.export()
  }

  /**
   * Vérifie qu'un fichier est une base PharmaOpt/School Store intègre, sans rien modifier.
   * @returns {Promise<{ ok: boolean, error?: string, counts?: object }>}
   */
  async validateBackup(bytes) {
    await this.ready
    let candidate = null
    try {
      candidate = new this.SQL.Database(new Uint8Array(bytes))
      const integrity = candidate.exec('PRAGMA integrity_check')[0]?.values?.[0]?.[0]
      if (integrity !== 'ok') return { ok: false, error: 'integrity' }
      const tables = new Set((candidate.exec("SELECT name FROM sqlite_master WHERE type = 'table'")[0]?.values || []).map(([name]) => name))
      const missing = ['profiles', 'products', 'categories'].filter(name => !tables.has(name))
      if (missing.length) return { ok: false, error: 'missing_tables', missing }
      const count = name => tables.has(name) ? candidate.exec(`SELECT COUNT(*) FROM ${name}`)[0].values[0][0] : 0
      return {
        ok: true,
        counts: {
          sales_entries: count('sales_entries'),
          products: count('products'),
          categories: count('categories'),
          profiles: count('profiles'),
          audit_log: count('audit_log')
        }
      }
    } catch {
      return { ok: false, error: 'not_sqlite' }
    } finally {
      candidate?.close()
    }
  }

  /**
   * Remplace la base par une sauvegarde validée. La base actuelle est d'abord copiée
   * en instantané « avant-restauration » (retour arrière possible).
   */
  async restoreBackup(bytes) {
    await this.ready
    const check = await this.validateBackup(bytes)
    if (!check.ok) throw new Error(`Sauvegarde invalide (${check.error})`)
    const safetyCopy = await this._writeSnapshot('avant-restauration')
    const previous = this.db
    try {
      this.db = new this.SQL.Database(new Uint8Array(bytes))
      this._ensureSchema()
      this._ensurePharmaOptSchema()
      await this._saveToFile()
      previous.close()
    } catch (e) {
      this.db.close()
      this.db = previous
      throw e
    }
    return { ...check, safetyCopy }
  }

  _snapshotPrefix() { return `${this.dbName}.` }

  async _writeSnapshot(kind, stamp = new Date().toISOString().replace(/[:.]/g, '-')) {
    const name = `${this._snapshotPrefix()}${kind}-${stamp}.bak`
    await this.storage.write(name, this.db.export())
    return name
  }

  /** Instantanés conservés sur ce poste (même stockage que la base). */
  async listSnapshots() {
    const names = await this.storage.list()
    return names
      .filter(name => name.startsWith(this._snapshotPrefix()) && name.endsWith('.bak'))
      .sort()
      .reverse()
  }

  async readSnapshot(name) {
    if (!name.startsWith(this._snapshotPrefix())) throw new Error('Instantané inconnu')
    const bytes = await this.storage.read(name)
    if (!bytes) throw new Error('Instantané introuvable')
    return new Uint8Array(bytes)
  }

  /** Un instantané automatique par jour au démarrage ; les 7 derniers sont conservés. */
  async _autoSnapshot(keep = 7) {
    try {
      const day = new Date().toISOString().slice(0, 10)
      const autos = (await this.listSnapshots()).filter(name => name.includes('.auto-'))
      if (!autos.some(name => name.includes(`.auto-${day}`))) {
        await this._writeSnapshot('auto', day)
        autos.unshift(`${this._snapshotPrefix()}auto-${day}.bak`)
      }
      for (const name of autos.sort().reverse().slice(keep)) await this.storage.remove(name)
    } catch (e) {
      console.warn('[SQLite] Instantané automatique impossible :', e.message)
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
