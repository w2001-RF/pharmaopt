/**
 * Base publique des médicaments de l'AMMPS (https://www.ammps.gov.ma/recherche-medicaments).
 *
 * Contient prix à jour (PPV, PH), substance active, établissement (EPI), dosage, forme,
 * présentation et statut de commercialisation. Ne contient NI code-barres, NI code ATC,
 * NI tableau. Rapprochement avec le référentiel CNOPS 2014 :
 *   - clé = marque + dosage + conditionnement + famille de forme, normalisés ;
 *   - une clé présente plusieurs fois côté AMMPS n'est PAS rapprochée (signalée dans le
 *     rapport) : on ne devine jamais ;
 *   - une clé présente plusieurs fois côté référentiel = même produit sous plusieurs
 *     codes-barres (cas réel du fichier 2014) : tous sont mis à jour ;
 *   - second passage, sans la famille de forme (l'AMMPS écrit parfois « BOITE DE 28 » sans
 *     la forme) : accepté seulement si marque + dosage + conditionnement désignent un seul
 *     produit des deux côtés.
 */

export const AMMPS_SOURCE = {
  id: 'ammps',
  title: 'Base de données des médicaments (AMMPS)',
  publisher: 'Agence Marocaine du Médicament et des Produits de Santé',
  url: 'https://www.ammps.gov.ma/recherche-medicaments'
}

const ENTITIES = { '&#039;': "'", '&amp;': '&', '&quot;': '"', '&lt;': '<', '&gt;': '>', '&nbsp;': ' ' }
function clean(value) {
  if (value === null || value === undefined) return null
  const t = String(value)
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#039;|&amp;|&quot;|&lt;|&gt;|&nbsp;/g, m => ENTITIES[m])
    .replace(/\s+/g, ' ')
    .trim()
  return t === '' ? null : t
}

/** « 20,80 DH » → 2080 ; « SANS PPV » ou vide → null. */
export function ammpsPriceToCents(value) {
  const m = /(\d[\d\s]*(?:[.,]\d{1,2})?)\s*DH/i.exec(clean(value) ?? '')
  if (!m) return null
  const n = Number(m[1].replace(/\s/g, '').replace(',', '.'))
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : null
}

export function ammpsStatus(value) {
  const t = stripAccents(clean(value) ?? '').toUpperCase()
  if (!t) return null
  if (/NON\s+COMMERCIALIS/.test(t)) return 'not_marketed'
  if (/RETIR|SUSPENDU|ARRET/.test(t)) return 'withdrawn'
  if (/COMMERCIALIS/.test(t)) return 'marketed'
  return null
}

/** Lit une page de résultats : une entrée par fenêtre de détail (modal). */
export function parseAmmpsPage(html) {
  const entries = []
  const modalRe = /id="medicamentModal(\d+)"[\s\S]*?medicamentModalLabel\1">([\s\S]*?)<\/h5>([\s\S]*?)(?=id="medicamentModal\d+"|<\/section>|$)/g
  for (const m of html.matchAll(modalRe)) {
    const body = m[3]
    const fields = {}
    for (const f of body.matchAll(/ammps-modal-label">([\s\S]*?)<\/span>\s*<span class="ammps-modal-value">([\s\S]*?)<\/span>\s*<\/div>/g)) {
      fields[clean(f[1])] = f[2]
    }
    const rcp = /href="([^"]+)"[^>]*>\s*Télécharger RCP/.exec(body)
    entries.push({
      ammps_id: m[1],
      name: clean(m[2]),
      substance: clean(fields['Substance active'])?.replace(/\s*\/\/\s*/g, ' / ') ?? null,
      epi: clean(fields.EPI),
      dosage: clean(fields.Dosage),
      form: clean(fields.Forme),
      presentation: clean(fields['Présentation']),
      status_label: clean(fields['Statut commercialisation']),
      ppv_cents: ammpsPriceToCents(fields.PPV),
      hospital_price_cents: ammpsPriceToCents(fields.PH),
      rcp_url: rcp && /^https?:\/\//.test(rcp[1]) ? rcp[1] : null
    })
  }
  return entries
}

