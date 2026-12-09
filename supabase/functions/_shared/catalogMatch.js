/**
 * Rapprochement des données externes (base AMMPS, bons de livraison) avec le catalogue
 * d'une pharmacie. Fonctions pures, partagées entre les fonctions Edge (Deno) et
 * l'application (Vite) : rien n'est écrit ici, on ne fait que PROPOSER.
 *
 * Règle commune : on ne devine jamais. Une correspondance douteuse reste à confirmer
 * par un titulaire ou un responsable.
 */
import { ammpsMatchKey, ammpsStatus, ammpsToProduct, formFamily, normalizeBrand, normalizeDosage, packKey } from './ammpsCatalog.js'

const stripAccents = s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '')
const norm = s => stripAccents(s).toUpperCase().replace(/[^A-Z0-9.,/% ]+/g, ' ').replace(/\s+/g, ' ').trim()

/** Prix en centimes d'une fiche : ppv_cents, sinon price (DH). */
export function productPpvCents(product) {
  if (Number.isInteger(product.ppv_cents) && product.ppv_cents > 0) return product.ppv_cents
  const price = Number(product.price)
  return Number.isFinite(price) && price > 0 ? Math.round(price * 100) : null
}

// ===================================================================================
// Base AMMPS → propositions de prix
// ===================================================================================

/** Clé AMMPS d'une fiche du catalogue (nom « MARQUE DOSAGE — PRÉSENTATION »). */
export function productAmmpsKey(product) {
  const brand = String(product.name ?? '').split(' — ')[0]
  return [normalizeBrand(brand), normalizeDosage(product.dosage), packKey(product.presentation), formFamily(product.dosage_form, product.presentation)].join('#')
}

/**
 * Compare les entrées AMMPS au catalogue d'une pharmacie.
 * - Une fiche liée (source_ref « ammps:ID ») est rapprochée directement ;
 * - sinon clé marque + dosage + conditionnement + forme ; une clé en double côté AMMPS
 *   n'est pas rapprochée.
 * @returns {{ prices: object[], newProducts: object[], unchanged: number, ambiguous: number }}
 */
export function ammpsProposals(products, entries, { includeNewProducts = true } = {}) {
  const active = products.filter(p => p.active !== false)
  const byRef = new Map(active.filter(p => p.source_ref?.startsWith('ammps:')).map(p => [p.source_ref, p]))
  const byKey = new Map()
  for (const p of active) {
    if (p.source_ref?.startsWith('ammps:')) continue
    const key = productAmmpsKey(p)
    byKey.set(key, [...(byKey.get(key) || []), p])
  }
  const entryKeys = new Map()
  for (const e of entries) entryKeys.set(ammpsMatchKey(e), (entryKeys.get(ammpsMatchKey(e)) || 0) + 1)

  const prices = []
  const newProducts = []
  let unchanged = 0
  let ambiguous = 0
  for (const entry of entries) {
    const ref = `ammps:${entry.ammps_id}`
    let targets = byRef.has(ref) ? [byRef.get(ref)] : []
    if (!targets.length) {
      const key = ammpsMatchKey(entry)
      const candidates = byKey.get(key) || []
      if (candidates.length && entryKeys.get(key) > 1) { ambiguous++; continue }
      // Plusieurs fiches de même clé = même produit sous plusieurs codes-barres (fichier
      // 2014) : toutes reçoivent la proposition.
      targets = candidates
    }
    if (!targets.length) {
      const product = includeNewProducts && ammpsStatus(entry.status_label) === 'marketed' ? ammpsToProduct(entry) : null
      if (product) newProducts.push({ kind: 'new_product', source: 'ammps', source_ref: ref, ppv_cents: product.ppv_cents, hospital_price_cents: product.hospital_price_cents, product_data: product })
      continue
    }
    for (const product of targets) {
      const ppvChanged = entry.ppv_cents && entry.ppv_cents !== productPpvCents(product)
      const hospitalChanged = entry.hospital_price_cents && entry.hospital_price_cents !== product.hospital_price_cents
      if (!ppvChanged && !hospitalChanged) { unchanged++; continue }
      prices.push({
        kind: 'price',
        product_id: product.id,
        source: 'ammps',
        source_ref: ref,
        ppv_cents: entry.ppv_cents || productPpvCents(product),
        hospital_price_cents: entry.hospital_price_cents || null,
        product_data: Object.fromEntries(Object.entries({
          laboratory: entry.epi, market_status: ammpsStatus(entry.status_label), notice_url: entry.rcp_url, ammps_name: entry.name
        }).filter(([, v]) => v))
      })
    }
  }
  return { prices, newProducts, unchanged, ambiguous }
}

