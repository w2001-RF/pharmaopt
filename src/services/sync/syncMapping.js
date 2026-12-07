/**
 * Correspondance entre la base locale (SQLite) et Supabase pour la synchronisation.
 * Fonctions pures : aucune lecture ni écriture de base ici.
 *
 * Règles (supabase/migrations/20261207000000_offline_sync.sql) :
 *   * lignes créées sur le poste : envoyées avec leur identifiant (rejouer = sans effet) ;
 *   * compteurs (stock, quantité retournée) : variation +/−, additionnée par le serveur ;
 *   * autres champs : la modification la plus récente gagne, champ par champ.
 */

/** Tables synchronisées, dans l'ordre d'envoi et de réception (parents avant enfants). */
export const SYNC_TABLES = [
  { local: 'categories', remote: 'categories', deletable: true },
  { local: 'products', remote: 'products', deletable: true },
  { local: 'clients', remote: 'clients', deletable: true },
  { local: 'pos_settings', remote: 'pos_settings' },
  { local: 'import_batches', remote: 'import_batches' },
  { local: 'invoices', remote: 'invoices' },
  { local: 'invoice_items', remote: 'invoice_items' },
  { local: 'payments', remote: 'payments' },
  { local: 'stock_adjustments', remote: 'stock_movements', appendOnly: true },
  { local: 'sales_entries', remote: 'sales_entries' },
  { local: 'audit_log', remote: 'audit_log', appendOnly: true }
]

export const SYNCED_LOCAL_TABLES = new Set(SYNC_TABLES.map(t => t.local))
const BY_LOCAL = new Map(SYNC_TABLES.map(t => [t.local, t]))
const BY_REMOTE = new Map(SYNC_TABLES.map(t => [t.remote, t]))
export const tableByLocal = name => BY_LOCAL.get(name) || null
export const tableByRemote = name => BY_REMOTE.get(name) || null

/** Champs envoyés comme variation : deux postes qui vendent hors ligne s'additionnent. */
export const COUNTER_FIELDS = {
  products: ['stock'],
  invoice_items: ['returned_quantity']
}
export const isCounter = (table, field) => (COUNTER_FIELDS[table] || []).includes(field)

/** Colonnes BOOLEAN côté serveur, 0/1 côté SQLite. */
const BOOLEAN_FIELDS = {
  products: ['active', 'is_medicine', 'requires_prescription', 'is_generic', 'is_reimbursable'],
  invoice_items: ['stock_tracked']
}

/** Colonnes propres au poste, jamais envoyées. */
const LOCAL_ONLY_FIELDS = new Set(['password_hash'])

/** Rôles de caisse : texte JSON en local, tableau côté serveur. */
const ROLE_FIELDS = ['sell_roles', 'discount_roles', 'cancel_roles']

/**
 * Clés naturelles : une même fiche créée sur deux postes (catégories de départ, même
 * code-barres, client « Passager » de chaque poste) est rapprochée au lieu d'être doublée.
 * value(row) → valeur comparée (null : pas de rapprochement) ; where : expression SQL locale.
 */
export const NATURAL_KEYS = {
  categories: { where: 'LOWER(TRIM(name)) = ?', value: row => row.name ? String(row.name).trim().toLowerCase() : null },
  products: { where: 'TRIM(barcode) = ?', value: row => row.barcode ? String(row.barcode).trim() : null },
  clients: {
    where: 'LOWER(TRIM(name)) = ?',
    value: row => String(row.name || '').trim().toLowerCase() === 'passager' ? 'passager' : null
  }
}

/** Références vers une fiche (utilisées pour reprendre l'identifiant du serveur). */
export const REFERENCES = {
  categories: [['products', 'category_id']],
  products: [
    ['invoice_items', 'product_id'],
    ['sales_entries', 'product_id'],
    ['stock_adjustments', 'product_id'],
    ['client_product_prices', 'product_id']
  ],
  clients: [['invoices', 'client_id'], ['client_product_prices', 'client_id']]
}

// ---------- Mouvements de stock : stock_adjustments (local) ↔ stock_movements (serveur) ----------
const REASON_TO_TYPE = { sale: 'sortie', return: 'retour', correction: 'correction', inventaire: 'inventaire', reception: 'reception' }

function adjustmentToMovement(row) {
  return {
    id: row.id,
    product_id: row.product_id,
    type: REASON_TO_TYPE[row.reason] || 'ajustement',
    quantity: Number(row.quantity_delta),
    reason: row.reason || 'ajustement', // le motif local est gardé tel quel
    source_type: row.invoice_id ? 'invoice' : null,
    source_id: row.invoice_id || null,
    created_by: row.changed_by || null,
    created_at: row.created_at || null
  }
}

