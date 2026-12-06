import { DatabaseAdapter } from './DatabaseAdapter.js'
import { STORAGE_KEYS, LEGACY_STORAGE_KEYS, readWithLegacy } from '../../config/index.js'

/**
 * Adapter LocalStorage pour développement et démos sans backend.
 * Utilise la même interface unifiée que SupabaseAdapter.
 * Permet de tester toute l'app sans aucune configuration.
 */
export class LocalAdapter extends DatabaseAdapter {
  constructor() {
    super()
    this.STORAGE_KEY = STORAGE_KEYS.localDb
    this.AUTH_KEY = STORAGE_KEYS.localAuth
    // Reprise des données School Store (copie ; les anciennes clés sont conservées)
    readWithLegacy(localStorage, this.STORAGE_KEY, LEGACY_STORAGE_KEYS.localDb)
    readWithLegacy(localStorage, this.AUTH_KEY, LEGACY_STORAGE_KEYS.localAuth)
    this._init()
    this._authCallbacks = new Set()
  }

  _init() {
    if (!localStorage.getItem(this.STORAGE_KEY)) {
      const seed = {
        profiles: [],
        categories: [
          { id: this._uid(), name: 'Médicaments', description: 'Spécialités pharmaceutiques', created_at: new Date().toISOString() },
          { id: this._uid(), name: 'Parapharmacie', description: 'Hygiène, soins, cosmétique', created_at: new Date().toISOString() },
          { id: this._uid(), name: 'Dispositifs médicaux', description: 'Matériel et accessoires', created_at: new Date().toISOString() }
        ],
        // Aucun produit fictif : le catalogue réel est importé ou saisi.
        products: [],
        invoices: [],
        invoice_items: []
      }
      localStorage.setItem(this.STORAGE_KEY, JSON.stringify(seed))

      // utilisateur de démo
      const demoUser = {
        id: this._uid(),
        email: 'manager@demo.com',
        password: 'demo1234',
        fullName: 'Pharmacien Démo',
        role: 'manager'
      }
      localStorage.setItem(this.AUTH_KEY, JSON.stringify(demoUser))
    }
  }

  _read() { return JSON.parse(localStorage.getItem(this.STORAGE_KEY)) }
  _write(db) { localStorage.setItem(this.STORAGE_KEY, JSON.stringify(db)) }
  _uid() { return crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now() }

  _match(value, raw) {
    if (!Array.isArray(raw)) return value === raw
    const [op, v] = raw
    switch (op) {
      case 'eq':  return value === v
      case 'neq': return value !== v
      case 'gt':  return value > v
      case 'gte': return value >= v
      case 'lt':  return value < v
      case 'lte': return value <= v
      case 'like':
      case 'ilike':
        const s = String(value || '').toLowerCase()
        const p = String(v || '').toLowerCase()
        return s.includes(p)
      case 'in':  return v.includes(value)
      default:    return value === v
    }
  }

  _filter(rows, where = {}) {
    return rows.filter(row => {
      for (const [field, raw] of Object.entries(where)) {
        if (!this._match(row[field], raw)) return false
      }
      return true
    })
  }

  // ============ Auth ============
  async signIn({ email, password }) {
    const user = JSON.parse(localStorage.getItem(this.AUTH_KEY))
    if (!user || user.email !== email || user.password !== password) {
      throw new Error('Identifiants invalides')
    }
    const { password: _, ...safe } = user
    this._notifyAuth(safe)
    return safe
  }

  async signUp({ email, password, fullName, role = 'agent' }) {
    if (localStorage.getItem(this.AUTH_KEY)) {
      throw new Error('Un utilisateur existe déjà en mode local')
    }
    const user = { id: this._uid(), email, password, fullName, role }
    localStorage.setItem(this.AUTH_KEY, JSON.stringify(user))
    const { password: _, ...safe } = user
    return safe
  }

  async signOut() {
    this._notifyAuth(null)
    return true
  }

  async getCurrentUser() {
    return JSON.parse(localStorage.getItem(STORAGE_KEYS.session) || 'null')
  }

  onAuthStateChange(callback) {
    this._authCallbacks.add(callback)
    this.getCurrentUser().then(u => callback(u))
    return () => this._authCallbacks.delete(callback)
  }

  _notifyAuth(user) {
    if (user) localStorage.setItem(STORAGE_KEYS.session, JSON.stringify(user))
    else localStorage.removeItem(STORAGE_KEYS.session)
    this._authCallbacks.forEach(cb => cb(user))
  }

