import { SQLiteAdapter } from './SQLiteAdapter.js'
import { STORAGE_KEYS } from '../../config/index.js'
import { uuid } from '../../utils/uuid.js'
import { canHashPasswords, hashPassword, verifyPassword } from '../auth/passwordHash.js'
import {
  NATURAL_KEYS, REFERENCES, SYNC_TABLES, SYNCED_LOCAL_TABLES,
  fromRemoteRow, isCounter, isNetworkError, sameValue, tableByRemote
} from '../sync/syncMapping.js'

/** Champs jamais réécrits par une ligne reçue (traçabilité ; triggers du journal). */
const KEEP_ON_UPDATE = {
  sales_entries: ['entered_at', 'entered_by', 'import_batch_id']
}

/** Première connexion sur ce poste sans Internet : impossible (rien n'est mémorisé). */
export class OfflineLoginError extends Error {
  constructor(message) {
    super(message)
    this.code = 'offline_first_login'
  }
}

/**
 * Base locale SQLite + file d'attente de synchronisation avec Supabase.
 *
 * L'application lit et écrit toujours la base locale : elle fonctionne sans Internet.
 * Chaque écriture d'une table synchronisée est ajoutée, dans la même transaction, à
 * sync_outbox ; le moteur (services/sync/SyncEngine.js) l'envoie au retour de la
 * connexion puis applique ici les changements reçus (applyRemote).
 *
 * Connexion : en ligne via Supabase ; le compte est alors mémorisé sur le poste
 * (empreinte PBKDF2) pour pouvoir se reconnecter hors ligne.
 */
export class SyncedAdapter extends SQLiteAdapter {
  constructor(config = {}) {
    super({ ...config, sessionStorage: config.sessionStorage || globalThis.localStorage })
    this.remote = config.remote || null
    this.deviceId = config.deviceId || 'poste'
    this._applyingRemote = false
    this._outboxDirty = false
    this._changeListeners = new Set()
  }

  get isSynced() { return true }

  // ============== Schéma ==============
  _ensurePharmaOptSchema() {
    super._ensurePharmaOptSchema()
    this.db.run(`
      CREATE TABLE IF NOT EXISTS sync_outbox (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        op_id TEXT NOT NULL UNIQUE,
        table_name TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('insert','update','delete')),
        row_id TEXT NOT NULL,
        data TEXT,
        base TEXT,
        deltas TEXT,
        at TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','blocked')),
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_sync_outbox_row ON sync_outbox(table_name, row_id);
      CREATE INDEX IF NOT EXISTS idx_sync_outbox_status ON sync_outbox(status, seq);
      CREATE TABLE IF NOT EXISTS sync_meta (key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE IF NOT EXISTS organizations (
        id TEXT PRIMARY KEY, name TEXT, slug TEXT, status TEXT, created_at TEXT, updated_at TEXT
      );
      CREATE TABLE IF NOT EXISTS organization_members (
        id TEXT PRIMARY KEY, organization_id TEXT, user_id TEXT, role TEXT, status TEXT,
        created_at TEXT, updated_at TEXT
      );
      CREATE TABLE IF NOT EXISTS sync_conflicts (
        id TEXT PRIMARY KEY, table_name TEXT, row_id TEXT, field TEXT, device_value TEXT,
        server_value TEXT, resolution TEXT, device_id TEXT, device_at TEXT, server_at TEXT,
        created_by TEXT, created_at TEXT, reviewed_at TEXT
      );
    `)
  }

  // ============== Outils ==============
  _row(table, id) {
    const stmt = this.db.prepare(`SELECT * FROM ${table} WHERE id = ?`)
    stmt.bind([id])
    const row = stmt.step() ? stmt.getAsObject() : null
    stmt.free()
    return row
  }

  _all(sql, params = []) {
    const stmt = this.db.prepare(sql)
    stmt.bind(params)
    return this._rowsFromStmt(stmt)
  }

  _columns(table) {
    return new Set((this.db.exec(`PRAGMA table_info(${table})`)[0]?.values || []).map(([, name]) => name))
  }

  _tracks(table) {
    return !this._applyingRemote && SYNCED_LOCAL_TABLES.has(table)
  }

  _enqueue(table, kind, rowId, { data = null, base = null, deltas = null } = {}) {
    const json = value => (value && Object.keys(value).length ? JSON.stringify(value) : null)
    this.db.run(
      'INSERT INTO sync_outbox (op_id, table_name, kind, row_id, data, base, deltas, at) VALUES (?,?,?,?,?,?,?,?)',
      [uuid(), table, kind, String(rowId), json(data), json(base), json(deltas), new Date().toISOString()]
    )
    this._outboxDirty = true
  }