// ===================================================================================
// Lignes de bon de livraison → fiche du catalogue
// ===================================================================================

// Abréviations des grossistes → mots du catalogue (formes, conditionnements, publics).
const ABBREVIATIONS = [
  [/\bCPS\b|\bCP\b|\bCOMP\b|\bCPR\b/g, 'COMPRIME'], [/\bGELU(LES?)?\b/g, 'GELULE'], [/\bSACH\b/g, 'SACHET'],
  [/\bSUPPO\b/g, 'SUPPOSITOIRE'], [/\bCR\b/g, 'CREME'], [/\bTB\b/g, 'TUBE'], [/\bFL\b/g, 'FLACON'],
  [/\bSP\b/g, 'SUSPENSION'], [/\bAERO\b/g, 'AEROSOL'], [/\bEFF\b/g, 'EFFERVESCENT'], [/\bDISP\b/g, 'DISPERSIBLE'],
  [/\bENF\b/g, 'ENFANT'], [/\bAD\b/g, 'ADULTE'], [/\bAMP\b/g, 'AMPOULE'], [/\bPDRE?\b/g, 'POUDRE'], [/\bSOL\b/g, 'SOLUTION'],
  [/\bG\.? ?ORL\b/g, 'GOUTTE'], [/\bGTTES?\b/g, 'GOUTTE'], [/\bPOM\b/g, 'POMMADE']
]
// Mots qui distinguent deux présentations d'une même marque.
const QUALIFIERS = ['ADULTE', 'ENFANT', 'NOURRISSON', 'LP', 'SR', 'CHRONO', 'EMULGEL', 'LYOC', 'VITAMINE', 'FORTE', 'PLUS', 'DUO']
const NOISE = /\(CT\)|\bPM\b|\bMM\b|\bBT\b|\bBOITE\b/g

/** Texte normalisé, abréviations développées (« 20COMP » → « 20 COMPRIME », « µG » → « UG »). */
function expand(text) {
  let t = norm(String(text ?? '').replace(/[µμ]/g, 'U').replace(/\^+|\*+/g, ' ')).replace(/(\d)([A-Z]{3,})/g, '$1 $2')
  for (const [re, word] of ABBREVIATIONS) t = t.replace(re, word)
  return t
}

const UNIT_TOKEN = /(\d+(?:\.\d+)?)\s*(?:\/\s*(\d+(?:\.\d+)?)\s*)?(MG|G|UG|UI|MUI|%)(?![A-Z])/g
/**
 * Dosages d'un texte en jetons canoniques : « 1 G » → 1000MG, « 100 µG » → 100UG,
 * « 400/20MG » → 400MG + 20MG (l'unité se reporte sur le nombre nu qui précède).
 */
export function doseTokens(text) {
  const t = expand(text).replace(/,/g, '.').replace(/\bMCG\b/g, 'UG')
  const tokens = []
  for (const m of t.matchAll(UNIT_TOKEN)) {
    for (const n of [m[1], m[2]].filter(Boolean)) {
      tokens.push(m[3] === 'G' ? +(Number(n) * 1000).toFixed(3) + 'MG' : +n + m[3])
    }
  }
  return [...new Set(tokens)]
}

const volumeToken = (n, unit) => +String(n).replace(',', '.') + (unit === 'ML' ? 'ML' : 'G')

