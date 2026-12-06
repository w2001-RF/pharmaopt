import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import { db } from '../services/database/index.js'
import { usePermissions } from '../composables/usePermissions.js'
import { useAuthStore } from './auth.js'
import { uuid } from '../utils/uuid.js'
import {
  buildSalesEntry, buildCreationAudit, buildCorrection, buildCancellation,
  planImport, normalizeSearchText, sortEntries, dataQuality
} from '../services/sales/salesEntries.js'
import { readJournalFile } from '../services/sales/journalImport.js'

/** Erreur de validation : `errors` associe un champ à un code (traduit par la vue). */
export class SalesValidationError extends Error {
  constructor(errors) {
    super(Object.values(errors).join(', '))
    this.name = 'SalesValidationError'
    this.errors = errors
  }
}

/**
 * Journal des ventes. N'écrit QUE dans sales_entries, import_batches et audit_log :
 * aucune écriture de stock (principes 2 et 3 du plan).
 */
export const useSalesJournalStore = defineStore('salesJournal', () => {
  const entries = ref([])
  const loading = ref(false)
  const loaded = ref(false)
  const error = ref(null)

  const sorted = computed(() => sortEntries(entries.value))
  const quality = computed(() => dataQuality(entries.value))

  function userId() {
    return useAuthStore().user?.id || null
  }

  function replaceLocal(updated) {
    const index = entries.value.findIndex(entry => entry.id === updated.id)
    if (index !== -1) entries.value[index] = updated
  }

  async function fetchAll() {
    loading.value = true
    error.value = null
    try {
      entries.value = await db.find('sales_entries', { orderBy: { field: 'entered_at', ascending: false } })
      loaded.value = true
    } catch (e) {
      error.value = e.message
      throw e
    } finally {
      loading.value = false
    }
  }

  /** Enregistre une ligne du carnet (et sa trace de création) en une seule transaction. */
  async function add(input) {
    usePermissions().requireCapability('sales.create')
    const { entry, errors } = buildSalesEntry(input, { userId: userId(), id: uuid() })
    if (!entry) throw new SalesValidationError(errors)
    const [created] = await db.transaction([
      { type: 'create', resource: 'sales_entries', data: entry },
      { type: 'create', resource: 'audit_log', data: { id: uuid(), ...buildCreationAudit(entry, { userId: entry.entered_by }) } }
    ])
    entries.value.unshift(created)
    return created
  }

  async function correct(id, changes, reason) {
    usePermissions().requireCapability('sales.correct')
    const existing = entries.value.find(entry => entry.id === id) || await db.findById('sales_entries', id)
    const { patch, audit, errors } = buildCorrection(existing, changes, { userId: userId(), reason })
    if (!patch) throw new SalesValidationError(errors)
    const [updated] = await db.transaction([
      { type: 'update', resource: 'sales_entries', id, data: patch },
      { type: 'create', resource: 'audit_log', data: { id: uuid(), ...audit } }
    ])
    replaceLocal(updated)
    return updated
  }

  /** Lier (ou délier) un produit du catalogue : c'est une correction tracée. */
  async function linkProduct(id, productId, reason = 'rapprochement catalogue') {
    return correct(id, { product_id: productId || null }, reason)
  }

  async function cancel(id, reason) {
    usePermissions().requireCapability('sales.cancel')
    const existing = entries.value.find(entry => entry.id === id) || await db.findById('sales_entries', id)
    const { patch, audit, errors } = buildCancellation(existing, { userId: userId(), reason })
    if (!patch) throw new SalesValidationError(errors)
    const [updated] = await db.transaction([
      { type: 'update', resource: 'sales_entries', id, data: patch },
      { type: 'create', resource: 'audit_log', data: { id: uuid(), ...audit } }
    ])
    replaceLocal(updated)
    return updated
  }

  async function history(id) {
    usePermissions().requireCapability('sales.history')
    return db.find('audit_log', {
      where: { entity: 'sales_entries', entity_id: id },
      orderBy: { field: 'performed_at', ascending: true }
    })
  }

  /**
   * Étape 1 de l'import : lecture et contrôle, sans rien écrire.
   * Refuse un fichier déjà importé (même empreinte SHA-256).
   */
  async function prepareImport(file) {
    usePermissions().requireCapability('sales.import')
    if (!loaded.value) await fetchAll()
    const { rows, lines, hash, encoding } = await readJournalFile(file)
    const previous = await db.findOne('import_batches', { file_hash: hash })
    const batchId = uuid()
    const existingRefs = new Set(
      entries.value.filter(entry => entry.source_ref).map(entry => normalizeSearchText(entry.source_ref))
    )
    const plan = planImport(rows, { userId: userId(), batchId, fileName: file.name, existingRefs, lines })
    return {
      batch: { id: batchId, kind: 'sales_entries', file_name: file.name, file_hash: hash, imported_by: userId() },
      alreadyImported: previous,
      encoding,
      ...plan
    }
  }

  /** Étape 2 : écrit le lot et ses lignes valides en une transaction. */
  async function commitImport(prepared) {
    usePermissions().requireCapability('sales.import')
    if (prepared.alreadyImported) throw new SalesValidationError({ file: 'already_imported' })
    if (!prepared.valid.length) throw new SalesValidationError({ file: 'no_valid_rows' })
    const batch = { ...prepared.batch, row_count: prepared.valid.length, rejected_count: prepared.rejected.length }
    const entriesWithIds = prepared.valid.map(entry => ({ id: uuid(), ...entry }))
    const results = await db.transaction([
      { type: 'create', resource: 'import_batches', data: batch },
      ...entriesWithIds.map(entry => ({ type: 'create', resource: 'sales_entries', data: entry })),
      {
        type: 'create',
        resource: 'audit_log',
        data: {
          id: uuid(), entity: 'import_batches', entity_id: batch.id, action: 'import',
          old_values: null,
          new_values: JSON.stringify({ file_name: batch.file_name, row_count: batch.row_count, rejected_count: batch.rejected_count }),
          reason: null, performed_by: batch.imported_by, performed_at: new Date().toISOString()
        }
      }
    ])
    entries.value.unshift(...results.slice(1, -1))
    return batch
  }

  return {
    entries, sorted, quality, loading, loaded, error,
    fetchAll, add, correct, linkProduct, cancel, history, prepareImport, commitImport
  }
})
