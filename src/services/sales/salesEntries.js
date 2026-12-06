/**
 * Journal des ventes simplifié — règles métier (fonctions pures, sans accès base).
 *
 * Principes (plan §1 et phase 2) :
 *  - une ligne du carnet = une observation indépendante, jamais regroupée ;
 *  - aucune quantité ni date n'est inventée : quantité vide par défaut, date inconnue
 *    marquée comme telle ;
 *  - prix en centimes, strictement positif ;
 *  - pas de suppression physique : annulation tracée ;
 *  - le journal ne modifie jamais le stock.
 */
import { parsePriceToCents, isValidPriceCents, sumCents } from '../../utils/money.js'

export const DATE_PRECISIONS = ['jour', 'approximative', 'inconnue']
export const ENTRY_STATUSES = ['active', 'annulee']
export const LABEL_MAX_LENGTH = 200
export const TEXT_MAX_LENGTH = 500

/** Champs qu'une correction peut modifier (les autres sont figés ou automatiques). */
export const CORRECTABLE_FIELDS = [
  'sale_date', 'sale_date_precision', 'label', 'product_id',
  'price_cents', 'quantity', 'comment', 'source_ref'
]

// ==================== Normalisation des saisies ====================

function cleanText(value, maxLength = TEXT_MAX_LENGTH) {
  if (value === null || value === undefined) return null
  const text = String(value).replace(/\s+/g, ' ').trim()
  return text ? text.slice(0, maxLength) : null
}

/** Date du jour locale au format AAAA-MM-JJ. */
export function localIsoDay(date = new Date()) {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/**
 * Analyse une date saisie : AAAA-MM-JJ (champ date HTML) ou JJ/MM/AAAA (carnet, import).
 * @returns {{ value: string|null, error: string|null }}
 */
export function parseSaleDate(input) {
  if (input === null || input === undefined || String(input).trim() === '') {
    return { value: null, error: null }
  }
  if (input instanceof Date && !Number.isNaN(input.getTime())) {
    return { value: localIsoDay(input), error: null }
  }
  const text = String(input).trim()
  let y, m, d
  let match = text.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (match) [, y, m, d] = match
  else {
    match = text.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/)
    if (match) [, d, m, y] = match
  }
  if (!match) return { value: null, error: 'date_invalid' }
  const iso = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
  const check = new Date(`${iso}T00:00:00`)
  if (Number.isNaN(check.getTime()) || localIsoDay(check) !== iso) {
    return { value: null, error: 'date_invalid' }
  }
  return { value: iso, error: null }
}

/**
 * Quantité facultative : vide ⇒ null (jamais 1 par défaut) ; sinon entier > 0.
 * @returns {{ value: number|null, error: string|null }}
 */
export function parseQuantity(input) {
  if (input === null || input === undefined || String(input).trim() === '') {
    return { value: null, error: null }
  }
  const text = String(input).trim()
  if (!/^\d+$/.test(text)) return { value: null, error: 'quantity_invalid' }
  const value = Number(text)
  if (!Number.isSafeInteger(value) || value <= 0) return { value: null, error: 'quantity_invalid' }
  return { value, error: null }
}

/**
 * Précision de date cohérente avec la date :
 *  - pas de date ⇒ 'inconnue' (quelle que soit la demande) ;
 *  - une date sans précision explicite ⇒ 'jour' ;
 *  - une date marquée 'inconnue' est incohérente ⇒ erreur.
 */
export function resolveDatePrecision(saleDate, requested) {
  if (!saleDate) return { value: 'inconnue', error: null }
  if (!requested) return { value: 'jour', error: null }
  if (!DATE_PRECISIONS.includes(requested)) return { value: null, error: 'precision_invalid' }
  if (requested === 'inconnue') return { value: null, error: 'precision_conflict' }
  return { value: requested, error: null }
}