function stripAccents(s) {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '')
}
function norm(s) {
  return stripAccents(String(s ?? '')).toUpperCase().replace(/[^A-Z0-9.,/ ]+/g, ' ').replace(/\s+/g, ' ').trim()
}

// Le NOM du fichier 2014 contient souvent le dosage (« ACNO 20 MG »), l'AMMPS non (« ACNO ») :
// la marque se compare sans ses jetons de dosage (le dosage a sa propre partie de clé).
const DOSE_TOKEN = /\b\d+(?:[.,]\d+)?\s*(?:MG|G|MCG|UG|UI|ML|%)(?:\s*\/\s*\d*(?:[.,]\d+)?\s*(?:MG|G|MCG|UG|UI|ML|%)?)*(?=\s|$)/g
export function normalizeBrand(name) {
  return norm(name).replace(DOSE_TOKEN, ' ').replace(/[.,/]/g, ' ').replace(/\s+/g, ' ').trim()
}

/**
 * « 400   MG  /  20   MG » → « 400MG/20MG » ; « 2,5 » → « 2.5 » ; « 1 G » → « 1000MG » ;
 * concentration « 100MG/12.5MG/ML » → « 100MG/12.5MG » (le volume est dans le conditionnement).
 */
export function normalizeDosage(dosage) {
  return norm(dosage)
    .replace(/,/g, '.')
    .replace(/\s+/g, '')
    .replace(/(\d+(?:\.\d+)?)G\b/g, (_, n) => `${+(Number(n) * 1000).toFixed(3)}MG`)
    .replace(/\/\d*(?:\.\d+)?ML\b/g, '')
}

/** Conditionnement : nombres (et unités de volume/masse). */
export function packKey(presentation) {
  const t = norm(presentation).replace(/,/g, '.').replace(/\bDE\b/g, ' ')
  const parts = [...t.matchAll(/(\d+(?:\.\d+)?)\s*(ML|L|G|MG|DOSES?)?\b/g)].map(m => m[1] + (m[2] ? m[2].replace(/S$/, '') : ''))
  // « BOITE DE 1 FLACON DE 60 ML » = « 1 FLACON 60 ML » : un « 1 » seul n'ajoute rien.
  const meaningful = parts.length > 1 ? parts.filter(x => x !== '1') : parts
  return meaningful.join('|')
}

// Familles larges : les deux sources nomment différemment la même forme (« SACHET » /
// « POUDRE POUR SUSPENSION BUVABLE »). Dosage et conditionnement départagent le reste.
const FORM_FAMILIES = [
  ['INJECTABLE', /INJECTABLE|PERFUSION|SERINGUE|AMPOULE|\bIV\b|\bIM\b/],
  ['RECTAL_VAGINAL', /SUPPOSITOIRE|OVULE|VAGINAL|RECTAL|LAVEMENT/],
  ['OPHTALMIQUE', /COLLYRE|OPHTALM/],
  ['INHALATION', /INHAL|AEROSOL|NEBULIS/],
  ['PATCH', /PATCH|TRANSDERMIQUE/],
  ['CUTANE', /POMMADE|CREME|\bGEL\b|LOTION|CUTANE|EMULSION/],
  ['NASAL_BUCCAL', /NASAL|SPRAY|PULVERIS|COLLUTOIRE|BAIN DE BOUCHE/],
  ['ORAL_SOLIDE', /COMPRIME|CPR|GELULE|CAPSULE|DRAGEE|PASTILLE|LYOPHILISAT/],
  ['ORAL_LIQUIDE_POUDRE', /SACHET|POUDRE|SUSPENSION|SOLUTION|SIROP|GOUTTE|BUVABLE|GRANULE/]
]
export function formFamily(...texts) {
  const t = norm(texts.filter(Boolean).join(' '))
  return FORM_FAMILIES.find(([, re]) => re.test(t))?.[0] ?? ''
}

