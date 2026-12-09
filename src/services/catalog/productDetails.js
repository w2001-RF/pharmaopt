/**
 * Fiche produit : nettoyage et validation des champs saisis (formulaire ou import).
 *
 * Règle : un champ vide reste vide (null) ; on n'invente ni stock, ni prix, ni statut.
 */

export const MARKET_STATUSES = ['marketed', 'not_marketed', 'withdrawn']
export const TABLEAUX = ['A', 'B', 'C']
/** Natures proposées dans le formulaire (texte libre accepté). */
export const PRODUCT_NATURES = ['Médicament', 'Dispositif médical', 'Complément alimentaire', 'Cosmétique', 'Parapharmacie']
/** Code ATC complet (N02BE01) ou niveau supérieur (N, N02, N02B, N02BE). */
export const ATC_PATTERN = /^[A-Z](\d{2}([A-Z]([A-Z](\d{2})?)?)?)?$/

const TEXT_FIELDS = [
  'name', 'barcode', 'description', 'image_url', 'image_thumb', 'dci', 'composition', 'dosage', 'dosage_form',
  'presentation', 'laboratory', 'therapeutic_class', 'product_nature'
]
const FLAG_FIELDS = ['is_medicine', 'is_generic', 'is_reimbursable', 'requires_prescription']

function text(value) {
  if (value === null || value === undefined) return null
  const cleaned = String(value).replace(/\s+/g, ' ').trim()
  return cleaned === '' ? null : cleaned
}

function number(value) {
  const t = text(value)
  if (t === null) return null
  const n = Number(t.replace(',', '.'))
  return Number.isFinite(n) ? n : NaN
}

/** Oui / non / inconnu. Accepte booléens, 1/0, « oui », « non », « true »… */
export function parseFlag(value) {
  if (value === true || value === false) return value
  const t = text(value)?.toLowerCase()
  if (t === undefined || t === null) return null
  if (['1', 'oui', 'yes', 'true', 'o', 'y', 'نعم'].includes(t)) return true
  if (['0', 'non', 'no', 'false', 'n', 'لا'].includes(t)) return false
  return null
}

/** DH saisis → centimes ; vide → null ; doit être > 0. */
function cents(value) {
  const n = number(value)
  if (n === null) return null
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : NaN
}

/**
 * Prépare une fiche pour l'enregistrement.
 * `ppv` et `hospital_price` sont saisis en DH et deviennent `ppv_cents` / `hospital_price_cents`.
 * @returns {{ value: object, error: string|null }} error = clé i18n `productDetails.errors.*`
 */
export function normalizeProductDetails(input) {
  const value = { ...input }
  for (const key of TEXT_FIELDS) if (key in value) value[key] = text(value[key])
  for (const key of FLAG_FIELDS) if (key in value) value[key] = parseFlag(value[key])

  if ('stock' in value) {
    const stock = number(value.stock)
    if (Number.isNaN(stock) || (stock !== null && !Number.isInteger(stock))) return { value, error: 'stock' }
    value.stock = stock
  }
  if ('low_stock_threshold' in value) {
    const threshold = number(value.low_stock_threshold)
    if (Number.isNaN(threshold) || (threshold !== null && (threshold < 0 || !Number.isInteger(threshold)))) return { value, error: 'threshold' }
    value.low_stock_threshold = threshold
  }

  for (const [field, target] of [['ppv', 'ppv_cents'], ['hospital_price', 'hospital_price_cents']]) {
    if (!(field in value)) continue
    const c = cents(value[field])
    if (Number.isNaN(c)) return { value, error: field }
    value[target] = c
    delete value[field]
  }

  if ('reimbursement_rate' in value) {
    const rate = number(value.reimbursement_rate)
    if (Number.isNaN(rate) || (rate !== null && (!Number.isInteger(rate) || rate < 0 || rate > 100))) return { value, error: 'rate' }
    value.reimbursement_rate = rate
    if (rate !== null && value.is_reimbursable === null) value.is_reimbursable = rate > 0
  }

  if ('atc_code' in value) {
    const atc = text(value.atc_code)?.toUpperCase().replace(/\s/g, '') ?? null
    if (atc !== null && !ATC_PATTERN.test(atc)) return { value, error: 'atc' }
    value.atc_code = atc
  }
  if ('tableau' in value) {
    const tableau = text(value.tableau)?.toUpperCase() ?? null
    if (tableau !== null && !TABLEAUX.includes(tableau)) return { value, error: 'tableau' }
    value.tableau = tableau
  }
  if ('market_status' in value) {
    const status = text(value.market_status)
    if (status !== null && !MARKET_STATUSES.includes(status)) return { value, error: 'status' }
    value.market_status = status
  }
  if ('notice_url' in value) {
    const url = text(value.notice_url)
    if (url !== null) {
      let ok = false
      try { ok = ['http:', 'https:'].includes(new URL(url).protocol) } catch { ok = false }
      if (!ok) return { value, error: 'noticeUrl' }
    }
    value.notice_url = url
  }
  return { value, error: null }
}

/** Valeurs du formulaire à partir d'une fiche enregistrée (prix en DH). */
export function toProductForm(product) {
  const form = { ...product }
  form.ppv = product.ppv_cents ? product.ppv_cents / 100 : null
  form.hospital_price = product.hospital_price_cents ? product.hospital_price_cents / 100 : null
  delete form.ppv_cents
  delete form.hospital_price_cents
  for (const key of FLAG_FIELDS) form[key] = product[key] === null || product[key] === undefined ? null : Boolean(product[key])
  return form
}

// Champs propres à une fiche : une copie ne les reprend jamais.
//  * id, code-barres : uniques ; le code-barres de la nouvelle boîte se scanne.
//  * stock : jamais inventé ; la copie commence en stock inconnu.
//  * source, source_ref : la copie n'est pas une référence officielle.
//  * dates, organisation, champs de synchronisation : posés à l'enregistrement.
const CLONE_OMIT = ['id', 'barcode', 'source', 'source_ref', 'created_at', 'updated_at', 'organization_id', 'field_clock', 'sync_txid', 'active', 'has_image']

/** Formulaire « Dupliquer » : les informations de la fiche, prêtes à modifier et enregistrer comme nouvelle fiche. */
export function cloneProductForm(product, copySuffix = '') {
  const form = toProductForm(product)
  for (const key of CLONE_OMIT) delete form[key]
  form.barcode = ''
  form.stock = null
  const name = String(product.name || '').trim()
  form.name = copySuffix ? `${name} ${copySuffix}`.trim() : name
  return form
}
