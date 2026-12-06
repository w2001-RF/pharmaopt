<template>
  <div class="products-view">
    <div class="toolbar">
      <div class="search-container">
        <input v-model="search" @input="resetPage" :placeholder="`🔍 ${$t('common.search')}...`" class="search" />
        <button class="btn-icon camera-btn" @click="openSearchScanner" :title="$t('productsView.scanBarcode')" :aria-label="$t('productsView.scanBarcode')">📷</button>
      </div>
      <button class="btn-secondary refresh-button" type="button" :disabled="store.loading" :title="$t('actions.refresh')" @click="refreshProducts">↻ {{ $t('actions.refresh') }}</button>
      <label class="select-all"><input type="checkbox" :checked="allSelected" @change="toggleAll" /> Tout sélectionner</label>
      <button v-if="selectedIds.size" class="bulk-delete" type="button" @click="requestBulkDelete">🗑️ Supprimer ({{ selectedIds.size }})</button>
      <button class="btn-secondary" @click="showBulk = true">📥 {{ $t('common.import') }}</button>
      <button class="btn-primary" @click="openForm()">+ {{ $t('productsView.new') }}</button>
    </div>
    <p v-if="referenceCount" class="reference-note" role="note">
      ℹ️ {{ $t('productsView.referenceNote', { count: referenceCount }) }}
    </p>
    <div v-if="store.loading" class="empty">{{ $t('common.loading') }}</div>
    <div v-else-if="filtered.length === 0" class="empty">{{ $t('productsView.noProducts') }}</div>
    <div v-else class="products-grid">
      <div v-for="p in paginated" :key="p.id" class="product-card">
        <input class="select-item" type="checkbox" :checked="selectedIds.has(p.id)" :aria-label="`Sélectionner ${p.name}`" @change="toggleSelection(p.id)" />
        <img v-if="p.image_url" :src="p.image_url" :alt="p.name" class="product-image" />
        <div class="product-head">
          <h3>{{ p.name }}</h3>
          <span class="badge" :class="{ low: isLowStock(p) }">{{ p.stock === null || p.stock === undefined ? $t('productsView.stockUnknown') : `${p.stock} ${$t('productsView.inStock')}` }}</span>
        </div>
        <p v-if="p.dci" class="dci" dir="auto">💊 {{ p.dci }}</p>
        <p class="barcode">📊 {{ p.barcode }}</p>
        <p class="category" v-if="getCategoryName(p.category_id)">🏷️ {{ getCategoryName(p.category_id) }}</p>
        <p class="price">{{ formatMoney(p.price) }}<small v-if="p.source === 'cnops-2014'" class="price-source"> · {{ $t('productsView.referencePrice') }}</small></p>
        <div class="actions">
          <button v-if="auth.isManager" class="btn-icon" :title="$t('productsView.adjustStock')" :aria-label="$t('productsView.adjustStock')" @click="openAdjust(p)">🔧</button>
          <button class="btn-icon" @click="openForm(p)">✏️</button>
          <button class="btn-icon danger" @click="requestDelete(p)">🗑️</button>
        </div>
      </div>
    </div>
    <Pagination :page="page" :total-pages="totalPages" :total-items="filtered.length" :page-size="pageSize" @change="goToPage" @update:page-size="changePageSize" />

    <Modal v-if="showForm" @close="showForm = false" :title="form.id ? $t('productsView.edit') : $t('productsView.newTitle')">
      <form @submit.prevent="save">
        <div class="form-group">
          <label>{{ $t('common.name') }} *</label>
          <input v-model="form.name" required />
        </div>
        <div class="form-group" aria-live="polite">
          <label>{{ $t('common.barcode') }} *</label>
          <div class="barcode-field">
            <input v-model="form.barcode" required />
            <button type="button" class="btn-icon scan-form-barcode" :title="$t('productsView.scanBarcode')" :aria-label="$t('productsView.scanBarcode')" @click="openFormScanner">📷</button>
          </div>
          <small class="field-hint">{{ $t('productsView.barcodeHint') }}</small>
        </div>
        <div class="form-row">
          <div class="form-group">
            <label>{{ $t('common.price') }} *</label>
            <input v-model.number="form.price" type="number" step="0.01" min="0" required />
          </div>
          <div class="form-group">
            <label>{{ $t('common.stock') }}</label>
            <input v-model.number="form.stock" type="number" min="0" />
          </div>
        </div>
        <div class="form-group">
          <label>{{ $t('productsView.lowStockThreshold') }}</label>
          <input v-model.number="form.low_stock_threshold" type="number" min="0" :placeholder="String(defaultLowStockThreshold)" />
          <small class="field-hint">{{ $t('productsView.lowStockThresholdHint') }}</small>
        </div>
        <div class="form-group">
          <label>{{ $t('common.category') }}</label>
          <select v-model="form.category_id">
            <option :value="null">— {{ $t('productsView.noCategory') }} —</option>
            <option v-for="c in categoriesStore.items" :key="c.id" :value="c.id">{{ c.name }}</option>
          </select>
        </div>
        <div class="form-group">
          <label>{{ $t('common.description') }}</label>
          <textarea v-model="form.description" rows="2"></textarea>
        </div>
        <div class="form-group">
          <label>{{ $t('productsView.imageUrl') }}</label>
          <input v-model="form.image_url" type="url" placeholder="https://..." />
          <input type="file" accept="image/*" @change="loadImage" />
        </div>
        <div v-if="formError" class="error" aria-live="polite" role="alert">{{ formError }}</div>
        <div class="form-actions">
          <button type="button" class="btn-secondary" @click="showForm = false">{{ $t('common.cancel') }}</button>
          <button type="submit" class="btn-primary">{{ $t('common.save') }}</button>
        </div>
      </form>
    </Modal>
    <BulkImportModal v-if="showBulk" :title="$t('productsView.importing')" :field-map="productFields" :create-rows="createRows" @close="showBulk = false" />
    <Modal v-if="deleteConfirmation" title="Supprimer les produits" @close="deleteConfirmation = false">
      <p>Cette action est définitive pour {{ selectedIds.size }} produit(s).</p>
      <div class="form-actions">
        <button type="button" class="btn-secondary" @click="deleteConfirmation = false">Annuler</button>
        <button type="button" class="btn-danger" @click="confirmBulkDelete">Supprimer</button>
      </div>
    </Modal>
    <Modal v-if="deleteTarget" title="Supprimer le produit" @close="deleteTarget = null">
      <p>Supprimer « {{ deleteTarget.name }} » ? Cette action est définitive.</p>
      <div class="form-actions">
        <button type="button" class="btn-secondary" @click="deleteTarget = null">Annuler</button>
        <button type="button" class="btn-danger" @click="confirmDelete">Supprimer</button>
      </div>
    </Modal>
    <Modal v-if="showScanner" :title="scannerTarget === 'form' ? $t('productsView.scanBarcode') : $t('productsView.scanProduct')" @close="showScanner = false">
      <BarcodeScanner @scan="handleScan" />
    </Modal>
    <Modal v-if="adjustTarget" :title="$t('productsView.adjustStockTitle', { name: adjustTarget.name })" @close="adjustTarget = null">
      <form @submit.prevent="submitAdjust">
        <div class="form-group">
          <label>{{ $t('productsView.adjustCurrentStock') }}</label>
          <input :value="adjustTarget.stock" type="number" disabled />
        </div>
        <div class="form-group">
          <label>{{ $t('productsView.adjustQuantity') }} *</label>
          <input v-model.number="adjustForm.delta" type="number" required />
          <small class="field-hint">{{ $t('productsView.adjustQuantityHint') }}</small>
        </div>
        <div class="form-group">
          <label>{{ $t('productsView.adjustReason') }}</label>
          <select v-model="adjustForm.reason">
            <option value="correction">{{ $t('productsView.reasonCorrection') }}</option>
            <option value="restock">{{ $t('productsView.reasonRestock') }}</option>
            <option value="damage">{{ $t('productsView.reasonDamage') }}</option>
            <option value="loss">{{ $t('productsView.reasonLoss') }}</option>
            <option value="other">{{ $t('productsView.reasonOther') }}</option>
          </select>
        </div>
        <div v-if="adjustError" class="error" aria-live="polite" role="alert">{{ adjustError }}</div>
        <div class="form-actions">
          <button type="button" class="btn-secondary" @click="adjustTarget = null">{{ $t('common.cancel') }}</button>
          <button type="submit" class="btn-primary">{{ $t('productsView.adjustSubmit') }}</button>
        </div>
      </form>
    </Modal>
  </div>