export function ammpsMatchKey(entry) {
  return [normalizeBrand(entry.name), normalizeDosage(entry.dosage), packKey(entry.presentation), formFamily(entry.form, entry.presentation)].join('#')
}

/** Clé d'une ligne brute du fichier CNOPS (mêmes règles). */
export function cnopsMatchKey(row, dosageText) {
  return [normalizeBrand(row.NOM), normalizeDosage(dosageText), packKey(row.PRESENTATION), formFamily(row.FORME, row.PRESENTATION)].join('#')
}

/**
 * Rapproche les entrées AMMPS des produits existants.
 * @param {{ key: string, product: object }[]} existing  produits du référentiel avec leur clé
 * @param {object[]} entries  entrées AMMPS (parseAmmpsPage)
 * @returns {{ matched: {product, entry}[], unmatched: object[], ambiguous: {key, reason}[] }}
 */
export function matchAmmps(existing, entries) {
  const count = (list, keyOf) => list.reduce((map, x) => map.set(keyOf(x), (map.get(keyOf(x)) || 0) + 1), new Map())
  const ammpsCount = count(entries, ammpsMatchKey)
  const byKey = new Map()
  for (const x of existing) byKey.set(x.key, [...(byKey.get(x.key) || []), x.product])
  const matched = []
  const unmatched = []
  const ambiguous = []
  const loose = key => key.split('#').slice(0, 3).join('#') // sans la famille de forme
  const looseAmmps = count(entries, e => loose(ammpsMatchKey(e)))
  const byLoose = new Map()
  for (const x of existing) if (x.key) byLoose.set(loose(x.key), [...(byLoose.get(loose(x.key)) || []), x])
  for (const entry of entries) {
    const key = ammpsMatchKey(entry)
    if ((ammpsCount.get(key) || 0) > 1) {
      ambiguous.push({ key, reason: 'clé en double côté AMMPS', entry })
      continue
    }
    let products = byKey.get(key) || []
    if (!products.length && (looseAmmps.get(loose(key)) || 0) === 1) {
      const candidates = byLoose.get(loose(key)) || []
      // Un seul produit (éventuellement sous plusieurs codes-barres) : même clé complète partout.
      if (candidates.length && new Set(candidates.map(c => c.key)).size === 1) products = candidates.map(c => c.product)
    }
    if (products.length) {
      for (const product of products) matched.push({ product, entry })
    } else unmatched.push(entry)
  }
  return { matched, unmatched, ambiguous }
}

/** Mise à jour d'un produit rapproché : prix et informations à jour, rien d'inventé. */
export function ammpsUpdate(entry) {
  const update = {
    laboratory: entry.epi,
    market_status: ammpsStatus(entry.status_label),
    hospital_price_cents: entry.hospital_price_cents,
    source: AMMPS_SOURCE.id
  }
  if (entry.ppv_cents) Object.assign(update, { ppv_cents: entry.ppv_cents, price: entry.ppv_cents / 100 })
  if (entry.rcp_url) update.notice_url = entry.rcp_url
  return Object.fromEntries(Object.entries(update).filter(([, v]) => v !== null && v !== undefined))
}

/** Nouvelle référence (sans code-barres) à partir d'une entrée non rapprochée ; null si sans PPV. */
export function ammpsToProduct(entry) {
  if (!entry.name || !entry.ppv_cents) return null
  const name = [entry.name, entry.dosage].filter(Boolean).join(' ') + (entry.presentation ? ` — ${entry.presentation}` : '')
  return {
    name,
    barcode: null,
    price: entry.ppv_cents / 100,
    stock: null,
    dci: entry.substance,
    dosage: entry.dosage,
    dosage_form: entry.form,
    presentation: entry.presentation,
    laboratory: entry.epi,
    ppv_cents: entry.ppv_cents,
    hospital_price_cents: entry.hospital_price_cents,
    market_status: ammpsStatus(entry.status_label),
    notice_url: entry.rcp_url,
    is_medicine: 1,
    source: AMMPS_SOURCE.id,
    source_ref: `ammps:${entry.ammps_id}`
  }
}
