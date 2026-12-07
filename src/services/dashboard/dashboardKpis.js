// Indicateurs du tableau de bord, calculés à partir des seules données enregistrées.
// Fonctions pures (testables sans base) : aucune quantité ni date n'est déduite ou inventée.
//   * Caisse : un ticket compte s'il n'est pas annulé ; son montant est total_amount
//     (un retour d'articles ne modifie pas les montants : pas d'avoir).
//   * Journal : montant « enregistré » = somme des prix saisis, ce n'est pas un volume vendu.
//   * Catalogue : ce qui reste à compléter sur les fiches.
import { localIsoDay } from '../sales/salesEntries.js'
import { isLowStock } from '../../stores/products.js'

export const PAYMENT_METHODS = ['cash', 'card', 'cheque', 'transfer', 'credit']
const DAY_MS = 86400000

/** Montant en DH (nombre ou texte NUMERIC) → centimes entiers. */
export function toCents(amount) {
  const value = Number(amount)
  return Number.isFinite(value) ? Math.round(value * 100) : 0
}

/**
 * Jour local (AAAA-MM-JJ) d'un horodatage. « AAAA-MM-JJ HH:MM:SS » sans fuseau
 * (datetime('now') de SQLite) est lu en UTC, comme SQLite l'écrit.
 */
export function eventDay(timestamp) {
  if (!timestamp) return null
  let text = String(timestamp)
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(text)) text = `${text.replace(' ', 'T')}Z`
  const date = new Date(text)
  return Number.isNaN(date.getTime()) ? null : localIsoDay(date)
}

/** Les `count` derniers jours locaux, du plus ancien à aujourd'hui. */
export function lastDays(now = new Date(), count = 7) {
  const days = []
  for (let i = count - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i, 12)
    days.push(localIsoDay(d))
  }
  return days
}

/** Variation en % (arrondie) ; null quand la base est nulle (pas de pourcentage inventé). */
export function percentChange(current, previous) {
  if (!previous) return null
  return Math.round(((current - previous) / previous) * 100)
}

/**
 * Indicateurs de caisse.
 * @param {{ invoices: object[], items?: object[], now?: Date, topLimit?: number }} input
 */
export function salesKpis({ invoices = [], items = [], now = new Date(), topLimit = 5 }) {
  const today = localIsoDay(now)
  const yesterday = localIsoDay(new Date(now.getTime() - DAY_MS))
  const monthPrefix = today.slice(0, 7)
  const week = lastDays(now, 7).map(day => ({ day, tickets: 0, revenueCents: 0 }))
  const weekIndex = new Map(week.map((entry, index) => [entry.day, index]))
  const bucket = () => ({ tickets: 0, revenueCents: 0, discountCents: 0 })
  const result = {
    today: bucket(),
    yesterday: bucket(),
    month: { ...bucket(), cancelled: 0, cancelledCents: 0, returnedUnits: 0 },
    week,
    paymentsToday: Object.fromEntries(PAYMENT_METHODS.map(method => [method, 0])),
    outstanding: { count: 0, cents: 0 },
    topProducts: []
  }
  const monthInvoiceIds = new Set()

  for (const invoice of invoices) {
    const day = eventDay(invoice.created_at)
    if (!day) continue
    const total = toCents(invoice.total_amount)
    if (invoice.status === 'cancelled') {
      const cancelDay = eventDay(invoice.cancelled_at) || day
      if (cancelDay.startsWith(monthPrefix)) {
        result.month.cancelled += 1
        result.month.cancelledCents += total
      }
      continue
    }
    const add = target => {
      target.tickets += 1
      target.revenueCents += total
      target.discountCents += toCents(invoice.discount_amount)
    }
    if (day === today) {
      add(result.today)
      const method = PAYMENT_METHODS.includes(invoice.payment_method) ? invoice.payment_method : 'cash'
      result.paymentsToday[method] += total
    }
    if (day === yesterday) add(result.yesterday)
    if (day.startsWith(monthPrefix)) { add(result.month); monthInvoiceIds.add(invoice.id) }
    if (weekIndex.has(day)) {
      const entry = week[weekIndex.get(day)]
      entry.tickets += 1
      entry.revenueCents += total
    }
    // Reste à encaisser (vente à crédit ou paiement partiel), quelle que soit la date.
    const due = total - toCents(invoice.paid_amount)
    if (due > 0) {
      result.outstanding.count += 1
      result.outstanding.cents += due
    }
  }

  result.today.avgBasketCents = result.today.tickets ? Math.round(result.today.revenueCents / result.today.tickets) : 0
  result.month.avgBasketCents = result.month.tickets ? Math.round(result.month.revenueCents / result.month.tickets) : 0
  result.today.change = percentChange(result.today.revenueCents, result.yesterday.revenueCents)

  const products = new Map()
  for (const item of items) {
    if (!monthInvoiceIds.has(item.invoice_id)) continue
    const returned = Number(item.returned_quantity) || 0
    result.month.returnedUnits += returned
    const key = item.product_id || `name:${item.product_name}`
    const entry = products.get(key) || { productId: item.product_id || null, name: item.product_name, units: 0, revenueCents: 0 }
    entry.units += Math.max(0, (Number(item.quantity) || 0) - returned)
    entry.revenueCents += toCents(item.total_price)
    products.set(key, entry)
  }
  result.topProducts = [...products.values()]
    .sort((a, b) => b.revenueCents - a.revenueCents || b.units - a.units || String(a.name).localeCompare(String(b.name)))
    .slice(0, topLimit)

  return result
}