</template>

<script setup>
import { ref, computed, onMounted } from 'vue'
import { useProductsStore, isLowStock } from '../stores/products.js'
import { useCategoriesStore } from '../stores/categories.js'
import { useAuthStore } from '../stores/auth.js'
import { db } from '../services/database/index.js'
import { formatMoney } from '../utils/format.js'
import { normalizeSearchText } from '../services/sales/salesEntries.js'
import { APP_CONFIG } from '../config/index.js'
import { useToast } from '../composables/useToast.js'
import Modal from '../components/common/Modal.vue'
import BulkImportModal from '../components/common/BulkImportModal.vue'
import Pagination from '../components/common/Pagination.vue'
import BarcodeScanner from '../components/scanner/BarcodeScanner.vue'
import { usePagination } from '../composables/usePagination.js'
import { useDebouncedRef } from '../composables/useDebounce.js'
import { useI18n } from 'vue-i18n'

const store = useProductsStore()
const categoriesStore = useCategoriesStore()
const auth = useAuthStore()
const toast = useToast()
const { t } = useI18n()
const defaultLowStockThreshold = APP_CONFIG.lowStockThreshold
const search = ref('')
const debouncedSearch = useDebouncedRef(search, 300)
const showForm = ref(false)
const showBulk = ref(false)
const showScanner = ref(false)
const scannerTarget = ref('search')
const form = ref({})
const selectedIds = ref(new Set())
const deleteConfirmation = ref(false)
const deleteTarget = ref(null)
const formError = ref('')
const adjustTarget = ref(null)
const adjustForm = ref({ delta: 0, reason: 'correction' })
const adjustError = ref('')
const productFields = { name: ['name', 'nom'], barcode: ['barcode', 'code_barres', 'codebarres'], price: ['price', 'prix'], stock: ['stock'], category_id: ['category_id', 'categorie_id', 'categorie', 'category'], image_url: ['image_url', 'image'] }

