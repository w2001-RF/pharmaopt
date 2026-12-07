/**
 * Lecture caméra des codes de boîtes de médicaments.
 *
 * Les boîtes portent un EAN-13 (barres) et souvent un DataMatrix GS1. Le DataMatrix
 * renvoie « (01) GTIN-14 + lot + péremption… » : on en garde le GTIN, ramené à
 * l'EAN-13 quand il commence par 0, pour retrouver la même fiche que les barres.
 */

const GS = String.fromCharCode(29)

/** Chiffre de contrôle GS1 (EAN-8, UPC-A, EAN-13, GTIN-14) valide ? */
export function hasValidGs1CheckDigit(digits) {
  if (!/^\d{8}$|^\d{12,14}$/.test(digits)) return false
  const body = digits.slice(0, -1)
  let sum = 0
  for (let i = 0; i < body.length; i++) {
    const n = Number(body[body.length - 1 - i])
    sum += i % 2 === 0 ? n * 3 : n
  }
  return (10 - (sum % 10)) % 10 === Number(digits.at(-1))
}

/** GTIN d'une chaîne GS1 (DataMatrix / GS1-128), ou null. */
export function gtinFromGs1(raw) {
  let text = String(raw || '').replace(/^\]([dCQe])\d/, '') // identifiant de symbologie (]d2, ]C1…)
  text = text.replace(/[()]/g, '')
  if (!text.startsWith('01')) return null
  const gtin = text.slice(2, 16)
  if (!/^\d{14}$/.test(gtin)) return null
  // Après le GTIN : un autre identifiant d'application ou un séparateur GS, ou rien.
  const rest = text.slice(16)
  if (rest && !/^(\d{2}|\x1d)/.test(rest)) return null
  return gtin
}

/** Code tel qu'on le cherche dans le catalogue (code-barres de la fiche). */
export function normalizeScannedCode(raw) {
  const text = String(raw ?? '').trim()
  if (!text) return ''
  const gtin = gtinFromGs1(text)
  if (gtin) return gtin.startsWith('0') && hasValidGs1CheckDigit(gtin) ? gtin.slice(1) : gtin
  return text.replace(/[\s\x00-\x1f]+/g, '')
}