function movementToAdjustment(row) {
  return {
    id: row.id,
    product_id: row.product_id,
    invoice_id: row.source_type === 'invoice' ? row.source_id : null,
    changed_by: row.created_by || null,
    quantity_delta: Number(row.quantity),
    reason: row.reason || row.type,
    created_at: row.created_at
  }
}

function toServerValues(localTable, data) {
  const out = {}
  const booleans = BOOLEAN_FIELDS[localTable] || []
  for (const [key, value] of Object.entries(data)) {
    if (LOCAL_ONLY_FIELDS.has(key) || value === undefined) continue
    if (booleans.includes(key) && value !== null) out[key] = Boolean(Number(value))
    else if (localTable === 'pos_settings' && ROLE_FIELDS.includes(key) && typeof value === 'string') {
      try { out[key] = JSON.parse(value) } catch { out[key] = value }
    } else out[key] = value
  }
  return out
}

/**
 * Opération de la file locale → opération envoyée à sync_push.
 * @returns {object|null} null si l'opération n'a rien à envoyer (variation nulle…)
 */
export function toRemoteOp(entry) {
  const spec = tableByLocal(entry.table_name)
  if (!spec) return null
  const parse = text => (text ? JSON.parse(text) : {})
  let data = parse(entry.data)
  const base = parse(entry.base)
  const deltas = parse(entry.deltas)
  let kind = entry.kind

  if (spec.local === 'stock_adjustments') {
    if (kind !== 'insert') return null // ajout seul
    data = adjustmentToMovement(data)
    if (!data.quantity) return null    // le serveur refuse une variation nulle
  } else if (spec.local === 'pos_settings') {
    kind = kind === 'delete' ? null : 'update' // une seule fiche par pharmacie
    if (!kind) return null
    delete data.id
  }

  const values = toServerValues(spec.local, data)
  // Dates vides : le serveur met les siennes. Les autres valeurs vides restent vides
  // (un stock inconnu ne devient pas 0).
  for (const field of ['created_at', 'updated_at']) if (values[field] == null) delete values[field]

  return {
    op_id: entry.op_id,
    table: spec.remote,
    kind,
    row_id: entry.row_id,
    data: values,
    base: toServerValues(spec.local, base),
    deltas,
    at: entry.at
  }
}

/** Ligne reçue du serveur → ligne locale (colonnes du serveur inconnues du poste retirées ensuite). */
export function fromRemoteRow(remoteTable, row) {
  const spec = tableByRemote(remoteTable)
  if (!spec) return null
  let out = { ...row }
  delete out.organization_id
  delete out.sync_txid
  delete out.field_clock
  if (spec.local === 'stock_adjustments') out = movementToAdjustment(row)
  if (spec.local === 'pos_settings') {
    out.id = 'local'
    for (const key of ROLE_FIELDS) if (Array.isArray(out[key])) out[key] = JSON.stringify(out[key])
  }
  for (const [key, value] of Object.entries(out)) {
    if (typeof value === 'boolean') out[key] = value ? 1 : 0
    else if (value !== null && typeof value === 'object') out[key] = JSON.stringify(value)
  }
  return out
}

/** Compare deux valeurs telles que stockées (1/true, '12.5'/12.5…). */
export function sameValue(a, b) {
  if (a === b) return true
  if (a == null || b == null) return a == null && b == null
  if (typeof a === 'number' || typeof b === 'number') return Number(a) === Number(b)
  return String(a) === String(b)
}

/** fetch qui abandonne au bout de `ms` (connexion faible) ; l'appel sera retenté plus tard. */
export function fetchWithTimeout(ms) {
  return (input, init = {}) => {
    if (init.signal || typeof AbortSignal?.timeout !== 'function') return fetch(input, init)
    return fetch(input, { ...init, signal: AbortSignal.timeout(ms) })
  }
}

/** Erreur de réseau (hors ligne, serveur injoignable, délai) plutôt que refus du serveur. */
export function isNetworkError(error) {
  if (!error) return false
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true
  const text = `${error.name || ''} ${error.message || ''} ${error.details || ''}`
  return /Failed to fetch|NetworkError|Network request failed|fetch failed|Load failed|ERR_INTERNET|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|timeout|timed out|aborted|AbortError|AuthRetryableFetchError/i.test(text)
}