  /** Appelé après chaque écriture locale qui doit partir au serveur. */
  onLocalChange(callback) {
    this._changeListeners.add(callback)
    return () => this._changeListeners.delete(callback)
  }

  async _saveToFile() {
    await super._saveToFile()
    if (this._outboxDirty) {
      this._outboxDirty = false
      for (const callback of this._changeListeners) {
        try { callback() } catch (e) { console.warn('[sync]', e) }
      }
    }
  }

  // ============== Écritures locales → file d'attente ==============
  _insertSync(resource, data) {
    const record = super._insertSync(resource, data)
    if (this._tracks(resource)) this._enqueue(resource, 'insert', record.id, { data: record })
    return record
  }

  _updateSync(resource, id, data) {
    const tracked = this._tracks(resource)
    const before = tracked ? this._row(resource, id) : null
    const row = super._updateSync(resource, id, data)
    if (tracked && before && row) {
      const changed = {}
      const base = {}
      const deltas = {}
      for (const field of Object.keys(data)) {
        if (field === 'id' || field === 'updated_at' || sameValue(before[field], row[field])) continue
        changed[field] = row[field]
        base[field] = before[field] ?? null
        if (isCounter(resource, field) && before[field] != null && row[field] != null) {
          deltas[field] = Number(row[field]) - Number(before[field])
        }
      }
      if (Object.keys(changed).length) this._enqueue(resource, 'update', id, { data: changed, base, deltas })
    }
    return row
  }

  async delete(resource, id) {
    await this.ready
    if (!this._tracks(resource)) return super.delete(resource, id)
    this.db.run('BEGIN')
    try {
      this.db.run(`DELETE FROM ${resource} WHERE id = ?`, [id])
      this._enqueue(resource, 'delete', id)
      this.db.run('COMMIT')
    } catch (e) {
      this.db.run('ROLLBACK')
      throw e
    }
    await this._saveToFile()
    return true
  }

  // ============== File d'attente (moteur de synchronisation) ==============
  async pendingOps(limit = 200) {
    await this.ready
    return this._all("SELECT * FROM sync_outbox WHERE status = 'pending' ORDER BY seq LIMIT ?", [limit])
  }

  async outboxStats() {
    await this.ready
    const stats = { pending: 0, blocked: 0 }
    for (const row of this._all('SELECT status, COUNT(*) AS n FROM sync_outbox GROUP BY status')) stats[row.status] = row.n
    stats.conflicts = this._all('SELECT COUNT(*) AS n FROM sync_conflicts WHERE reviewed_at IS NULL')[0]?.n || 0
    return stats
  }

  async blockedOps() {
    await this.ready
    return this._all("SELECT seq, op_id, table_name, kind, row_id, at, attempts, last_error FROM sync_outbox WHERE status = 'blocked' ORDER BY seq")
  }

  /** Résultats de sync_push : retire de la file ce qui est fait, bloque ce qui est refusé. */
  async completeOps(results) {
    await this.ready
    this._applyingRemote = true
    this.db.run('BEGIN')
    try {
      for (const result of results || []) {
        const entry = this._all('SELECT * FROM sync_outbox WHERE op_id = ?', [result.op_id])[0]
        if (!entry) continue
        if (result.status === 'rejected') {
          this.db.run(
            "UPDATE sync_outbox SET status = 'blocked', attempts = attempts + 1, last_error = ? WHERE op_id = ?",
            [String(result.error || 'refusé').slice(0, 500), result.op_id]
          )
          continue
        }
        this.db.run('DELETE FROM sync_outbox WHERE op_id = ?', [result.op_id])
        // Même fiche déjà créée ailleurs : le poste reprend l'identifiant du serveur.
        if (result.status === 'remapped' && result.server_id) {
          this._remapLocal(entry.table_name, entry.row_id, result.server_id)
        }
      }
      this.db.run('COMMIT')
    } catch (e) {
      this.db.run('ROLLBACK')
      throw e
    } finally {
      this._applyingRemote = false
    }
    await this._saveToFile()
  }

  /** Remet en file les opérations refusées (après correction des droits, par exemple). */
  async retryBlocked() {
    await this.ready
    this.db.run("UPDATE sync_outbox SET status = 'pending' WHERE status = 'blocked'")
    this._outboxDirty = true
    await this._saveToFile()
  }

  async getMeta(key) {
    await this.ready
    return this._all('SELECT value FROM sync_meta WHERE key = ?', [key])[0]?.value ?? null
  }