  // ============ CRUD ============
  async find(resource, options = {}) {
    const db = this._read()
    let rows = this._filter(db[resource] || [], options.where)
    if (options.orderBy) {
      const { field, ascending = true } = options.orderBy
      rows = [...rows].sort((a, b) => {
        if (a[field] < b[field]) return ascending ? -1 : 1
        if (a[field] > b[field]) return ascending ? 1 : -1
        return 0
      })
    }
    if (options.offset) rows = rows.slice(options.offset)
    if (options.limit != null) rows = rows.slice(0, options.limit)
    return rows
  }

  async findById(resource, id) {
    const db = this._read()
    return (db[resource] || []).find(r => r.id === id) || null
  }

  async findOne(resource, filters = {}) {
    const rows = await this.find(resource, { where: filters, limit: 1 })
    return rows[0] || null
  }

  async create(resource, data) {
    const db = this._read()
    const record = { id: this._uid(), created_at: new Date().toISOString(), ...data }
    db[resource] = [...(db[resource] || []), record]
    this._write(db)
    return record
  }

  async update(resource, id, data) {
    const db = this._read()
    const idx = (db[resource] || []).findIndex(r => r.id === id)
    if (idx === -1) throw new Error(`${resource} ${id} introuvable`)
    db[resource][idx] = { ...db[resource][idx], ...data, updated_at: new Date().toISOString() }
    this._write(db)
    return db[resource][idx]
  }

  async delete(resource, id) {
    const db = this._read()
    db[resource] = (db[resource] || []).filter(r => r.id !== id)
    this._write(db)
    return true
  }

  async count(resource, filters = {}) {
    const db = this._read()
    return this._filter(db[resource] || [], filters).length
  }

  async rpc() { throw new Error('RPC non supporté en mode local') }

  /** Écritures tout-ou-rien : appliquées sur une copie, écrites en une seule fois. */
  async transaction(operations) {
    const db = this._read()
    const now = new Date().toISOString()
    const results = []
    for (const op of operations) {
      const rows = db[op.resource] || []
      if (op.type === 'create') {
        const record = { id: this._uid(), created_at: now, ...op.data }
        db[op.resource] = [...rows, record]
        results.push(record)
      } else if (op.type === 'update') {
        const idx = rows.findIndex(r => r.id === op.id)
        if (idx === -1) throw new Error(`${op.resource} ${op.id} introuvable`)
        rows[idx] = { ...rows[idx], ...op.data, updated_at: now }
        results.push(rows[idx])
      } else {
        throw new Error(`Opération de transaction inconnue : ${op.type}`)
      }
    }
    this._write(db)
    return results
  }

  // ============ Sauvegarde (JSON) ============
  get backupFormat() {
    return { format: 'json', extension: '.json', mime: 'application/json' }
  }

  /** Données métier uniquement : les identifiants locaux (mot de passe en clair) sont exclus. */
  async exportBackup() {
    const payload = { app: 'pharmaopt', format: 1, exported_at: new Date().toISOString(), data: this._read() }
    return new TextEncoder().encode(JSON.stringify(payload))
  }

  async validateBackup(bytes) {
    try {
      const payload = JSON.parse(new TextDecoder().decode(bytes))
      const data = payload?.data
      if (payload?.app !== 'pharmaopt' || !data || typeof data !== 'object') return { ok: false, error: 'format' }
      if (Object.values(data).some(rows => !Array.isArray(rows))) return { ok: false, error: 'format' }
      const count = name => data[name]?.length || 0
      return { ok: true, counts: { sales_entries: count('sales_entries'), products: count('products'), categories: count('categories'), profiles: count('profiles'), audit_log: count('audit_log') } }
    } catch {
      return { ok: false, error: 'not_json' }
    }
  }

  async restoreBackup(bytes) {
    const check = await this.validateBackup(bytes)
    if (!check.ok) throw new Error(`Sauvegarde invalide (${check.error})`)
    const safetyCopy = `${this.STORAGE_KEY}.avant-restauration`
    localStorage.setItem(safetyCopy, localStorage.getItem(this.STORAGE_KEY) || '{}')
    this._write(JSON.parse(new TextDecoder().decode(bytes)).data)
    return { ...check, safetyCopy }
  }

  // ============ Real-time (no-op en local) ============
  subscribe() { return null }
  unsubscribe() { return true }
}
