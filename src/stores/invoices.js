import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import { db } from '../services/database/index.js'
import { useProductsStore } from './products.js'
import { useAuthStore } from './auth.js'
import { usePosSettingsStore } from './posSettings.js'
import { checkDiscount, computeTotals, newInvoiceNumber, planStock } from '../services/pos/posRules.js'
import { deviceCode } from '../services/sync/device.js'
import { uuid } from '../utils/uuid.js'

export function computePaymentSummary({
  totalAmount,
  paidAmount,
  isPassager = false,
  discountAmount = 0
}) {
  const netTotal = Math.max(0, Number(totalAmount) || 0)
  const discount = Number(discountAmount)
  const cents = n => Math.round(n * 100) / 100 // montants au centime (pas de 16,200000000000003)
  const totalDue = cents(Math.max(0, netTotal - discount))
  const safePaid = Number(paidAmount)

  if (Number.isNaN(discount) || discount < 0 || discount > netTotal) {
    return {
      valid: false,
      totalAmount: netTotal,
      paidAmount: safePaid,
      discountAmount: discount,
      remaining: netTotal,
      changeDue: 0,
      status: 'pending',
      error: 'La remise doit etre comprise entre 0 et 100 %.'
    }
  }

  if (Number.isNaN(safePaid) || safePaid < 0) {
    return {
      valid: false,
      totalAmount: totalDue,
      paidAmount: safePaid,
      discountAmount: discount,
      remaining: totalDue,
      changeDue: 0,
      status: 'pending',
      error: 'Le montant payé est invalide.'
    }
  }

  if (isPassager && safePaid < totalDue) {
    return {
      valid: false,
      totalAmount: totalDue,
      paidAmount: safePaid,
      discountAmount: discount,
      remaining: Math.max(0, totalDue - safePaid),
      changeDue: 0,
      status: 'pending',
      error: 'Le paiement complet est requis pour un client passager.'
    }
  }

  const remaining = cents(Math.max(0, totalDue - safePaid))
  const changeDue = cents(Math.max(0, safePaid - totalDue))

  return {
    valid: true,
    totalAmount: totalDue,
    paidAmount: safePaid,
    discountAmount: discount,
    remaining,
    changeDue,
    status: safePaid >= totalDue ? 'paid' : 'pending',
    error: null
  }
}


/** Erreur de caisse traduisible : la vue affiche t('register.errors.' + code, params). */
export class PosError extends Error {
  constructor(code, params = {}, message = code) {
    super(message)
    this.code = code
    this.params = params
  }
}