/**
 * Valide et normalise les champs métier saisis (création ou correction).
 * @returns {{ fields: object, errors: Record<string,string> }}
 */
export function normalizeEntryFields(input, { today = localIsoDay() } = {}) {
  const errors = {}

  const label = cleanText(input.label, LABEL_MAX_LENGTH)
  if (!label) errors.label = 'label_required'

  const priceCents = Number.isInteger(input.price_cents) ? input.price_cents : parsePriceToCents(input.price)
  if (!isValidPriceCents(priceCents)) errors.price = 'price_invalid'

  const date = parseSaleDate(input.sale_date)
  if (date.error) errors.sale_date = date.error
  else if (date.value && date.value > today) errors.sale_date = 'date_future'

  const precision = resolveDatePrecision(date.value, input.sale_date_precision)
  if (precision.error && !errors.sale_date) errors.sale_date_precision = precision.error

  const quantity = parseQuantity(input.quantity)
  if (quantity.error) errors.quantity = quantity.error

  return {
    fields: {
      sale_date: date.value,
      sale_date_precision: precision.value,
      label,
      product_id: input.product_id || null,
      price_cents: isValidPriceCents(priceCents) ? priceCents : null,
      quantity: quantity.value,
      comment: cleanText(input.comment),
      source_ref: cleanText(input.source_ref, 100)
    },
    errors
  }
}

/**
 * Construit une nouvelle entrée prête à être enregistrée.
 * @param {object} input  saisie brute (label, price, sale_date, sale_date_precision, quantity, …)
 * @param {object} ctx    { userId, id, now, importBatchId }
 */
export function buildSalesEntry(input, { userId, id, now = new Date(), importBatchId = null } = {}) {
  const { fields, errors } = normalizeEntryFields(input, { today: localIsoDay(now) })
  if (!userId) errors.entered_by = 'user_required'
  if (Object.keys(errors).length) return { entry: null, errors }
  return {
    entry: {
      ...(id ? { id } : {}),
      ...fields,
      entered_at: now.toISOString(),
      entered_by: userId,
      import_batch_id: importBatchId,
      status: 'active'
    },
    errors: {}
  }
}

/** Différences champ par champ entre deux états (pour le journal d'audit). */
export function diffFields(before, after, fields = CORRECTABLE_FIELDS) {
  const changes = {}
  for (const field of fields) {
    const a = before?.[field] ?? null
    const b = after?.[field] ?? null
    if (a !== b) changes[field] = { from: a, to: b }
  }
  return changes
}

function auditRecord({ action, entry, userId, reason, before, after, now }) {
  return {
    entity: 'sales_entries',
    entity_id: entry.id,
    action,
    old_values: JSON.stringify(before),
    new_values: JSON.stringify(after),
    reason: reason || null,
    performed_by: userId,
    performed_at: now.toISOString()
  }
}

/**
 * Prépare une correction : champs normalisés + ligne d'audit (ancienne/nouvelle valeur).
 * Les champs non fournis gardent leur valeur actuelle.
 */
export function buildCorrection(existing, changes, { userId, reason, now = new Date() } = {}) {
  if (!existing) return { patch: null, audit: null, errors: { entry: 'not_found' } }
  if (existing.status === 'annulee') return { patch: null, audit: null, errors: { status: 'cancelled' } }
  if (!userId) return { patch: null, audit: null, errors: { entered_by: 'user_required' } }

  const merged = {
    label: existing.label,
    price_cents: existing.price_cents,
    sale_date: existing.sale_date,
    sale_date_precision: existing.sale_date ? existing.sale_date_precision : null,
    quantity: existing.quantity,
    comment: existing.comment,
    source_ref: existing.source_ref,
    product_id: existing.product_id,
    ...changes
  }
  // Une nouvelle saisie de prix (texte) remplace les centimes existants.
  if ('price' in changes) delete merged.price_cents
  // Si la date change sans précision explicite, la précision est recalculée.
  if ('sale_date' in changes && !('sale_date_precision' in changes)) merged.sale_date_precision = null

  const { fields, errors } = normalizeEntryFields(merged, { today: localIsoDay(now) })
  if (Object.keys(errors).length) return { patch: null, audit: null, errors }

  const diff = diffFields(existing, fields)
  if (!Object.keys(diff).length) return { patch: null, audit: null, errors: { changes: 'no_changes' } }

  const before = Object.fromEntries(Object.keys(diff).map(field => [field, diff[field].from]))
  const after = Object.fromEntries(Object.keys(diff).map(field => [field, diff[field].to]))
  return {
    patch: after,
    audit: auditRecord({ action: 'update', entry: existing, userId, reason, before, after, now }),
    errors: {}
  }
}