onMounted(async () => {
  await Promise.all([store.fetchAll(), categoriesStore.fetchAll()])
})

async function refreshProducts() {
  await Promise.all([store.fetchAll(), categoriesStore.fetchAll()])
}

const filtered = computed(() => {
  if (!debouncedSearch.value) return store.items
  const s = normalizeSearchText(debouncedSearch.value)
  return store.items.filter(p =>
    normalizeSearchText(p.name).includes(s) ||
    normalizeSearchText(p.dci || '').includes(s) ||
    (p.barcode || '').includes(debouncedSearch.value.trim())
  )
})
const referenceCount = computed(() => store.items.filter(p => p.source === 'cnops-2014').length)
const { page, pageSize, totalPages, paginated, goToPage, resetPage } = usePagination(filtered)
const allSelected = computed(() => paginated.value.length > 0 && paginated.value.every(product => selectedIds.value.has(product.id)))

function changePageSize(size) {
  pageSize.value = size
  resetPage()
}

function toggleSelection(id) {
  const next = new Set(selectedIds.value)
  next.has(id) ? next.delete(id) : next.add(id)
  selectedIds.value = next
}

function toggleAll() {
  const next = new Set(selectedIds.value)
  if (allSelected.value) paginated.value.forEach(product => next.delete(product.id))
  else paginated.value.forEach(product => next.add(product.id))
  selectedIds.value = next
}

function handleScan(code) {
  if (scannerTarget.value === 'form') {
    form.value.barcode = code
    const existingProduct = store.items.find(product => product.barcode === code && product.id !== form.value.id)
    formError.value = existingProduct
      ? t('productsView.duplicateBarcode', { name: existingProduct.name })
      : ''
    showScanner.value = false
    return
  }
  search.value = code
  showScanner.value = false
  resetPage()
}

function openFormScanner() {
  scannerTarget.value = 'form'
  showScanner.value = true
}

function openSearchScanner() {
  scannerTarget.value = 'search'
  showScanner.value = true
}

function requestBulkDelete() {
  deleteConfirmation.value = true
}

async function confirmBulkDelete() {
  try {
    const currentPageIds = new Set(paginated.value.map(product => product.id))
    const idsToRemove = [...selectedIds.value].filter(id => currentPageIds.has(id))
    await store.removeMany(idsToRemove)
    selectedIds.value = new Set([...selectedIds.value].filter(id => !currentPageIds.has(id)))
    deleteConfirmation.value = false
  } catch (error) { toast.error(error.message) }
}

