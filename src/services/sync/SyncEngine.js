import { SYNC_TABLES, isNetworkError, toRemoteOp } from './syncMapping.js'

const CATALOG_WRITERS = ['owner', 'manager', 'stock_manager']
const PULL_EXTRAS = ['sync_tombstones', 'sync_conflicts']

/**
 * Synchronise la base locale (SyncedAdapter) avec Supabase.
 *
 * Un passage : 1. envoi de la file d'attente (sync_push, par lots) ; 2. réception des
 * changements de chaque table depuis le dernier curseur (sync_pull, par pages) ;
 * 3. au tout premier passage, envoi des fiches du poste absentes du serveur.
 * Une coupure à n'importe quel moment est sans danger : chaque opération est
 * idempotente et le curseur n'avance qu'une fois une table entièrement reçue.
 *
 * Déclenchement : retour de la connexion, écriture locale (après un court délai),
 * retour sur l'onglet, et toutes les minutes ; après un échec, nouvel essai avec un
 * délai croissant (5 s → 5 min).
 */
export class SyncEngine {
  constructor({ local, remote, deviceId, batchSize = 200, pageSize = 500, intervalMs = 60000, now = () => new Date() }) {
    this.local = local
    this.remote = remote
    this.deviceId = deviceId
    this.batchSize = batchSize
    this.pageSize = pageSize
    this.intervalMs = intervalMs
    this.now = now
    this.state = {
      status: 'idle',          // idle | syncing | offline | signed_out | error
      online: typeof navigator === 'undefined' ? true : navigator.onLine !== false,
      pending: 0,
      blocked: 0,
      conflicts: 0,
      lastSyncAt: null,
      lastError: null,
      progress: null           // { phase: 'push'|'pull', table, count }
    }
    this._listeners = new Set()
    this._running = null
    this._timer = null
    this._failures = 0
    this._cleanup = []
  }

  // ---------- État observable ----------
  subscribe(listener) {
    this._listeners.add(listener)
    listener(this.state)
    return () => this._listeners.delete(listener)
  }

  _set(patch) {
    this.state = { ...this.state, ...patch }
    for (const listener of this._listeners) listener(this.state)
  }

  async refreshCounts() {
    const stats = await this.local.outboxStats()
    this._set({ pending: stats.pending || 0, blocked: stats.blocked || 0, conflicts: stats.conflicts || 0 })
  }

  // ---------- Planification ----------
  start(target = globalThis) {
    const on = (emitter, event, handler) => {
      emitter?.addEventListener?.(event, handler)
      this._cleanup.push(() => emitter?.removeEventListener?.(event, handler))
    }
    on(target, 'online', () => { this._set({ online: true }); this._failures = 0; this.schedule(500) })
    on(target, 'offline', () => this._set({ online: false, status: 'offline' }))
    on(target.document, 'visibilitychange', () => {
      if (target.document.visibilityState === 'visible') this.schedule(500)
    })
    const unsubscribe = this.local.onLocalChange?.(() => { this.refreshCounts(); this.schedule(1500) })
    if (unsubscribe) this._cleanup.push(unsubscribe)
    const interval = setInterval(() => this.schedule(0), this.intervalMs)
    this._cleanup.push(() => clearInterval(interval))
    this.refreshCounts().catch(() => {})
    this.schedule(0)
    return this
  }

  stop() {
    clearTimeout(this._timer)
    for (const fn of this._cleanup.splice(0)) fn()
  }

  schedule(delayMs = 0) {
    clearTimeout(this._timer)
    this._timer = setTimeout(() => { this.syncNow().catch(() => {}) }, delayMs)
  }

  _retryDelay() {
    const base = Math.min(5000 * 2 ** Math.max(0, this._failures - 1), 300000)
    return base + Math.floor(Math.random() * 1000)
  }

  // ---------- Un passage ----------
  /** Lance une synchronisation (une seule à la fois, y compris entre onglets). */
  syncNow() {
    if (!this._running) {
      this._running = this._withLock(() => this._run()).finally(() => { this._running = null })
    }
    return this._running
  }

  async _withLock(fn) {
    const locks = typeof navigator !== 'undefined' ? navigator.locks : null
    if (!locks?.request) return fn()
    return locks.request('pharmaopt-sync', { ifAvailable: true }, lock => (lock ? fn() : null))
  }