/** Indicateurs du journal des ventes (lignes actives seulement). */
export function journalKpis(entries = [], now = new Date()) {
  const today = localIsoDay(now)
  const monthPrefix = today.slice(0, 7)
  const result = { todayLines: 0, todayAmount: 0, monthLines: 0, monthAmount: 0, unlinked: 0, undated: 0, approximate: 0, unknownQuantity: 0, total: 0 }
  for (const entry of entries) {
    if (entry.status !== 'active') continue
    result.total += 1
    const price = Number.isInteger(entry.price_cents) ? entry.price_cents : 0
    // « Aujourd'hui » = lignes saisies aujourd'hui (date de saisie), quelle que soit la date de vente.
    if (entry.entered_at && eventDay(entry.entered_at) === today) {
      result.todayLines += 1
      result.todayAmount += price
    }
    // « Ce mois » = date de vente connue (exacte ou approximative) dans le mois courant.
    if (entry.sale_date && entry.sale_date.startsWith(monthPrefix)) {
      result.monthLines += 1
      result.monthAmount += price
    }
    if (!entry.product_id) result.unlinked += 1
    if (!entry.sale_date) result.undated += 1
    else if (entry.sale_date_precision === 'approximative') result.approximate += 1
    if (entry.quantity == null) result.unknownQuantity += 1
  }
  return result
}

/** Ce qui reste à compléter dans le catalogue. */
export function catalogKpis(products = []) {
  const result = { total: 0, missingBarcode: 0, missingPrice: 0, missingCategory: 0, unknownStock: 0, negativeStock: 0, lowStock: 0, oldReferencePrice: 0 }
  for (const product of products) {
    if (product.active === false || product.active === 0) continue
    result.total += 1
    if (!String(product.barcode || '').trim()) result.missingBarcode += 1
    if (!(Number(product.price) > 0)) result.missingPrice += 1
    if (!product.category_id) result.missingCategory += 1
    if (product.stock === null || product.stock === undefined) result.unknownStock += 1
    else if (Number(product.stock) < 0) result.negativeStock += 1
    if (isLowStock(product) && Number(product.stock) >= 0) result.lowStock += 1
    if (product.source === 'cnops-2014') result.oldReferencePrice += 1
  }
  return result
}