  async setMeta(key, value) {
    await this.ready
    this.db.run('INSERT INTO sync_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [key, value == null ? null : String(value)])
    await super._saveToFile()
  }

  // ============== Changements reçus du serveur ==============
  /** Champs en attente d'envoi par ligne : ils ne sont pas écrasés par le serveur. */
  _pendingChanges(table) {
    const pending = new Map()
    for (const entry of this._all('SELECT kind, row_id, data, deltas FROM sync_outbox WHERE table_name = ?', [table])) {
      const item = pending.get(entry.row_id) || { fields: new Set(), deltas: {} }
      for (const field of Object.keys(entry.data ? JSON.parse(entry.data) : {})) item.fields.add(field)
      for (const [field, delta] of Object.entries(entry.deltas ? JSON.parse(entry.deltas) : {})) {
        item.deltas[field] = (item.deltas[field] || 0) + Number(delta)
      }
      pending.set(entry.row_id, item)
    }
    return pending
  }

  _upsert(table, row, { appendOnly = false } = {}) {
    const fields = Object.keys(row)
    const placeholders = fields.map(() => '?').join(',')
    const values = fields.map(field => row[field] === undefined ? null : row[field])
    if (appendOnly) {
      this.db.run(`INSERT OR IGNORE INTO ${table} (${fields.join(',')}) VALUES (${placeholders})`, values)
      return
    }
    const keep = new Set(['id', 'created_at', ...(KEEP_ON_UPDATE[table] || [])])
    const updates = fields.filter(field => !keep.has(field)).map(field => `${field} = excluded.${field}`)
    this.db.run(
      `INSERT INTO ${table} (${fields.join(',')}) VALUES (${placeholders})
       ON CONFLICT(id) DO ${updates.length ? `UPDATE SET ${updates.join(', ')}` : 'NOTHING'}`,
      values
    )
  }

  /** Une fiche locale et une fiche du serveur sont la même (même code-barres, même nom…). */
  _adoptNaturalKey(table, row) {
    const natural = NATURAL_KEYS[table]
    const value = natural?.value(row)
    if (value == null) return
    for (const { id } of this._all(`SELECT id FROM ${table} WHERE ${natural.where} AND id <> ?`, [value, row.id])) {
      this._remapLocal(table, id, row.id)
    }
  }

  /** Remplace un identifiant local par celui du serveur, références et file d'attente comprises. */
  _remapLocal(table, fromId, toId) {
    if (!fromId || !toId || fromId === toId) return
    for (const [refTable, column] of REFERENCES[table] || []) {
      if (this._columns(refTable).has(column)) this.db.run(`UPDATE ${refTable} SET ${column} = ? WHERE ${column} = ?`, [toId, fromId])
    }
    if (this._row(table, toId)) this.db.run(`DELETE FROM ${table} WHERE id = ?`, [fromId])
    else this.db.run(`UPDATE ${table} SET id = ? WHERE id = ?`, [toId, fromId])
    // La fiche existe déjà sur le serveur : son envoi en création n'a plus lieu d'être.
    this.db.run("DELETE FROM sync_outbox WHERE table_name = ? AND row_id = ? AND kind = 'insert'", [table, fromId])
    this.db.run('UPDATE sync_outbox SET row_id = ? WHERE row_id = ?', [toId, fromId])
    this.db.run(
      `UPDATE sync_outbox SET data = REPLACE(data, ?, ?), base = REPLACE(base, ?, ?)
       WHERE data LIKE ? OR base LIKE ?`,
      [fromId, toId, fromId, toId, `%${fromId}%`, `%${fromId}%`]
    )
  }

  /**
   * Applique des lignes reçues du serveur (sans les remettre en file).
   * @returns {Promise<string[]>} identifiants appliqués
   */
  async applyRemote(remoteTable, rows) {
    await this.ready
    const spec = tableByRemote(remoteTable)
    if (!spec || !rows?.length) return []
    const table = spec.local
    const columns = this._columns(table)
    const pending = this._pendingChanges(table)
    const ids = []
    this._applyingRemote = true
    this.db.run('BEGIN')
    try {
      for (const remoteRow of rows) {
        const mapped = fromRemoteRow(remoteTable, remoteRow)
        const row = {}
        for (const [field, value] of Object.entries(mapped)) if (columns.has(field)) row[field] = value
        if (!row.id) continue
        // Modifications locales pas encore envoyées : elles restent ; les variations de
        // stock en attente s'ajoutent à la valeur du serveur.
        const waiting = pending.get(String(row.id))
        if (waiting) {
          const local = this._row(table, row.id)
          for (const field of waiting.fields) {
            if (!(field in row)) continue
            if (waiting.deltas[field] != null && row[field] != null) row[field] = Number(row[field]) + waiting.deltas[field]
            else if (local) row[field] = local[field]
          }
        }
        // Stock négatif sur le serveur (ventes hors ligne au-delà du stock) : anomalie signalée
        // côté serveur ; la base locale n'accepte pas de stock négatif.
        if (table === 'products' && row.stock != null && Number(row.stock) < 0) {
          console.warn(`[sync] stock négatif sur le serveur pour ${row.id} (${row.stock}) : affiché à 0`)
          row.stock = 0
        }
        this._adoptNaturalKey(table, row)
        this._upsert(table, row, { appendOnly: spec.appendOnly })
        ids.push(String(row.id))
      }
      this.db.run('COMMIT')
    } catch (e) {
      this.db.run('ROLLBACK')
      throw e
    } finally {
      this._applyingRemote = false
    }
    await super._saveToFile()
    return ids
  }

  /** Suppressions faites sur d'autres postes. */
  async applyTombstones(rows) {
    await this.ready
    if (!rows?.length) return
    this._applyingRemote = true
    try {
      for (const { table_name: remoteTable, row_id: rowId } of rows) {
        const spec = tableByRemote(remoteTable)
        if (!spec?.deletable) continue
        this.db.run(`DELETE FROM ${spec.local} WHERE id = ?`, [rowId])
        this.db.run('DELETE FROM sync_outbox WHERE table_name = ? AND row_id = ?', [spec.local, rowId])
      }
    } finally {
      this._applyingRemote = false
    }
    await super._saveToFile()
  }

  /** Conflits résolus par le serveur, gardés pour consultation. */
  async storeConflicts(rows) {
    await this.ready
    for (const row of rows || []) {
      this.db.run(
        `INSERT OR IGNORE INTO sync_conflicts (id, table_name, row_id, field, device_value, server_value,
           resolution, device_id, device_at, server_at, created_by, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
        [row.id, row.table_name, row.row_id, row.field, JSON.stringify(row.device_value ?? null),
          JSON.stringify(row.server_value ?? null), row.resolution, row.device_id, row.device_at,
          row.server_at, row.created_by, row.created_at]
      )
    }
    await super._saveToFile()
  }

  async listConflicts({ includeReviewed = false } = {}) {
    await this.ready
    return this._all(`SELECT * FROM sync_conflicts ${includeReviewed ? '' : 'WHERE reviewed_at IS NULL'} ORDER BY created_at DESC`)
  }

  async markConflictsReviewed() {
    await this.ready
    this.db.run("UPDATE sync_conflicts SET reviewed_at = datetime('now') WHERE reviewed_at IS NULL")
    await super._saveToFile()
  }

  /** Pharmacie, membres et profils (lecture seule sur le poste). */
  async applyDirectory({ organizations = [], members = [], profiles = [] }) {
    await this.ready
    this._applyingRemote = true
    try {
      for (const org of organizations) {
        this._upsert('organizations', pick(org, this._columns('organizations')))
      }
      for (const member of members) {
        this._upsert('organization_members', pick(member, this._columns('organization_members')))
      }
      for (const profile of profiles) {
        if (!profile.email) continue
        this.db.run('DELETE FROM profiles WHERE email = ? AND id <> ?', [profile.email, profile.id])
        this.db.run(
          `INSERT INTO profiles (id, email, full_name, role, active) VALUES (?,?,?,?,?)
           ON CONFLICT(id) DO UPDATE SET email = excluded.email, full_name = excluded.full_name,
             role = excluded.role, active = excluded.active`,
          [profile.id, profile.email, profile.full_name || null, profile.role === 'manager' ? 'manager' : 'agent', profile.active === false ? 0 : 1]
        )
      }
    } finally {
      this._applyingRemote = false
    }
    await super._saveToFile()
  }

  /**
   * Première synchronisation : les fiches du poste absentes du serveur (catalogue de
   * référence, données saisies avant la synchronisation) sont mises en file d'envoi.
   * @param {Map<string, Set<string>>} seen  identifiants reçus du serveur, par table locale
   * @param {(table: string) => boolean} canPush
   */
  async enqueueLocalOnly(seen, canPush = () => true) {
    await this.ready
    let count = 0
    const queued = new Set(this._all("SELECT table_name || ':' || row_id AS k FROM sync_outbox").map(r => r.k))
    for (const { local } of SYNC_TABLES) {
      if (!canPush(local)) continue
      const known = seen.get(local) || new Set()
      for (const row of this._all(`SELECT * FROM ${local}`)) {
        const id = String(row.id)
        if (known.has(id) || queued.has(`${local}:${id}`)) continue
        this._enqueue(local, 'insert', id, { data: row })
        count++
      }
    }
    await this._saveToFile()
    return count
  }

  // ============== Authentification ==============
  async signIn({ email, password }) {
    await this.ready
    let user
    try {
      if (!this.remote) throw Object.assign(new Error('Failed to fetch'), { name: 'NoRemote' })
      user = await this.remote.signIn({ email, password })
    } catch (e) {
      if (!isNetworkError(e) && e.name !== 'NoRemote') throw e
      return this._offlineSignIn(email, password)
    }
    await this._rememberAccount(user, password)
    return this._startSession(user)
  }

  async _offlineSignIn(email, password) {
    const profile = this._all('SELECT * FROM profiles WHERE LOWER(email) = LOWER(?) AND active = 1', [email])[0]
    if (!profile?.password_hash?.startsWith('pbkdf2$')) {
      throw new OfflineLoginError('Pas de connexion Internet. La première connexion sur ce poste doit se faire en ligne.')
    }
    if (!(await verifyPassword(password, profile.password_hash))) throw new Error('Identifiants invalides')
    const session = this._sessionFromStorage()
    return this._startSession({
      id: profile.id,
      email: profile.email,
      fullName: profile.full_name || profile.email,
      role: profile.role,
      isSuperAdmin: session?.id === profile.id ? !!session.isSuperAdmin : false,
      offline: true
    })
  }

  /** Mémorise le compte, sa pharmacie et son rôle pour travailler hors ligne. */
  async _rememberAccount(user, password) {
    const hash = canHashPasswords() ? await hashPassword(password) : null
    this.db.run('DELETE FROM profiles WHERE LOWER(email) = LOWER(?) AND id <> ?', [user.email, user.id])
    this.db.run(
      `INSERT INTO profiles (id, email, full_name, role, password_hash, active) VALUES (?,?,?,?,?,1)
       ON CONFLICT(id) DO UPDATE SET email = excluded.email, full_name = excluded.full_name,
         role = excluded.role, password_hash = COALESCE(excluded.password_hash, profiles.password_hash), active = 1`,
      [user.id, user.email, user.fullName || user.email, user.role === 'manager' ? 'manager' : 'agent', hash]
    )
    await super._saveToFile()
    try {
      const members = await this.remote.find('organization_members', { where: { user_id: user.id } })
      const orgIds = [...new Set(members.map(m => m.organization_id))]
      const organizations = orgIds.length ? await this.remote.find('organizations', { where: { id: ['in', orgIds] } }) : []
      await this.applyDirectory({ organizations, members })
    } catch (e) {
      console.warn('[sync] pharmacie non mémorisée :', e.message)
    }
  }

  _sessionFromStorage() {
    try { return JSON.parse(this.sessionStorage?.getItem(STORAGE_KEYS.session) || 'null') } catch { return null }
  }

  _startSession(user) {
    const session = {
      id: user.id, email: user.email, fullName: user.fullName, role: user.role,
      isSuperAdmin: !!user.isSuperAdmin, offline: !!user.offline
    }
    this.sessionStorage?.setItem(STORAGE_KEYS.session, JSON.stringify(session))
    return session
  }

  async signUp(credentials) {
    if (!this.remote) throw new Error('Inscription impossible sans serveur')
    return this.remote.signUp(credentials)
  }

  async signOut() {
    try { await this.remote?.signOut() } catch (e) { console.warn('[sync] déconnexion du serveur différée :', e.message) }
    return super.signOut()
  }

  /** Session Supabase utilisable pour synchroniser (null : reconnexion en ligne nécessaire). */
  async remoteSession() {
    if (!this.remote) return null
    const { data } = await this.remote.client.auth.getSession()
    return data?.session || null
  }

  // ============== Fonctions serveur (en ligne seulement) ==============
  async rpc(fnName, params = {}) {
    if (!this.remote) return super.rpc(fnName, params)
    return this.remote.rpc(fnName, params)
  }

  async invoke(functionName, body = {}) {
    if (!this.remote) throw new Error('Fonction serveur indisponible')
    return this.remote.invoke(functionName, body)
  }
}

function pick(row, columns) {
  const out = {}
  for (const [field, value] of Object.entries(row || {})) {
    if (!columns.has(field)) continue
    out[field] = typeof value === 'boolean' ? (value ? 1 : 0) : value instanceof Date ? value.toISOString() : value
  }
  return out
}