/** Éléments comparables d'un libellé de grossiste (« FLAGYL ^^500MG BT 20COMP »). */
export function deliveryLineFeatures(label) {
  const raw = norm(String(label).replace(/\^+|\*+/g, ' '))
  const text = expand(label)
  // La marque = premier mot : la suite (« CP COMP », « AD ») décrit la présentation.
  const brand = normalizeBrand(String(label).split(/\^|\*|\d/)[0]).split(' ').filter(Boolean).slice(0, 1)
  const counts = [
    ...[...raw.matchAll(/\bBT\s*(\d+)/g)].map(m => +m[1]),
    ...[...text.matchAll(/\b(\d+)\s*(?:COMPRIME|GELULE|SACHET|SUPPOSITOIRE|AMPOULE)S?\b/g)].map(m => +m[1]),
    ...[...text.matchAll(/(?:MG|G)\s*\/\s*(\d+)\b(?!\s*(?:MG|G|ML|UG|%))/g)].map(m => +m[1])
  ]
  const volumes = [...text.matchAll(/(\d+(?:[.,]\d+)?)\s*(ML|GR?)\b(?!\s*\/)/g)].map(m => volumeToken(m[1], m[2]))
  const words = new Set(text.replace(NOISE, ' ').split(/\s+/))
  return { brand, doses: doseTokens(label), counts: [...new Set(counts)], volumes, form: formFamily(text), qualifiers: QUALIFIERS.filter(q => words.has(q)), text }
}

function productFeatures(product) {
  const [head, pres = ''] = String(product.name ?? '').split(/ — | - /)
  const presentation = expand(product.presentation || pres)
  const words = new Set(expand(head).split(/[\s/]+/))
  return {
    doses: doseTokens([product.dosage, head].filter(Boolean).join(' ')),
    counts: [...presentation.matchAll(/(\d+)\s*(?:COMPRIME|GELULE|SACHET|SUPPOSITOIRE|AMPOULE|OVULE|DOSE|LYOPHILISAT)/g)].map(m => +m[1]),
    volumes: [...presentation.matchAll(/(\d+(?:[.,]\d+)?)\s*(ML|G)\b/g)].map(m => volumeToken(m[1], m[2])),
    form: formFamily(product.dosage_form, presentation, expand(product.name)),
    qualifiers: QUALIFIERS.filter(q => words.has(q))
  }
}

/** Score d'une fiche pour une ligne (plus haut = plus probable), raisons et contradictions. */
export function scoreCandidate(line, product) {
  const f = line.features || deliveryLineFeatures(line.label)
  const p = productFeatures(product)
  let score = 0
  const reasons = []
  const against = []
  const amounts = f.doses.filter(d => !d.endsWith('%'))
  const percents = f.doses.filter(d => d.endsWith('%'))
  const number = d => d.replace(/[A-Z%]+$/, '')
  if (amounts.length && p.doses.length) {
    const hits = amounts.filter(d => p.doses.includes(d))
    if (hits.length) {
      score += 3 + (hits.length === amounts.length && amounts.length > 1 ? 1 : 0)
      reasons.push('dosage')
    } else if (amounts.some(d => p.doses.some(x => number(x) === number(d)))) {
      reasons.push('unité de dosage différente')
    } else { score -= 3; against.push('dosage différent') }
  }
  if (percents.length && p.doses.some(d => d.endsWith('%'))) {
    if (percents.some(d => p.doses.includes(d))) { score += 2; reasons.push('concentration') } else { score -= 2; against.push('concentration différente') }
  }
  if (f.counts.length && p.counts.length) {
    if (f.counts.some(c => p.counts.includes(c))) { score += 2; reasons.push('boîte') } else { score -= 2; against.push('boîte différente') }
  }
  if (f.volumes.length && p.volumes.length) {
    if (f.volumes.some(v => p.volumes.includes(v))) { score += 2; reasons.push('contenance') } else { score -= 1; against.push('contenance différente') }
  }
  if (f.form && p.form) {
    if (f.form === p.form) { score += 1; reasons.push('forme') } else { score -= 2; against.push('forme différente') }
  }
  // « ENFANT/NOURRISSON » : un seul public, l'un des deux mots suffit.
  const childish = q => q === 'ENFANT' || q === 'NOURRISSON'
  for (const q of p.qualifiers) {
    if (childish(q) && p.qualifiers.filter(childish).length > 1 && f.qualifiers.some(childish)) { if (q === 'ENFANT') { score += 2; reasons.push('enfant') } continue }
    if (f.qualifiers.includes(q)) { score += 2; reasons.push(q.toLowerCase()) } else { score -= 1; against.push(`sans ${q.toLowerCase()}`) }
  }
  for (const q of f.qualifiers) if (!p.qualifiers.includes(q) && q !== 'ADULTE') { score -= 1; against.push(`${q.toLowerCase()} absent`) }
  const ppv = productPpvCents(product)
  if (line.ppv_cents && ppv) {
    const gap = Math.abs(line.ppv_cents - ppv) / line.ppv_cents
    if (gap <= 0.15) { score += 2; reasons.push('prix proche') } else if (gap <= 0.3) score += 1
    else if (gap > 0.45) { score -= 1; against.push('prix très différent') }
  }
  return { score, reasons: [...reasons, ...against], contradictions: against.length }
}