function getCategoryName(id) {
  return categoriesStore.items.find(c => c.id === id)?.name
}

function openForm(p = null) {
  form.value = p
    ? { ...p }
    : { name: '', barcode: '', price: 0, stock: 0, low_stock_threshold: null, category_id: null, description: '', image_url: '' }
  formError.value = ''
  showForm.value = true
}

function loadImage(event) {
  const file = event.target.files?.[0]
  if (!file) return
  if (file.size > 5 * 1024 * 1024) {
    formError.value = "L'image est trop volumineuse (max 5 Mo)."
    event.target.value = ''
    return
  }
  const reader = new FileReader()
  reader.onload = () => {
    const img = new Image()
    img.onload = () => {
      const maxDimension = 800
      const scale = Math.min(1, maxDimension / Math.max(img.width, img.height))
      const canvas = document.createElement('canvas')
      canvas.width = img.width * scale
      canvas.height = img.height * scale
      const ctx = canvas.getContext('2d')
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
      form.value.image_url = canvas.toDataURL('image/jpeg', 0.8)
    }
    img.src = reader.result
  }
  reader.readAsDataURL(file)
}

async function createRows(rows, onProgress = () => {}) {
  const barcodes = rows.map(row => String(row.barcode || '').trim())
  const missingBarcodeRow = rows.findIndex(row => !String(row.barcode || '').trim())
  if (missingBarcodeRow !== -1) throw new Error(`Code-barres manquant a la ligne ${missingBarcodeRow + 1}`)

  const repeatedBarcode = barcodes.find((barcode, index) => barcode && barcodes.indexOf(barcode) !== index)
  if (repeatedBarcode) throw new Error(`Code-barres duplique dans le fichier : ${repeatedBarcode}`)

  const existingProducts = await db.find('products', { where: { barcode: ['in', barcodes] } })
  if (existingProducts.length) {
    const existingBarcode = existingProducts[0].barcode
    throw new Error(`Ce code-barres existe deja : ${existingBarcode}. Supprimez-le du fichier ou utilisez un autre code.`)
  }

  for (const [index, row] of rows.entries()) {
    if (!row.name) throw new Error('Chaque produit doit avoir un nom')
    const category = categoriesStore.items.find(item => item.id === row.category_id || item.name.toLowerCase() === row.category_id?.toLowerCase())
    await store.create({ ...row, price: Number(row.price || 0), stock: Number(row.stock || 0), category_id: category?.id || null, image_url: row.image_url || '' })
    onProgress(index + 1)
  }
  showBulk.value = false
}

async function save() {
  formError.value = ''
  try {
    if (form.value.id) {
      await store.update(form.value.id, form.value)
    } else {
      await store.create(form.value)
    }
    showForm.value = false
  } catch (e) { formError.value = e.message }
}

function requestDelete(p) {
  deleteTarget.value = p
}

async function confirmDelete() {
  await store.remove(deleteTarget.value.id)
  deleteTarget.value = null
}

function openAdjust(p) {
  adjustTarget.value = p
  adjustForm.value = { delta: 0, reason: 'correction' }
  adjustError.value = ''
}

async function submitAdjust() {
  adjustError.value = ''
  const delta = Number(adjustForm.value.delta)
  if (!delta) {
    adjustError.value = t('productsView.adjustQuantityHint')
    return
  }
  try {
    await store.adjustStock(adjustTarget.value.id, delta, adjustForm.value.reason)
    adjustTarget.value = null
  } catch (e) { adjustError.value = e.message }
}
</script>

