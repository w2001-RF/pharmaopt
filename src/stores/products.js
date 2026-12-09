import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import { db } from '../services/database/index.js'
import { useAuthStore } from './auth.js'
import { APP_CONFIG } from '../config/index.js'
import { forgetFullImage, productListSelect } from '../services/catalog/productImage.js'

export function isLowStock(product) {
  const threshold = product?.low_stock_threshold ?? APP_CONFIG.lowStockThreshold
  // Stock inconnu (NULL, ex. référence importée non encore inventoriée) : pas d'alerte.
  if (product?.stock === null || product?.stock === undefined) return false
  return Number(product.stock) < Number(threshold)
}

/** Violation d'unicité (Postgres 23505, ou SQLite « UNIQUE constraint failed »). */
export function isDuplicateKeyError(e) {
  return e?.code === '23505' || /duplicate key|UNIQUE constraint failed/i.test(e?.message || '')
}

/** has_image est calculée par le serveur : elle ne s'écrit jamais. */
function writable(data) {
  if (!data || !('has_image' in data)) return data
  const { has_image: _computed, ...rest } = data
  return rest
}

export const useProductsStore = defineStore('products', () => {
  const items = ref([])
  const loading = ref(false)
  const error = ref(null)

  const lowStockItems = computed(() => items.value.filter(isLowStock))

  async function fetchAll(options = {}) {
    loading.value = true
    try {
      // Sans la photo complète : la liste ne lit que la miniature (voir productImage.js).
      items.value = await db.find('products', {
        orderBy: { field: 'name', ascending: true },
        select: productListSelect(db),
        ...options
      })
    } catch (e) { error.value = e.message }
    finally { loading.value = false }
  }

  /** Recherche texte / code-barres dans la base entière (et non dans `items`). */
  async function search(term) {
    return await db.searchProducts(term, { orderBy: { field: 'name', ascending: true }, select: productListSelect(db) })
  }

  async function findByBarcode(barcode) {
    return await db.findOne('products', { barcode })
  }

  /**
   * Autre produit de l'organisation portant déjà ce code-barres, ou null.
   * Interroge la base (et non `items`) : la liste chargée peut ne pas tout contenir.
   */
  async function findBarcodeConflict(barcode, excludeId = null) {
    const code = String(barcode ?? '').trim()
    if (!code) return null
    const existing = await db.findOne('products', { barcode: code })
    return existing && existing.id !== excludeId ? existing : null
  }

  async function create(data) {
    const created = await db.create('products', writable(data))
    items.value.push(created)
    return created
  }

  async function update(id, data) {
    const updated = await db.update('products', id, writable(data))
    forgetFullImage(id)
    const idx = items.value.findIndex(p => p.id === id)
    if (idx !== -1) items.value[idx] = updated
    return updated
  }

  async function remove(id) {
    await db.delete('products', id)
    items.value = items.value.filter(p => p.id !== id)
  }

  async function removeMany(ids) {
    for (const id of ids) await db.delete('products', id)
    const selected = new Set(ids)
    items.value = items.value.filter(product => !selected.has(product.id))
  }

  async function adjustStock(id, delta, reason = 'correction') {
    const product = await db.findById('products', id)
    if (!product) throw new Error('Produit introuvable')
    const auth = useAuthStore()
    const updated = await update(id, { stock: Math.max(0, product.stock + delta) })
    await logStockAdjustment({ productId: id, delta, reason, changedBy: auth.user?.id })
    return updated
  }

  async function logStockAdjustment({ productId, delta, reason, invoiceId = null, changedBy = null }) {
    try {
      await db.create('stock_adjustments', {
        product_id: productId,
        invoice_id: invoiceId,
        changed_by: changedBy,
        quantity_delta: delta,
        reason
      })
    } catch (e) {
      // Best-effort: absence de la table ne doit pas bloquer l'opération métier
      console.warn('[stock_adjustments] échec de journalisation :', e.message)
    }
  }

  return { items, loading, error, lowStockItems, fetchAll, search, findByBarcode, findBarcodeConflict, create, update, remove, removeMany, adjustStock, logStockAdjustment }
})
