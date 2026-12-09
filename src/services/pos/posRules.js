/**
 * Règles de la caisse (POS), indépendantes de la base : droits, remise, stock.
 *
 * Décisions (voir docs/architecture.md, « Caisse ») :
 *   - les droits sont réglés par pharmacie (pos_settings) : quels rôles peuvent vendre,
 *     faire une remise, annuler ;
 *   - une vente ne décrémente le stock QUE s'il est connu ; un stock inconnu (null)
 *     reste inconnu, et un stock connu insuffisant bloque la vente (pas de négatif muet).
 */

export const POS_ROLES = ['owner', 'manager', 'cashier', 'stock_manager', 'accountant', 'viewer']
export const POS_ACTIONS = ['sell', 'discount', 'cancel']

export const DEFAULT_POS_SETTINGS = Object.freeze({
  sell_roles: ['owner', 'manager', 'cashier'],
  discount_roles: ['owner', 'manager'],
  cancel_roles: ['owner', 'manager'],
  max_discount_percent: 10,
  receipt_header: '',
  receipt_footer: ''
})

/** Rôle effectif : rôle d'adhésion (Supabase) ou rôle local (manager → owner, agent → cashier). */
export function effectivePosRole({ membershipRole, profileRole }) {
  if (membershipRole && POS_ROLES.includes(membershipRole)) return membershipRole
  if (profileRole === 'manager') return 'owner'
  if (profileRole === 'agent') return 'cashier'
  return null
}

export function normalizePosSettings(raw) {
  const s = { ...DEFAULT_POS_SETTINGS, ...(raw || {}) }
  const roles = value => {
    const list = Array.isArray(value) ? value : typeof value === 'string' ? safeJson(value) : []
    return [...new Set(list.filter(r => POS_ROLES.includes(r)))]
  }
  const pct = Number(s.max_discount_percent)
  return {
    ...s,
    sell_roles: roles(s.sell_roles),
    discount_roles: roles(s.discount_roles),
    cancel_roles: roles(s.cancel_roles),
    max_discount_percent: Number.isFinite(pct) ? Math.min(100, Math.max(0, Math.round(pct))) : 0
  }
}

function safeJson(value) {
  try { const v = JSON.parse(value); return Array.isArray(v) ? v : [] } catch { return [] }
}

/** Le titulaire garde toujours tous les droits : il ne peut pas s'enfermer dehors. */
export function canPos(action, role, settings) {
  if (!role) return false
  if (role === 'owner') return true
  const s = normalizePosSettings(settings)
  return s[`${action}_roles`]?.includes(role) ?? false
}

const round2 = n => Math.round(n * 100) / 100

/** Totaux d'une facture (montants en DH, 2 décimales). */
export function computeTotals(lines, discountAmount = 0) {
  const subtotal = round2(lines.reduce((sum, l) => sum + Number(l.quantity) * Number(l.unit_price), 0))
  const discount = round2(Math.max(0, Number(discountAmount) || 0))
  return { subtotal, discount, total: round2(Math.max(0, subtotal - discount)) }
}

/**
 * Vérifie une remise : droit + plafond (% du sous-total).
 * @returns {string|null} clé d'erreur i18n `pos.errors.*`
 */
export function checkDiscount({ discount, subtotal, role, settings }) {
  if (!discount) return null
  if (discount < 0 || discount > subtotal) return 'discountRange'
  if (!canPos('discount', role, settings)) return 'discountNotAllowed'
  const s = normalizePosSettings(settings)
  if (role !== 'owner' && subtotal > 0 && (discount / subtotal) * 100 > s.max_discount_percent + 1e-9) return 'discountTooHigh'
  return null
}

/**
 * Décision de stock pour chaque ligne (quantités cumulées par produit).
 * @param {{ product_id, product_name, quantity }[]} lines
 * @param {Map<string, { stock: number|null }>} products
 * @returns {{ moves: { product_id, quantity }[], errors: { product_name, available, requested }[] }}
 *   moves = sorties à enregistrer (produits au stock connu uniquement)
 */
export function planStock(lines, products) {
  const wanted = new Map()
  for (const l of lines) {
    if (!l.product_id) continue
    const w = wanted.get(l.product_id) || { quantity: 0, product_name: l.product_name }
    w.quantity += Number(l.quantity)
    wanted.set(l.product_id, w)
  }
  const moves = []
  const errors = []
  for (const [productId, w] of wanted) {
    const stock = products.get(productId)?.stock
    if (stock === null || stock === undefined) continue // inconnu : on ne touche pas
    if (stock < w.quantity) errors.push({ product_name: w.product_name, available: stock, requested: w.quantity })
    else moves.push({ product_id: productId, quantity: w.quantity })
  }
  return { moves, errors }
}

/**
 * Numéro de facture lisible et trié : F-AAAAMMJJ-HHMMSS-xxx, ou F-AAAAMMJJ-HHMMSS-POSTE-xxx
 * avec le code du poste : deux postes hors ligne ne peuvent pas produire le même numéro.
 */
export function newInvoiceNumber(date = new Date(), random = Math.random, device = null) {
  const p = (n, l = 2) => String(n).padStart(l, '0')
  const stamp = `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`
  return `F-${stamp}-${device ? `${device}-` : ''}${p(Math.floor(random() * 1000), 3)}`
}