const brandOf = product => normalizeBrand(String(product.name ?? '').split(/ — | - /)[0]).split(' ').filter(Boolean)

/**
 * Fiches candidates pour une ligne de BL, de la plus probable à la moins probable.
 * Les fiches de même nom (doublons du catalogue) sont regroupées : la première est
 * proposée, les autres sont signalées.
 * @param {{ label: string, ppv_cents?: number, supplier_code?: string }} line
 * @param {object[]} products  fiches actives de la pharmacie
 * @param {Map<string,string>} [knownCodes]  code fournisseur → product_id (achats précédents)
 * @returns {{ status: 'matched'|'to_confirm'|'unmatched', via?: string, product_id: string|null, candidates: object[] }}
 */
export function matchDeliveryLine(line, products, knownCodes = new Map()) {
  if (line.supplier_code && knownCodes.has(line.supplier_code)) {
    const product = products.find(p => p.id === knownCodes.get(line.supplier_code))
    if (product) {
      return { status: 'matched', via: 'supplier_code', product_id: product.id, candidates: [{ product_id: product.id, name: product.name, ppv_cents: productPpvCents(product), score: 99, reasons: ['code fournisseur connu'], contradictions: 0, duplicates: [] }] }
    }
  }
  const features = deliveryLineFeatures(line.label)
  if (!features.brand.length) return { status: 'unmatched', product_id: null, candidates: [] }
  const [word] = features.brand
  const sameBrand = products.filter(p => p.active !== false && brandOf(p)[0] === word)
  const groups = new Map()
  for (const p of sameBrand) {
    const key = norm(p.name)
    if (!groups.has(key)) groups.set(key, { product: p, duplicates: [] })
    else groups.get(key).duplicates.push(p.id)
  }
  const candidates = [...groups.values()]
    .map(({ product, duplicates }) => ({ product_id: product.id, name: product.name, ppv_cents: productPpvCents(product), duplicates, ...scoreCandidate({ ...line, features }, product) }))
    .sort((a, b) => b.score - a.score || String(a.name).localeCompare(String(b.name)))
  const [best, second] = candidates
  const sure = Boolean(best) && !best.contradictions && (
    (best.score >= 3 && (!second || best.score - second.score >= 2)) ||
    // Seule présentation de la marque au catalogue, rien ne la contredit, prix proche.
    (!second && best.reasons.includes('prix proche'))
  )
  return {
    status: !best ? 'unmatched' : sure ? 'matched' : 'to_confirm',
    via: 'name',
    product_id: sure ? best.product_id : null,
    candidates: candidates.slice(0, 5)
  }
}