  async _run() {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this._set({ status: 'offline', online: false })
      return this.state
    }
    this._set({ status: 'syncing', lastError: null })
    try {
      const session = await this.local.remoteSession()
      if (!session) {
        await this.refreshCounts()
        this._set({ status: 'signed_out', progress: null })
        return this.state
      }
      const userId = session.user?.id
      const membership = await this._directory(userId)
      const orgId = membership?.organization_id
      if (!orgId) throw new Error('Compte sans pharmacie')
      const knownOrg = await this.local.getMeta('organization_id')
      if (knownOrg && knownOrg !== orgId) {
        throw new Error('Ce poste est déjà lié à une autre pharmacie : synchronisation arrêtée')
      }

      await this._push()
      const first = !(await this.local.getMeta(`bootstrapped:${orgId}`))
      const seen = await this._pull({ collect: first })
      if (first) {
        const role = membership.role
        const canPush = table => {
          if (['categories', 'products'].includes(table)) return CATALOG_WRITERS.includes(role)
          if (table === 'pos_settings') return role === 'owner'
          return true
        }
        await this.local.enqueueLocalOnly(seen, canPush)
        await this.local.setMeta('organization_id', orgId)
        await this.local.setMeta(`bootstrapped:${orgId}`, this.now().toISOString())
        await this._push()
      }

      this._failures = 0
      await this.refreshCounts()
      this._set({ status: 'idle', online: true, lastSyncAt: this.now().toISOString(), progress: null })
    } catch (error) {
      this._failures++
      const offline = isNetworkError(error)
      const expired = /JWT|token|401|not authenticated/i.test(error?.message || '')
      await this.refreshCounts().catch(() => {})
      this._set({
        status: offline ? 'offline' : expired ? 'signed_out' : 'error',
        online: offline ? false : this.state.online,
        lastError: offline ? null : (error?.message || String(error)),
        progress: null
      })
      this.schedule(this._retryDelay())
    }
    return this.state
  }

  /** Pharmacie, membres et profils (lecture seule) ; renvoie l'adhésion de l'utilisateur. */
  async _directory(userId) {
    const own = await this.remote.find('organization_members', { where: { user_id: userId, status: 'active' } })
    const membership = own[0] || null
    if (!membership) return null
    const orgId = membership.organization_id
    const [organizations, members, profiles] = await Promise.all([
      this.remote.find('organizations', { where: { id: orgId } }),
      this.remote.find('organization_members', { where: { organization_id: orgId } }),
      this.remote.find('profiles')
    ])
    await this.local.applyDirectory({ organizations, members, profiles })
    return membership
  }

  async _push() {
    for (;;) {
      const entries = await this.local.pendingOps(this.batchSize)
      if (!entries.length) return
      const ops = []
      const nothingToSend = []
      for (const entry of entries) {
        const op = toRemoteOp(entry)
        if (op) ops.push(op)
        else nothingToSend.push({ op_id: entry.op_id, status: 'applied' })
      }
      if (nothingToSend.length) await this.local.completeOps(nothingToSend)
      if (!ops.length) continue
      this._set({ progress: { phase: 'push', count: ops.length } })
      const results = await this.remote.rpc('sync_push', { p_device_id: this.deviceId, p_ops: ops })
      await this.local.completeOps(results)
      await this.refreshCounts()
    }
  }

  async _pull({ collect = false } = {}) {
    const seen = new Map()
    for (const remoteTable of [...SYNC_TABLES.map(t => t.remote), ...PULL_EXTRAS]) {
      const spec = SYNC_TABLES.find(t => t.remote === remoteTable)
      const cursorKey = `cursor:${remoteTable}`
      let after = (await this.local.getMeta(cursorKey)) || '0'
      let key = ''
      let nextCursor = null
      let count = 0
      for (;;) {
        const page = await this.remote.rpc('sync_pull', {
          p_table: remoteTable, p_after_txid: after, p_after_key: key, p_limit: this.pageSize
        })
        if (nextCursor === null) nextCursor = page.xmin
        const rows = page.rows || []
        if (remoteTable === 'sync_tombstones') await this.local.applyTombstones(rows)
        else if (remoteTable === 'sync_conflicts') await this.local.storeConflicts(rows)
        else {
          const ids = await this.local.applyRemote(remoteTable, rows)
          if (collect) {
            const set = seen.get(spec.local) || new Set()
            for (const id of ids) set.add(id)
            seen.set(spec.local, set)
          }
        }
        count += rows.length
        if (rows.length) this._set({ progress: { phase: 'pull', table: remoteTable, count } })
        if (rows.length < this.pageSize) break
        const last = rows[rows.length - 1]
        after = last.sync_txid
        key = String(last.id ?? last.organization_id)
      }
      // Tout ce qui est antérieur à xmin est reçu : le prochain passage repart de là.
      await this.local.setMeta(cursorKey, nextCursor)
    }
    return seen
  }
}
