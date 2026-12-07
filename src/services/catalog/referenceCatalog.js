/**
 * Catalogue de référence : « Référentiel des médicaments » publié sur data.gov.ma
 * (fichier CNOPS 2014, licence ODbL). Voir data/README.md.
 *
 * Règles :
 *   - aucune valeur n'est inventée : champ vide ou nul dans la source ⇒ NULL ;
 *   - les médicaments sans PPV (réservés à l'hôpital) sont écartés, avec leur motif ;
 *   - le stock reste inconnu (NULL) : une référence importée n'est pas un produit en stock.
 */

export const REFERENCE_SOURCE = {
  id: 'cnops-2014',
  title: 'Référentiel des médicaments (CNOPS 2014)',
  publisher: 'Portail Open Data du Maroc (data.gov.ma)',
  url: 'https://data.gov.ma/data/fr/dataset/referentiel-des-medicaments',
  license: 'Open Database License (ODbL) 1.0',
  priceYear: 2014
}

export const REFERENCE_COLUMNS = ['CODE', 'NOM', 'DCI1', 'DOSAGE1', 'UNITE_DOSAGE1', 'FORME', 'PRESENTATION', 'PPV', 'PH', 'PRINCEPS_GENERIQUE', 'TAUX_REMBOURSEMENT']

function text(value) {
  if (value === null || value === undefined) return null
  const cleaned = String(value).replace(/\s+/g, ' ').trim()
  return cleaned === '' ? null : cleaned
}

/** Prix en dirhams (nombre ou texte « 12,50 ») → centimes entiers ; NULL si absent ou ≤ 0. */
export function priceToCents(value) {
  if (value === null || value === undefined || value === '') return null
  const amount = typeof value === 'number' ? value : Number(String(value).replace(/\s/g, '').replace(',', '.'))
  if (!Number.isFinite(amount) || amount <= 0) return null
  return Math.round(amount * 100)
}

/** « 70% » → 70 ; NULL si illisible. */
export function parseRate(value) {
  const match = /^(\d{1,3})(?:[.,]\d+)?\s*%?$/.exec(text(value) ?? '')
  if (!match) return null
  const rate = Number(match[1])
  return rate <= 100 ? rate : null
}

export function formatDosage(row) {
  const amount = text(row.DOSAGE1)
  if (!amount) return null
  const unit = text(row.UNITE_DOSAGE1)
  if (!unit) return amount
  // Associations : « 500 / 150 » + « MG / MG » → « 500 MG / 150 MG »
  const amounts = amount.split('/').map(s => s.trim())
  const units = unit.split('/').map(s => s.trim())
  if (amounts.length > 1 && amounts.length === units.length) {
    return amounts.map((a, i) => `${a} ${units[i]}`).join(' / ')
  }
  return `${amount} ${unit}`
}

/**
 * Nom affiché : le nom commercial ne suffit pas à distinguer les présentations
 * (ex. ZELDOX 40 mg et 60 mg). On ajoute le dosage s'il n'y figure pas déjà, puis la
 * présentation.
 */
export function displayName(row) {
  const name = text(row.NOM)
  const dosage = formatDosage(row)
  const presentation = text(row.PRESENTATION)
  const compact = s => s.replace(/\s+/g, '').toUpperCase()
  let label = name
  if (dosage && !compact(name).includes(compact(dosage))) label += ` ${dosage}`
  if (presentation) label += ` — ${presentation}`
  return label
}

/**
 * Identifiant stable (même code-barres ⇒ même UUID d'une génération à l'autre).
 * UUID version 5 (SHA-1 imposé par la RFC 4122) : simple dérivation, sans usage de sécurité.
 */
export async function stableProductId(barcode) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-1', new TextEncoder().encode(`pharmaopt:${REFERENCE_SOURCE.id}:${barcode}`)))
  bytes[6] = (bytes[6] & 0x0f) | 0x50 // version 5
  bytes[8] = (bytes[8] & 0x3f) | 0x80 // variante RFC 4122
  const hex = Array.from(bytes.subarray(0, 16), b => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

/**
 * Convertit une ligne du fichier officiel en produit, ou indique pourquoi elle est écartée.
 * @returns {{ product?: object, skipped?: string }}
 */
export function mapReferenceRow(row) {
  const name = text(row.NOM)
  if (!name) return { skipped: 'nom manquant' }
  const barcode = text(row.CODE)
  if (!barcode || !/^\d{8,14}$/.test(barcode)) return { skipped: 'code-barres invalide' }
  const ppvCents = priceToCents(row.PPV)
  if (ppvCents === null) return { skipped: 'sans PPV (usage hospitalier)' }
  const kind = text(row.PRINCEPS_GENERIQUE)?.toUpperCase()
  const GENERIC_FLAGS = { G: 1, P: 0 } // G = générique, P = princeps
  const rate = parseRate(row.TAUX_REMBOURSEMENT)

  return {
    product: {
      name: displayName(row),
      barcode,
      price: ppvCents / 100, // prix de vente lu par les écrans actuels = PPV de référence
      stock: null,
      dci: text(row.DCI1),
      dosage: formatDosage(row),
      dosage_form: text(row.FORME),
      presentation: text(row.PRESENTATION),
      ppv_cents: ppvCents,
      hospital_price_cents: priceToCents(row.PH),
      reimbursement_rate: rate,
      // Le référentiel donne 0 % pour un médicament non remboursé ; taux absent = inconnu.
      is_reimbursable: rate === null ? null : rate > 0 ? 1 : 0,
      is_generic: GENERIC_FLAGS[kind] ?? null,
      is_medicine: 1,
      source: REFERENCE_SOURCE.id,
      source_ref: barcode
    }
  }
}

/** Convertit toutes les lignes ; les codes-barres en double sont écartés (aucune fusion). */
export function mapReferenceRows(rows) {
  const products = []
  const skipped = {}
  const seen = new Set()
  for (const row of rows) {
    const { product, skipped: reason } = mapReferenceRow(row)
    const why = reason || (seen.has(product.barcode) ? 'code-barres en double' : null)
    if (why) {
      skipped[why] = (skipped[why] || 0) + 1
      continue
    }
    seen.add(product.barcode)
    products.push(product)
  }
  return { products, skipped }
}
