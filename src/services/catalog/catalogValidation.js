/**
 * Données externes à valider (prix proposés, bons de livraison lus sur photo, codes-barres
 * inconnus). Tout passe par Supabase : ces écrans demandent une connexion Internet. En mode
 * « sync », on lit directement la base distante (ces tables ne sont pas copiées sur le poste).
 */
import { db } from '../database/index.js'

export const PROPOSAL_SELECT =
  'id, kind, product_id, source, source_ref, observed_at, current_ppv_cents, proposed_ppv_cents, ' +
  'current_hospital_price_cents, proposed_hospital_price_cents, product_data, status, stock_snapshot, ' +
  'old_stock_remaining, decided_at, applied_at, note, created_at, ' +
  'product:products(id, name, dosage, dosage_form, presentation, stock, ppv_cents, price)'

export const IMPORT_SELECT =
  'id, supplier_name, delivery_note_ref, delivery_date, lines, checks, status, reception_id, created_at, decided_at, note'

/** Vrai quand l'application parle à Supabase (directement ou via la synchronisation). */
export function catalogValidationAvailable(database = db) {
  return database.engine === 'supabase' || (!!database.isSynced && !!database.remote)
}

const remote = (database = db) => (database.isSynced && database.remote ? database.remote : database)

export async function listProposals(organizationId, { status = 'pending', database = db } = {}) {
  const statuses = status === 'open' ? ['pending', 'scheduled'] : [status]
  return remote(database).find('price_change_proposals', {
    select: PROPOSAL_SELECT,
    where: { organization_id: organizationId, status: ['in', statuses] },
    orderBy: { field: 'created_at', ascending: false }
  })
}

/** decision : apply_now | after_stock | reject. Renvoie [{ id, result }]. */
export async function reviewProposals(ids, decision, note = null, database = db) {
  if (!ids.length) return []
  return (await database.rpc('review_price_proposals', { p_ids: ids, p_decision: decision, p_note: note || null })) || []
}

export async function listDeliveryImports(organizationId, { status = 'pending', database = db } = {}) {
  return remote(database).find('delivery_imports', {
    select: IMPORT_SELECT,
    where: { organization_id: organizationId, status },
    orderBy: { field: 'created_at', ascending: false }
  })
}

/** Envoie les lignes lues sur la photo : l'import est créé EN ATTENTE, rien n'entre en stock. */
export async function submitDeliveryNote(payload, database = db) {
  const result = await database.invoke('delivery-note-import', payload)
  if (result?.error) throw new Error(result.error)
  return result.import
}

/** decision : apply | reject. lines : lignes corrigées (product_id, create, skip…). */
export async function reviewDeliveryImport(id, decision, { lines = null, note = null } = {}, database = db) {
  return database.rpc('review_delivery_import', { p_id: id, p_decision: decision, p_lines: lines, p_note: note || null })
}

/** Code-barres inconnu → Open Food Facts → fiche proposée (à valider). */
export async function lookupBarcode(organizationId, barcode, database = db) {
  const result = await database.invoke('catalog-sync', { action: 'barcode', organizationId, barcode })
  if (result?.error) throw new Error(result.error)
  return result
}

export async function catalogSyncStatus(database = db) {
  return (await database.invoke('catalog-sync', { action: 'status' }))?.state || null
}

export async function runCatalogSync(organizationId, { force = false } = {}, database = db) {
  const result = await database.invoke('catalog-sync', { action: 'run', organizationId, force })
  if (result?.error) throw new Error(result.error)
  return result
}

/** Prix de vente affiché (centimes) d'une fiche : ppv_cents, sinon le prix en DH. */
export function productPriceCents(product) {
  if (!product) return null
  if (Number.isInteger(product.ppv_cents)) return product.ppv_cents
  return product.price != null ? Math.round(Number(product.price) * 100) : null
}

/** Écart relatif (en %) entre l'ancien et le nouveau prix ; null si l'un manque. */
export function priceChangePercent(currentCents, proposedCents) {
  if (!currentCents || !proposedCents) return null
  return Math.round(((proposedCents - currentCents) / currentCents) * 1000) / 10
}

/**
 * Lignes à renvoyer à review_delivery_import à partir de l'écran de contrôle : chaque ligne
 * garde ses valeurs lues ; on ajoute le choix de fiche, « créer » ou « ignorer ».
 */
export function linesForReview(lines) {
  return lines.map(line => ({
    qty: line.qty,
    label: line.label,
    ppv_cents: line.ppv_cents ?? null,
    pph_cents: line.pph_cents ?? null,
    amount_cents: line.amount_cents ?? null,
    ft: line.ft ?? null,
    tva: line.tva ?? null,
    supplier_code: line.supplier_code ?? null,
    product_id: line.skip || line.create ? null : (line.product_id || null),
    create: !!line.create && !line.skip,
    skip: !!line.skip
  }))
}

/** Une ligne est prête si elle est ignorée, à créer, ou rattachée à une fiche, avec une quantité. */
export function lineReady(line) {
  if (line.skip) return true
  if (!Number.isInteger(line.qty) || line.qty <= 0) return false
  return !!line.create || !!line.product_id
}