// Messages des RPC Supabase « pos_xxx: texte » → code de traduction.
const RPC_CODES = {
  pos_forbidden: 'forbidden', pos_empty: 'empty', pos_client: 'client', pos_quantity: 'quantity',
  pos_product: 'product', pos_stock: 'stock', pos_discount: 'discountRange',
  pos_discount_forbidden: 'discountNotAllowed', pos_discount_ceiling: 'discountTooHigh',
  pos_payment: 'payment', pos_cancelled: 'cancelled', pos_reason: 'reason'
}
export function toPosError(error) {
  const m = /^(pos_[a-z_]+):\s*([\s\S]*)$/.exec(error?.message || '')
  if (!m || !RPC_CODES[m[1]]) return error
  const params = { detail: m[2] }
  // « stock insuffisant pour X (N disponible(s), M demandé(s)) » → paramètres du message traduit.
  const stock = /pour (.+) \((\d+) disponible\(s\), (\d+) demand/.exec(m[2])
  if (stock) Object.assign(params, { product_name: stock[1], available: Number(stock[2]), requested: Number(stock[3]) })
  return new PosError(RPC_CODES[m[1]], params, m[2])
}

const isSupabase = () => db.constructor.name === 'SupabaseAdapter'
const round2 = n => Math.round(n * 100) / 100

function auditOp(entity, entityId, action, oldValues, newValues, reason, by, at) {
  return {
    type: 'create', resource: 'audit_log', data: {
      entity, entity_id: entityId, action,
      old_values: oldValues ? JSON.stringify(oldValues) : null,
      new_values: newValues ? JSON.stringify(newValues) : null,
      reason, performed_by: by, performed_at: at
    }
  }
}

export const useInvoicesStore = defineStore('invoices', () => {
  const items = ref([])
  const current = ref(null) // ticket en cours
  const loading = ref(false)

  const currentTotal = computed(() =>
    round2((current.value?.lines || []).reduce((s, l) => s + l.total_price, 0))
  )
  const currentDiscount = computed(() => Number(current.value?.discount_amount || 0))
  const currentAmountDue = computed(() => Math.max(0, currentTotal.value - currentDiscount.value))
  const currentCount = computed(() => (current.value?.lines || []).reduce((s, l) => s + Number(l.quantity), 0))

  function newDraft() {
    current.value = {
      invoice_number: newInvoiceNumber(new Date(), Math.random, db.isSynced ? deviceCode() : null),
      client_id: null,
      customer_name: '',
      lines: [],
      discount_amount: 0,
      payment_method: 'cash',
      status: 'pending'
    }
  }

  async function unitPriceFor(product, clientId) {
    if (!clientId) return Number(product.price)
    const clientPrice = await db.findOne('client_product_prices', { client_id: clientId, product_id: product.id }).catch(() => null)
    if (clientPrice?.price != null) return Number(clientPrice.price)
    const client = await db.findById('clients', clientId)
    return round2(Number(product.price) * (1 - Number(client?.discount_percent || 0) / 100))
  }

  /** Ajoute un produit au ticket (scan, recherche ou tuile). Les références sans code-barres sont acceptées. */
  async function addProduct(product, quantity = 1) {
    if (!product) throw new PosError('product')
    if (!(Number(product.price) > 0)) throw new PosError('noPrice', { name: product.name })
    if (!current.value) newDraft()
    const existing = current.value.lines.find(l => l.product_id === product.id)
    if (existing) {
      existing.quantity += quantity
      existing.total_price = round2(existing.quantity * existing.unit_price)
      return existing
    }
    const unitPrice = await unitPriceFor(product, current.value.client_id)
    const line = {
      product_id: product.id,
      product_name: product.name,
      product_barcode: product.barcode || null,
      quantity,
      unit_price: unitPrice,
      total_price: round2(unitPrice * quantity)
    }
    current.value.lines.push(line)
    return line
  }

  async function addProductByBarcode(barcode) {
    const code = String(barcode || '').trim()
    const product = code ? await useProductsStore().findByBarcode(code) : null
    if (!product) throw new PosError('barcode', { code })
    await addProduct(product)
    return product
  }

  function updateLine(index, changes) {
    const line = current.value.lines[index]
    if (changes.quantity != null) line.quantity = Math.max(1, Math.floor(Number(changes.quantity)) || 1)
    line.total_price = round2(line.quantity * line.unit_price)
  }

  function removeLine(index) {
    current.value.lines.splice(index, 1)
  }

  async function applyClientPricing(clientId) {
    if (!current.value) newDraft()
    current.value.client_id = clientId || null
    for (const line of current.value.lines) {
      const product = await db.findById('products', line.product_id)
      if (!product) continue
      line.unit_price = await unitPriceFor(product, clientId)
      line.total_price = round2(line.quantity * line.unit_price)
    }
  }

  /**
   * Encaisse le ticket. Droits et remise selon les réglages de la pharmacie ;
   * stock décrémenté seulement s'il est connu, vente bloquée si le stock connu manque.
   */
  async function validate(payment) {
    if (!current.value?.lines.length) throw new PosError('empty')
    const posSettings = usePosSettingsStore()
    if (!posSettings.loaded) await posSettings.load()
    if (!posSettings.can('sell')) throw new PosError('forbidden')

    const auth = useAuthStore()
    const productsStore = useProductsStore()
    const discount = round2(Number(payment?.discount_amount ?? current.value.discount_amount ?? 0))
    const method = payment?.payment_method || current.value.payment_method || 'cash'
    const paid = Number(payment?.paid_amount ?? 0)
    const { subtotal } = computeTotals(current.value.lines, discount)

    const discountError = checkDiscount({ discount, subtotal, role: posSettings.role, settings: posSettings.settings })
    if (discountError) throw new PosError(discountError, { max: posSettings.settings.max_discount_percent })

    const clientId = current.value.client_id || null
    const client = clientId ? await db.findById('clients', clientId) : null
    const isPassager = !client || client.name?.toLowerCase() === 'passager'
    const summary = computePaymentSummary({ totalAmount: subtotal, paidAmount: paid, isPassager, discountAmount: discount })
    if (!summary.valid) throw new PosError(isPassager && paid < subtotal - discount ? 'walkInPaysAll' : 'payment', {}, summary.error)

    loading.value = true
    try {
      if (isSupabase()) {
        let invoice
        try {
          invoice = await db.rpc('create_invoice_transaction', {
            p_invoice_number: current.value.invoice_number,
            p_client_id: clientId,
            p_customer_name: current.value.customer_name || null,
            p_lines: current.value.lines.map(line => ({ product_id: line.product_id, quantity: Number(line.quantity) })),
            p_discount_amount: discount,
            p_payment_amount: Math.min(paid, summary.totalAmount),
            p_payment_method: method,
            p_payment_reference: payment?.payment_reference || null
          })
        } catch (e) { throw toPosError(e) }
        await productsStore.fetchAll()
        current.value = null
        return { ...(Array.isArray(invoice) ? invoice[0] : invoice), change_due: summary.changeDue, paid_given: paid }
      }

      // Local : contrôle du stock sur un instantané, puis écriture atomique (tout ou rien).
      const snapshots = new Map()
      for (const line of current.value.lines) {
        const p = await db.findById('products', line.product_id)
        if (!p) throw new PosError('product', { name: line.product_name })
        snapshots.set(p.id, p)
      }
      const { moves, errors } = planStock(current.value.lines, snapshots)
      if (errors.length) throw new PosError('stock', errors[0])
      const tracked = new Set(moves.map(m => m.product_id))

      const invoiceId = uuid()
      const now = new Date().toISOString()
      const recorded = Math.min(paid, summary.totalAmount) // la monnaie rendue n'est pas un encaissement
      const ops = [{
        type: 'create', resource: 'invoices', data: {
          id: invoiceId,
          invoice_number: current.value.invoice_number,
          agent_id: auth.user.id,
          client_id: clientId,
          customer_name: current.value.customer_name || client?.name || null,
          subtotal_amount: subtotal,
          discount_amount: discount,
          total_amount: summary.totalAmount,
          paid_amount: recorded,
          payment_method: method,
          status: recorded >= summary.totalAmount ? 'paid' : 'pending'
        }
      }]
      for (const line of current.value.lines) {
        ops.push({
          type: 'create', resource: 'invoice_items', data: {
            invoice_id: invoiceId,
            product_id: line.product_id,
            product_name: line.product_name,
            product_barcode: line.product_barcode,
            quantity: Number(line.quantity),
            unit_price: line.unit_price,
            total_price: line.total_price,
            stock_tracked: tracked.has(line.product_id) ? 1 : 0
          }
        })
      }
      if (recorded > 0) {
        ops.push({
          type: 'create', resource: 'payments', data: {
            invoice_id: invoiceId, recorded_by: auth.user.id, amount: recorded, method,
            payment_reference: payment?.payment_reference || null, paid_at: now
          }
        })
      }
      for (const move of moves) {
        ops.push({ type: 'update', resource: 'products', id: move.product_id, data: { stock: Number(snapshots.get(move.product_id).stock) - move.quantity } })
        ops.push({
          type: 'create', resource: 'stock_adjustments', data: {
            product_id: move.product_id, invoice_id: invoiceId, changed_by: auth.user.id, quantity_delta: -move.quantity, reason: 'sale'
          }
        })
      }
      ops.push(auditOp('invoice', invoiceId, 'create', null, { total_amount: summary.totalAmount, lines: current.value.lines.length }, null, auth.user.id, now))
      const [invoice] = await db.transaction(ops)

      await productsStore.fetchAll()
      current.value = null
      return { ...invoice, change_due: summary.changeDue, paid_given: paid }
    } finally {
      loading.value = false
    }
  }

  /** Annule une facture (motif obligatoire) ; le stock suivi revient en « retour ». Jamais de suppression. */
  async function cancelInvoice(id, reason) {
    const why = String(reason || '').trim()
    if (!why) throw new PosError('reason')
    const posSettings = usePosSettingsStore()
    if (!posSettings.loaded) await posSettings.load()
    if (!posSettings.can('cancel')) throw new PosError('forbidden')

    if (isSupabase()) {
      try { await db.rpc('cancel_invoice', { p_invoice_id: id, p_reason: why }) } catch (e) { throw toPosError(e) }
    } else {
      const auth = useAuthStore()
      const invoice = await db.findById('invoices', id)
      if (!invoice) throw new PosError('notFound')
      if (invoice.status === 'cancelled') throw new PosError('cancelled')
      const now = new Date().toISOString()
      const lines = await db.find('invoice_items', { where: { invoice_id: id } })
      const ops = [{ type: 'update', resource: 'invoices', id, data: { status: 'cancelled', cancel_reason: why, cancelled_at: now, cancelled_by: auth.user.id } }]
      for (const line of lines) {
        const back = Number(line.quantity) - Number(line.returned_quantity || 0)
        if (!Number(line.stock_tracked) || !line.product_id || back <= 0) continue
        const product = await db.findById('products', line.product_id)
        if (product?.stock == null) continue
        ops.push({ type: 'update', resource: 'products', id: line.product_id, data: { stock: Number(product.stock) + back } })
        ops.push({ type: 'create', resource: 'stock_adjustments', data: { product_id: line.product_id, invoice_id: id, changed_by: auth.user.id, quantity_delta: back, reason: 'return' } })
      }
      ops.push(auditOp('invoice', id, 'cancel', { status: invoice.status }, { status: 'cancelled' }, why, auth.user.id, now))
      await db.transaction(ops)
    }
    await useProductsStore().fetchAll()
    const fresh = await fetchWithItems(id)
    const index = items.value.findIndex(invoice => invoice.id === id)
    if (index !== -1) items.value[index] = { ...items.value[index], ...fresh }
    return fresh
  }

  async function fetchAll() {
    loading.value = true
    try {
      const invoices = await db.find('invoices', { orderBy: { field: 'created_at', ascending: false } })
      items.value = await Promise.all(invoices.map(withAgent))
    } finally { loading.value = false }
  }

  async function withAgent(invoice) {
    if (!invoice?.agent_id) return { ...invoice, agent_name: null }
    const agent = await db.findById('profiles', invoice.agent_id).catch(() => null)
    return { ...invoice, agent_name: agent?.full_name || agent?.fullName || agent?.email || null }
  }

  async function fetchWithItems(id) {
    const invoice = await db.findById('invoices', id)
    if (!invoice) return null
    const lines = await db.find('invoice_items', { where: { invoice_id: id } })
    const payments = await db.find('payments', {
      where: { invoice_id: id },
      orderBy: { field: 'paid_at', ascending: false }
    })
    return { ...(await withAgent(invoice)), items: lines, payments }
  }

  // Retour d'articles : remet le stock s'il est connu et suivi, ne touche pas aux montants (pas d'avoir).
  async function returnItems(invoiceId, returns) {
    if (!returns?.length) throw new Error('Aucun article à retourner')
    const productsStore = useProductsStore()
    const auth = useAuthStore()

    for (const { itemId, productId, quantity } of returns) {
      const qty = Number(quantity)
      if (!qty || qty <= 0) continue

      const item = await db.findById('invoice_items', itemId)
      if (!item) throw new Error('Ligne de facture introuvable')
      const alreadyReturned = Number(item.returned_quantity || 0)
      const maxReturnable = Number(item.quantity) - alreadyReturned
      if (qty > maxReturnable) {
        throw new Error(`Quantité de retour invalide pour « ${item.product_name} » (max ${maxReturnable})`)
      }

      await db.update('invoice_items', itemId, { returned_quantity: alreadyReturned + qty })

      const product = await db.findById('products', productId)
      // Un stock inconnu reste inconnu : on n'invente pas de quantité.
      if (product && product.stock != null && Number(item.stock_tracked)) {
        await db.update('products', productId, { stock: Number(product.stock) + qty }, { throwIfMissing: false })
        await productsStore.logStockAdjustment({ productId, delta: qty, reason: 'return', invoiceId, changedBy: auth.user?.id })
      }
    }

    await productsStore.fetchAll()
    return await fetchWithItems(invoiceId)
  }

  return {
    items, current, loading, currentTotal, currentDiscount, currentAmountDue, currentCount,
    newDraft, addProduct, addProductByBarcode, applyClientPricing, updateLine, removeLine,
    validate, cancelInvoice, fetchAll, fetchWithItems, returnItems
  }
})
