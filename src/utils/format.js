import { APP_CONFIG } from '../config/index.js'
import { formatAmountNumber, NBSP } from './money.js'

/**
 * Formate un montant décimal (ex. 12.5) dans la devise demandée.
 * MAD s'affiche « 12,50 DH » ; les autres devises utilisent Intl.
 * Le paramètre `currency` est respecté (il était ignoré dans School Store).
 */
export function formatMoney(amount, currency = APP_CONFIG.currency) {
  const value = Number(amount) || 0
  if (currency === 'MAD') return `${formatAmountNumber(value)}${NBSP}${APP_CONFIG.currencySymbol}`
  return new Intl.NumberFormat(APP_CONFIG.numberLocale, { style: 'currency', currency }).format(value)
}

export function formatDate(iso) {
  if (!iso) return ''
  return new Date(iso).toLocaleString(APP_CONFIG.numberLocale, { dateStyle: 'short', timeStyle: 'short' })
}

/** Date seule (AAAA-MM-JJ → « 06/12/2026 »), sans décalage de fuseau. */
export function formatDay(isoDate) {
  if (!isoDate) return ''
  const [y, m, d] = String(isoDate).slice(0, 10).split('-')
  if (!y || !m || !d) return String(isoDate)
  return `${d}/${m}/${y}`
}

export function remainingAmount(invoice) {
  if (!invoice) return 0
  return Number(invoice.remaining_amount ?? Math.max(0, Number(invoice.total_amount || 0) - Number(invoice.paid_amount || 0)))
}
