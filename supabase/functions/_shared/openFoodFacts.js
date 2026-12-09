/**
 * Recherche d'un code-barres dans Open Food Facts (base ouverte, licence ODbL),
 * édition marocaine : https://ma.openfoodfacts.org/mountaj/<code>.
 * Utile pour la parapharmacie (laits infantiles, hygiène…) ; les médicaments y sont rares.
 * Le résultat est une PROPOSITION de fiche : sans prix (la base n'en donne pas), stock
 * inconnu, à valider par un titulaire ou un responsable.
 */
export const OFF_SOURCE = {
  id: 'openfoodfacts',
  title: 'Open Food Facts (Maroc)',
  license: 'ODbL 1.0',
  pageUrl: code => `https://ma.openfoodfacts.org/mountaj/${encodeURIComponent(code)}`,
  apiUrl: code => `https://ma.openfoodfacts.org/api/v2/product/${encodeURIComponent(code)}.json?fields=code,product_name,product_name_fr,product_name_ar,generic_name_fr,brands,quantity,categories,image_front_url`
}

/** Code-barres EAN-8, EAN-13, UPC-A ou GTIN-14 avec une clé de contrôle valide. */
export function isValidBarcode(code) {
  const digits = String(code ?? '').trim()
  if (!/^(\d{8}|\d{12,14})$/.test(digits)) return false
  const body = digits.slice(0, -1).split('').reverse().map(Number)
  const sum = body.reduce((s, d, i) => s + d * (i % 2 === 0 ? 3 : 1), 0)
  return (10 - (sum % 10)) % 10 === Number(digits.at(-1))
}

/**
 * Réponse de l'API → fiche proposée, ou null si le produit est inconnu de la base.
 * @param {string} code
 * @param {{ status?: number, product?: object }} payload
 */
export function offProductToProposal(code, payload) {
  const p = payload?.status === 1 ? payload.product : null
  if (!p) return null
  const title = [p.product_name_fr || p.product_name || p.generic_name_fr, p.quantity].filter(Boolean).join(' — ').trim()
  if (!title) return null
  const brand = String(p.brands || '').split(',')[0].trim()
  const name = brand && !title.toUpperCase().includes(brand.toUpperCase()) ? `${brand} ${title}` : title
  const pageUrl = OFF_SOURCE.pageUrl(code)
  return {
    kind: 'new_product',
    source: OFF_SOURCE.id,
    source_ref: `off:${code}`,
    product_data: Object.fromEntries(Object.entries({
      name: name.toUpperCase(),
      barcode: code,
      laboratory: brand || null,
      presentation: p.quantity || null,
      image_url: /^https:\/\//.test(p.image_front_url || '') ? p.image_front_url : null,
      description: `Fiche reprise d'Open Food Facts (ODbL) : ${pageUrl}`,
      source: OFF_SOURCE.id,
      source_ref: `off:${code}`
    }).filter(([, v]) => v !== null && v !== '')),
    page_url: pageUrl
  }
}