/** Prépare une annulation (motif obligatoire) ; aucune suppression physique. */
export function buildCancellation(existing, { userId, reason, now = new Date() } = {}) {
  if (!existing) return { patch: null, audit: null, errors: { entry: 'not_found' } }
  if (existing.status === 'annulee') return { patch: null, audit: null, errors: { status: 'cancelled' } }
  if (!userId) return { patch: null, audit: null, errors: { entered_by: 'user_required' } }
  const cleanReason = cleanText(reason)
  if (!cleanReason) return { patch: null, audit: null, errors: { reason: 'reason_required' } }
  return {
    patch: { status: 'annulee' },
    audit: auditRecord({
      action: 'cancel', entry: existing, userId, reason: cleanReason,
      before: { status: existing.status }, after: { status: 'annulee' }, now
    }),
    errors: {}
  }
}

/** Ligne d'audit pour une création (trace de l'auteur et des valeurs initiales). */
export function buildCreationAudit(entry, { userId, now = new Date(), reason = null } = {}) {
  const after = Object.fromEntries(CORRECTABLE_FIELDS.map(field => [field, entry[field] ?? null]))
  return auditRecord({ action: 'create', entry, userId, reason, before: null, after, now })
}

// ==================== Recherche ====================

/**
 * Normalise un texte pour la recherche : minuscules, sans accents latins ni
 * voyelles courtes arabes, variantes d'alef / ta marbuta / alef maqsura unifiées.
 */
export function normalizeSearchText(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/ـ/g, '') // tatweel
    .replace(/[آأإٱ]/g, 'ا') // آ أ إ ٱ → ا
    .replace(/ة/g, 'ه') // ة → ه
    .replace(/ى/g, 'ي') // ى → ي
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Filtre côté client.
 * filters: { dateFrom, dateTo, includeUnknownDates, text, priceMinCents, priceMaxCents,
 *            link: 'all'|'linked'|'unlinked', status: 'active'|'annulee'|'all' }
 */
export function filterEntries(entries, filters = {}) {
  const text = normalizeSearchText(filters.text)
  const tokens = text ? text.split(' ') : []
  const status = filters.status || 'active'
  const link = filters.link || 'all'
  const hasDateFilter = Boolean(filters.dateFrom || filters.dateTo)
  return entries.filter(entry => {
    if (status !== 'all' && entry.status !== status) return false
    if (link === 'linked' && !entry.product_id) return false
    if (link === 'unlinked' && entry.product_id) return false
    if (hasDateFilter) {
      if (!entry.sale_date) {
        if (!filters.includeUnknownDates) return false
      } else {
        if (filters.dateFrom && entry.sale_date < filters.dateFrom) return false
        if (filters.dateTo && entry.sale_date > filters.dateTo) return false
      }
    }
    if (Number.isInteger(filters.priceMinCents) && entry.price_cents < filters.priceMinCents) return false
    if (Number.isInteger(filters.priceMaxCents) && entry.price_cents > filters.priceMaxCents) return false
    if (tokens.length) {
      const haystack = normalizeSearchText(`${entry.label} ${entry.source_ref || ''} ${entry.comment || ''}`)
      if (!tokens.every(token => haystack.includes(token))) return false
    }
    return true
  })
}

