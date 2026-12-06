/**
 * Montants en centimes de dirham (entiers).
 *
 * Toute nouvelle donnée monétaire est stockée en centimes pour éviter les erreurs
 * d'arrondi des flottants. Les conversions passent exclusivement par ce module.
 */
import { APP_CONFIG } from '../config/index.js'

/** Espace insécable (typographie française : « 12,50 DH » ne se coupe pas). */
export const NBSP = String.fromCharCode(160)

/**
 * Analyse une saisie de prix (« 12,50 », « 12.5 », « 1 250,00 », « 12 DH ») en centimes.
 * Retourne `null` si la saisie est vide, invalide, négative, ou comporte plus de deux
 * décimales (pas d'arrondi silencieux).
 * @param {string|number|null|undefined} input
 * @returns {number|null}
 */
export function parsePriceToCents(input) {
  if (input === null || input === undefined) return null
  if (typeof input === 'number') {
    if (!Number.isFinite(input) || input < 0) return null
    const cents = Math.round(input * 100)
    // Refuse plus de deux décimales (ex. 1.234)
    if (Math.abs(cents - input * 100) > 1e-6) return null
    return cents
  }
  let text = String(input)
    .trim()
    .replace(/(dh|mad|درهم)\.?$/i, '')
    .replace(/\s/g, '') // \s couvre aussi les espaces insécables
  if (!text) return null
  // Chiffres arabes-indiens → latins
  text = text.replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x0660))
  text = text.replace(/٫/g, ',')
  if (!/^\d+([.,]\d{1,2})?$/.test(text)) return null
  const [whole, fraction = ''] = text.split(/[.,]/)
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'))
}

/** Prix valide pour le journal : entier strictement positif. */
export function isValidPriceCents(cents) {
  return Number.isInteger(cents) && cents > 0
}

/** Convertit des centimes en dirhams (nombre décimal, pour l'affichage ou l'export). */
export function centsToAmount(cents) {
  if (cents === null || cents === undefined || cents === '') return null
  return Number(cents) / 100
}

/** Convertit un montant décimal hérité (ex. `products.price`) en centimes. */
export function amountToCents(amount) {
  if (amount === null || amount === undefined || amount === '') return null
  const value = Number(amount)
  if (!Number.isFinite(value)) return null
  return Math.round(value * 100)
}

/** Nombre au format français à deux décimales, sans symbole (« 1 250,50 »). */
export function formatAmountNumber(amount) {
  return new Intl.NumberFormat(APP_CONFIG.numberLocale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  }).format(Number(amount) || 0)
}

/** Formate des centimes : 1250 → « 12,50 DH ». */
export function formatCents(cents) {
  return `${formatAmountNumber((Number(cents) || 0) / 100)}${NBSP}${APP_CONFIG.currencySymbol}`
}

/** Somme sûre de centimes (ignore null/undefined). */
export function sumCents(values) {
  return values.reduce((total, value) => total + (Number.isInteger(value) ? value : 0), 0)
}
