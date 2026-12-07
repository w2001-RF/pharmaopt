import { db } from '../database/index.js'
import { SyncEngine } from './SyncEngine.js'

/**
 * Moteur de synchronisation unique de l'application (mode VITE_DB_ADAPTER=sync).
 * null dans les autres modes : l'interface n'affiche alors aucun état de synchronisation.
 */
export const syncEngine = db.isSynced
  ? new SyncEngine({ local: db, remote: db.remote, deviceId: db.deviceId })
  : null

let started = false

export function startSync() {
  if (!syncEngine || started || typeof window === 'undefined') return
  started = true
  syncEngine.start(window)
}

/** Demande une synchronisation dès que possible (sans effet hors mode sync). */
export function requestSync(delayMs = 0) {
  syncEngine?.schedule(delayMs)
}
