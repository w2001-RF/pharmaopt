import { onBeforeUnmount, shallowRef } from 'vue'
import { db } from '../services/database/index.js'
import { syncEngine } from '../services/sync/index.js'

/**
 * État de la synchronisation pour l'interface : statut, opérations en attente ou
 * refusées, conflits à consulter, et actions (synchroniser, réessayer).
 */
export function useSync() {
  const enabled = !!syncEngine
  const state = shallowRef(syncEngine?.state || null)
  const stop = syncEngine?.subscribe(next => { state.value = next })
  onBeforeUnmount(() => stop?.())

  return {
    enabled,
    state,
    syncNow: () => syncEngine?.syncNow(),
    async retryBlocked() {
      await db.retryBlocked()
      await syncEngine?.refreshCounts()
      return syncEngine?.syncNow()
    },
    blockedOps: () => db.blockedOps?.() ?? Promise.resolve([]),
    listConflicts: () => db.listConflicts?.() ?? Promise.resolve([]),
    async markConflictsReviewed() {
      await db.markConflictsReviewed()
      await syncEngine?.refreshCounts()
    }
  }
}