/** Tri : date de vente décroissante (dates inconnues à la fin), puis saisie décroissante. */
export function sortEntries(entries) {
  return [...entries].sort((a, b) => {
    if (a.sale_date !== b.sale_date) {
      if (!a.sale_date) return 1
      if (!b.sale_date) return -1
      return a.sale_date < b.sale_date ? 1 : -1
    }
    return String(b.entered_at).localeCompare(String(a.entered_at))
  })
}

// ==================== Synthèses ====================

/**
 * Nombre de lignes et montant enregistré par jour de vente (lignes actives seulement).
 * Les lignes sans date sont regroupées sous la clé `null`. Ce n'est pas un volume vendu.
 */
export function summarizeByDay(entries) {
  const groups = new Map()
  for (const entry of entries) {
    if (entry.status !== 'active') continue
    const key = entry.sale_date || null
    const group = groups.get(key) || { day: key, lines: 0, amount_cents: 0, approximate: 0 }
    group.lines += 1
    group.amount_cents += entry.price_cents
    if (entry.sale_date_precision === 'approximative') group.approximate += 1
    groups.set(key, group)
  }
  return [...groups.values()].sort((a, b) => {
    if (a.day === b.day) return 0
    if (a.day === null) return 1
    if (b.day === null) return -1
    return a.day < b.day ? 1 : -1
  })
}

/** Indicateurs de qualité des données (plan phase 6) sur les lignes actives. */
export function dataQuality(entries) {
  const active = entries.filter(entry => entry.status === 'active')
  const total = active.length
  const ratio = count => (total ? count / total : 0)
  const linked = active.filter(entry => entry.product_id).length
  const dated = active.filter(entry => entry.sale_date).length
  const exactDate = active.filter(entry => entry.sale_date_precision === 'jour').length
  const withQuantity = active.filter(entry => entry.quantity !== null && entry.quantity !== undefined).length
  return {
    total,
    amount_cents: sumCents(active.map(entry => entry.price_cents)),
    linked, linkedRatio: ratio(linked),
    dated, datedRatio: ratio(dated),
    exactDate, exactDateRatio: ratio(exactDate),
    withQuantity, withQuantityRatio: ratio(withQuantity)
  }
}

// ==================== Rapprochement libellé → produit ====================

function bigrams(text) {
  const compact = text.replace(/\s+/g, ' ')
  const grams = new Set()
  for (let i = 0; i < compact.length - 1; i++) grams.add(compact.slice(i, i + 2))
  return grams
}

/** Similarité de Dice sur bigrammes (0..1), robuste aux fautes de frappe légères. */
export function labelSimilarity(a, b) {
  const x = normalizeSearchText(a)
  const y = normalizeSearchText(b)
  if (!x || !y) return 0
  if (x === y) return 1
  const gx = bigrams(x)
  const gy = bigrams(y)
  if (!gx.size || !gy.size) return 0
  let common = 0
  for (const gram of gx) if (gy.has(gram)) common += 1
  const dice = (2 * common) / (gx.size + gy.size)
  // Bonus si le libellé est contenu dans le nom du produit (ex. « doliprane » ⊂ « Doliprane 1000 mg »)
  return y.includes(x) || x.includes(y) ? Math.max(dice, 0.75) : dice
}

/**
 * Suggestions de produits pour un libellé (validation manuelle obligatoire).
 * @returns {Array<{ product: object, score: number }>}
 */
export function suggestProducts(label, products, { limit = 5, minScore = 0.35 } = {}) {
  if (!normalizeSearchText(label)) return []
  return products
    .filter(product => product.active !== 0 && product.active !== false)
    .map(product => ({ product, score: labelSimilarity(label, product.name) }))
    .filter(candidate => candidate.score >= minScore)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
}

// ==================== Import historique ====================