<style scoped>
.reference-note { margin: 0 0 14px; padding: 10px 14px; border-radius: 10px; background: var(--info-soft); border: 1px solid var(--info-line); color: var(--info-ink); font-size: .9rem; }
.dci { margin: 2px 0; color: var(--muted); font-size: .82rem; }
.price-source { color: var(--muted); font-weight: 400; font-size: .75rem; }
.toolbar { display: flex; gap: 12px; margin-bottom: 20px; flex-wrap: wrap; align-items: center; }
.search-container { display: flex; align-items: center; flex: 1 1 240px; min-width: 200px; position: relative; }
.search { width: 100%; padding: 10px 44px 10px 14px; border: 1px solid var(--line-strong); border-radius: 10px; font-size: 0.95rem; box-sizing: border-box; transition: border-color .15s, box-shadow .15s; }
.search:focus { outline: none; border-color: var(--info); box-shadow: 0 0 0 3px rgba(59, 130, 246, .15); }
.camera-btn { position: absolute; right: 6px; top: 50%; transform: translateY(-50%); width: 32px; height: 32px; display: flex; align-items: center; justify-content: center; background: var(--info-soft); border: none; border-radius: 8px; font-size: 1.1rem; line-height: 1; cursor: pointer; padding: 0; }
.camera-btn:hover { background: var(--info-soft); }
.camera-btn:active { transform: translateY(-50%) scale(0.94); }
.btn-primary { background: var(--brand-strong); color: white; border: none; padding: 10px 18px; border-radius: 8px; cursor: pointer; font-weight: 500; }
.btn-secondary { background: var(--line); color: var(--ink); border: none; padding: 10px 18px; border-radius: 8px; cursor: pointer; }
.select-all { display: inline-flex; align-items: center; gap: 6px; color: var(--ink); font-size: .9rem; }
.bulk-delete { padding: 10px 12px; border: 1px solid var(--danger-line); border-radius: 8px; background: var(--danger-soft); color: var(--danger); cursor: pointer; }
.products-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 16px; }
.product-card {
  background: white; border: 1px solid var(--line); border-radius: var(--radius); padding: 16px; box-shadow: var(--shadow);
  display: flex; flex-direction: column; gap: 8px;
}
.product-card:hover { transform: translateY(-3px); box-shadow: 0 16px 30px rgba(16, 48, 34,.12); }
.select-item { align-self: flex-start; width: 16px; height: 16px; }
.product-image { width: 100%; height: 140px; object-fit: scale-down; border-radius: 8px; background: var(--surface-2); }
.product-head { display: flex; justify-content: space-between; align-items: start; gap: 8px; }
.product-head h3 { margin: 0; font-size: 1rem; }
.badge { background: var(--success-soft); color: var(--success-ink); padding: 2px 8px; border-radius: 12px; font-size: 0.75rem; font-weight: 600; }
.badge.low { background: var(--danger-soft); color: var(--danger-ink); }
.barcode, .category { margin: 0; font-size: 0.85rem; color: var(--muted); }
.price { margin: 8px 0; font-size: 1.3rem; font-weight: 700; color: var(--brand); }
.actions { display: flex; gap: 8px; margin-top: auto; }
.btn-icon { background: var(--surface-2); border: none; padding: 6px 10px; border-radius: 6px; cursor: pointer; }
.btn-icon:hover { background: var(--brand-soft); transform: translateY(-1px); }
.btn-icon.danger:hover { background: var(--danger-soft); }
.empty { text-align: center; padding: 40px; color: var(--muted); }
.hint { color: var(--muted); font-size: .9rem; }
.form-group { margin-bottom: 12px; }
.form-group label { display: block; margin-bottom: 4px; font-size: 0.9rem; font-weight: 500; }
.form-group input, .form-group select, .form-group textarea {
  width: 100%; padding: 8px 10px; border: 1px solid var(--line-strong); border-radius: 6px; font-size: 0.95rem; box-sizing: border-box;
}
.barcode-field { display: flex; gap: 8px; }
.barcode-field input { min-width: 0; }
.scan-form-barcode { flex: 0 0 42px; padding: 0; }
.field-hint { display: block; color: var(--muted); font-size: .8rem; margin-top: 4px; }
.form-row { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.form-actions { display: flex; gap: 8px; justify-content: flex-end; margin-top: 16px; }
.btn-danger { background: var(--danger-solid); color: white; border: none; padding: 10px 14px; border-radius: 6px; cursor: pointer; }
.error { margin: 0 0 12px; color: var(--danger); background: var(--danger-soft); padding: 8px; border-radius: 6px; }

@media (max-width: 640px) {
  .toolbar { flex-direction: column; align-items: stretch; }
  .search-container { order: -1; width: 100%; }
  .search { font-size: 16px; } /* 16px avoids iOS auto-zoom on focus */
  .toolbar > .btn-primary, .toolbar > .btn-secondary, .toolbar > .bulk-delete { width: 100%; text-align: center; }
  .select-all { justify-content: center; }
}
</style>