/** Colonnes acceptées à l'import (noms normalisés sans accents). */
export const IMPORT_COLUMNS = {
  sale_date: ['date', 'date_vente', 'sale_date', 'jour', 'التاريخ'],
  label: ['libelle', 'label', 'medicament', 'produit', 'designation', 'nom', 'الدواء', 'المنتج'],
  price: ['prix', 'price', 'montant', 'prix_dh', 'الثمن', 'السعر'],
  quantity: ['quantite', 'qte', 'quantity', 'qty', 'الكمية'],
  source_ref: ['reference', 'ref', 'source_ref', 'page_ligne', 'page', 'المرجع'],
  comment: ['commentaire', 'comment', 'remarque', 'note', 'ملاحظة'],
  sale_date_precision: ['precision', 'precision_date', 'sale_date_precision']
}

function normalizeHeader(name) {
  return normalizeSearchText(name).replace(/[\s-]+/g, '_')
}

/** Associe les colonnes d'un fichier aux champs du journal. */
export function mapImportRow(source) {
  const normalized = Object.fromEntries(
    Object.entries(source).map(([key, value]) => [normalizeHeader(key), value])
  )
  return Object.fromEntries(
    Object.entries(IMPORT_COLUMNS).map(([field, aliases]) => {
      const key = aliases.map(normalizeHeader).find(alias => alias in normalized)
      return [field, key ? normalized[key] : '']
    })
  )
}

/**
 * Prépare un import historique.
 * - Les doublons sont détectés par référence source (au sein du fichier et contre le journal),
 *   jamais par contenu : deux lignes identiques sans référence restent deux observations.
 * - Une ligne sans référence reçoit « <fichier> #<n° de ligne> » (référence au fichier source,
 *   pas une donnée inventée).
 * @returns {{ valid: object[], rejected: Array<{ row: number, errors: object, source: object }> }}
 */
export function planImport(sourceRows, { userId, batchId, fileName, existingRefs = new Set(), lines = [], now = new Date() }) {
  const valid = []
  const rejected = []
  const seenRefs = new Set()
  sourceRows.forEach((source, index) => {
    const rowNumber = lines[index] ?? index + 2 // numéro de ligne dans le fichier (1 = en-têtes)
    const mapped = mapImportRow(source)
    const isEmpty = Object.values(mapped).every(value => String(value ?? '').trim() === '')
    if (isEmpty) return
    if (!String(mapped.source_ref ?? '').trim()) mapped.source_ref = `${fileName} #${rowNumber}`
    const ref = normalizeSearchText(mapped.source_ref)
    const { entry, errors } = buildSalesEntry(mapped, { userId, now, importBatchId: batchId })
    if (seenRefs.has(ref)) errors.source_ref = 'duplicate_in_file'
    else if (existingRefs.has(ref)) errors.source_ref = 'already_imported'
    seenRefs.add(ref)
    if (Object.keys(errors).length) rejected.push({ row: rowNumber, errors, source })
    else valid.push(entry)
  })
  return { valid, rejected }
}

// ==================== Export ====================

/** Lignes d'export (montants en DH décimaux, champs vides conservés vides). */
export function entriesToExportRows(entries, { productsById = {}, usersById = {} } = {}) {
  return entries.map(entry => ({
    id: entry.id,
    date_vente: entry.sale_date || '',
    precision_date: entry.sale_date_precision,
    libelle: entry.label,
    produit_lie: entry.product_id ? (productsById[entry.product_id]?.name || entry.product_id) : '',
    prix_dh: (entry.price_cents / 100).toFixed(2),
    quantite: entry.quantity ?? '',
    reference_source: entry.source_ref || '',
    commentaire: entry.comment || '',
    statut: entry.status,
    saisi_le: entry.entered_at,
    saisi_par: usersById[entry.entered_by]?.full_name || usersById[entry.entered_by]?.fullName || entry.entered_by,
    lot_import: entry.import_batch_id || ''
  }))
}
