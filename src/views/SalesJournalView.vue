<template>
  <div class="journal">
    <!-- ==================== Saisie rapide ==================== -->
    <section class="panel entry-panel" aria-labelledby="entry-title">
      <div class="panel-head">
        <h2 id="entry-title">✍️ {{ $t('journal.entryTitle') }}</h2>
        <p class="hint">{{ $t('journal.entryHint') }}</p>
      </div>
      <form class="entry-form" novalidate @submit.prevent="submitEntry">
        <div class="field date-field">
          <label for="je-date">{{ $t('journal.saleDate') }}</label>
          <div class="inline">
            <input id="je-date" v-model="form.sale_date" type="date" :max="today" :aria-invalid="!!fieldErrors.sale_date" />
            <button type="button" class="btn-secondary small" :disabled="!form.sale_date" @click="form.sale_date = ''">{{ $t('journal.unknownDateButton') }}</button>
          </div>
        </div>
        <div class="field">
          <label for="je-precision">{{ $t('journal.precision') }}</label>
          <select id="je-precision" v-model="form.sale_date_precision" :disabled="!form.sale_date">
            <option value="jour">{{ $t('journal.precisions.jour') }}</option>
            <option value="approximative">{{ $t('journal.precisions.approximative') }}</option>
          </select>
        </div>
        <div class="field page-field">
          <label for="je-page">{{ $t('journal.page') }}</label>
          <input id="je-page" v-model="form.page" inputmode="numeric" autocomplete="off" />
        </div>
        <div class="field page-field">
          <label for="je-line">{{ $t('journal.line') }}</label>
          <input id="je-line" v-model="form.line" inputmode="numeric" autocomplete="off" />
        </div>
        <div class="field label-field">
          <label for="je-label">{{ $t('journal.label') }} *</label>
          <input
            id="je-label" ref="labelInput" v-model="form.label" list="je-catalog" autocomplete="off" dir="auto"
            :placeholder="$t('journal.labelPlaceholder')" :aria-invalid="!!fieldErrors.label"
          />
          <datalist id="je-catalog">
            <option v-for="product in activeProducts" :key="product.id" :value="product.name" />
          </datalist>
          <small v-if="matchedProduct && !linkDeclined" class="link-info">
            🔗 {{ $t('journal.linkedTo', { name: matchedProduct.name }) }}
            <button type="button" class="text-button" @click="linkDeclined = true">{{ $t('journal.keepFreeLabel') }}</button>
          </small>
          <small v-else-if="matchedProduct" class="link-info muted">
            <button type="button" class="text-button" @click="linkDeclined = false">{{ $t('journal.relink', { name: matchedProduct.name }) }}</button>
          </small>
        </div>
        <div class="field price-field">
          <label for="je-price">{{ $t('journal.price') }} *</label>
          <input id="je-price" v-model="form.price" inputmode="decimal" autocomplete="off" placeholder="0,00" :aria-invalid="!!fieldErrors.price" />
        </div>
        <div class="field qty-field">
          <label for="je-qty">{{ $t('journal.quantity') }}</label>
          <input id="je-qty" v-model="form.quantity" inputmode="numeric" autocomplete="off" :placeholder="$t('journal.quantityPlaceholder')" :aria-invalid="!!fieldErrors.quantity" />
        </div>
        <div class="field comment-field">
          <label for="je-comment">{{ $t('journal.comment') }}</label>
          <input id="je-comment" v-model="form.comment" autocomplete="off" dir="auto" />
        </div>
        <div class="field submit-field">
          <button type="submit" class="btn-primary" :disabled="saving">↵ {{ $t('journal.record') }}</button>
        </div>
      </form>
      <ul v-if="Object.keys(fieldErrors).length" class="error-list" role="alert">
        <li v-for="(code, field) in fieldErrors" :key="field">{{ errorText(code) }}</li>
      </ul>
      <p class="notice">ℹ️ {{ $t('journal.notStockNotice') }}</p>
    </section>

    <!-- ==================== Filtres ==================== -->
    <section class="panel">
      <div class="filters">
        <input v-model="filters.text" class="search" type="search" dir="auto" :placeholder="$t('journal.filters.text')" :aria-label="$t('journal.filters.text')" />
        <label>{{ $t('journal.filters.dateFrom') }} <input v-model="filters.dateFrom" type="date" /></label>
        <label>{{ $t('journal.filters.dateTo') }} <input v-model="filters.dateTo" type="date" /></label>
        <label class="checkbox"><input v-model="filters.includeUnknownDates" type="checkbox" /> {{ $t('journal.filters.includeUnknown') }}</label>
        <label>{{ $t('journal.filters.priceMin') }} <input v-model="filters.priceMin" class="price-filter" inputmode="decimal" /></label>
        <label>{{ $t('journal.filters.priceMax') }} <input v-model="filters.priceMax" class="price-filter" inputmode="decimal" /></label>
        <label>{{ $t('journal.filters.link') }}
          <select v-model="filters.link">
            <option value="all">{{ $t('journal.filters.linkAll') }}</option>
            <option value="linked">{{ $t('journal.filters.linked') }}</option>
            <option value="unlinked">{{ $t('journal.filters.unlinked') }}</option>
          </select>
        </label>
        <label>{{ $t('journal.filters.status') }}
          <select v-model="filters.status">
            <option value="active">{{ $t('journal.statuses.active') }}</option>
            <option value="annulee">{{ $t('journal.statuses.annulee') }}</option>
            <option value="all">{{ $t('journal.filters.statusAll') }}</option>
          </select>
        </label>
        <button type="button" class="btn-secondary small" @click="resetFilters">{{ $t('journal.filters.reset') }}</button>
      </div>
      <div class="toolbar-row">
        <strong>{{ $t('journal.results', { count: filtered.length, amount: formatCents(filteredAmount) }) }}</strong>
        <div class="toolbar-actions">
          <button type="button" class="btn-secondary small" :disabled="store.loading" @click="refresh">↻ {{ $t('actions.refresh') }}</button>
          <template v-if="can('sales.export')">
            <button type="button" class="btn-secondary small" :disabled="!filtered.length" @click="exportCsv">⬇️ {{ $t('journal.exportCsv') }}</button>
            <button type="button" class="btn-secondary small" :disabled="!filtered.length" @click="exportXlsx">⬇️ {{ $t('journal.exportXlsx') }}</button>
          </template>
          <button v-if="can('sales.import')" type="button" class="btn-secondary small" @click="openImport">📥 {{ $t('journal.import') }}</button>
        </div>
      </div>

      <!-- ==================== Liste ==================== -->
      <div class="table-wrap">
        <table class="data-table journal-table">
          <thead>
            <tr>
              <th>{{ $t('journal.table.saleDate') }}</th>
              <th>{{ $t('journal.table.label') }}</th>
              <th class="num">{{ $t('journal.table.price') }}</th>
              <th class="num">{{ $t('journal.table.quantity') }}</th>
              <th>{{ $t('journal.table.sourceRef') }}</th>
              <th>{{ $t('journal.table.enteredAt') }}</th>
              <th>{{ $t('journal.table.status') }}</th>
              <th>{{ $t('journal.table.actions') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="!paginated.length"><td colspan="8" class="empty-cell">{{ $t('journal.empty') }}</td></tr>
            <tr v-for="entry in paginated" :key="entry.id" :class="{ cancelled: entry.status === 'annulee' }">
              <td>
                <span v-if="entry.sale_date">{{ formatDay(entry.sale_date) }}</span>
                <span v-else class="muted">{{ $t('journal.unknownDate') }}</span>
                <small v-if="entry.sale_date_precision === 'approximative'" class="tag">{{ $t('journal.approximate') }}</small>
              </td>
              <td dir="auto">
                {{ entry.label }}
                <small v-if="entry.product_id" class="tag linked" :title="productName(entry.product_id)">🔗 {{ productName(entry.product_id) }}</small>
                <small v-if="entry.comment" class="comment" dir="auto">{{ entry.comment }}</small>
              </td>
              <td class="num">{{ formatCents(entry.price_cents) }}</td>
              <td class="num">{{ entry.quantity ?? '—' }}</td>
              <td class="muted">{{ entry.source_ref || '' }}</td>
              <td class="muted small-text">{{ formatDate(entry.entered_at) }}<br />{{ userName(entry.entered_by) }}</td>
              <td><span class="status" :class="entry.status">{{ $t(`journal.statuses.${entry.status}`) }}</span></td>
              <td class="row-actions">
                <template v-if="entry.status === 'active'">
                  <button v-if="can('sales.correct')" type="button" :title="$t('journal.correct')" :aria-label="$t('journal.correct')" @click="openCorrection(entry)">✏️</button>
                  <button v-if="can('sales.correct')" type="button" :title="$t('journal.link')" :aria-label="$t('journal.link')" @click="openLink(entry)">🔗</button>
                  <button v-if="can('sales.cancel')" type="button" class="danger" :title="$t('journal.cancelEntry')" :aria-label="$t('journal.cancelEntry')" @click="openCancel(entry)">⊘</button>
                </template>
                <button v-if="can('sales.history')" type="button" :title="$t('journal.history')" :aria-label="$t('journal.history')" @click="openHistory(entry)">🕘</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <Pagination :page="page" :total-pages="totalPages" :total-items="filtered.length" :page-size="pageSize" :page-sizes="[25, 50, 100]" @change="goToPage" @update:page-size="size => { pageSize = size; resetPage() }" />
    </section>

    <!-- ==================== Synthèse ==================== -->
    <section class="panel summary-grid">
      <div>
        <h3>📅 {{ $t('journal.summaryTitle') }}</h3>
        <p class="hint">{{ $t('journal.summaryNotice') }}</p>
        <table class="data-table compact">
          <thead><tr><th>{{ $t('journal.day') }}</th><th class="num">{{ $t('journal.lines') }}</th><th class="num">{{ $t('journal.amount') }}</th></tr></thead>
          <tbody>
            <tr v-for="row in daySummary" :key="row.day || 'unknown'">
              <td>{{ row.day ? formatDay(row.day) : $t('journal.unknownDate') }} <small v-if="row.approximate" class="tag">{{ row.approximate }} {{ $t('journal.approximate') }}</small></td>
              <td class="num">{{ row.lines }}</td>
              <td class="num">{{ formatCents(row.amount_cents) }}</td>
            </tr>
            <tr v-if="!daySummary.length"><td colspan="3" class="empty-cell">{{ $t('journal.empty') }}</td></tr>
          </tbody>
        </table>
      </div>
      <div>
        <h3>🧪 {{ $t('journal.quality.title') }}</h3>
        <ul class="quality">
          <li v-for="item in qualityItems" :key="item.key">
            <span>{{ $t(`journal.quality.${item.key}`) }}</span>
            <meter min="0" max="1" :value="item.ratio" :aria-label="$t(`journal.quality.${item.key}`)"></meter>
            <strong>{{ percent(item.ratio) }}</strong>
            <small class="muted">({{ item.count }} / {{ store.quality.total }})</small>
          </li>
        </ul>
      </div>
    </section>

    <!-- ==================== Correction ==================== -->
    <Modal v-if="correction" :title="$t('journal.correctTitle')" width="620px" @close="correction = null">
      <form class="modal-form" @submit.prevent="submitCorrection">
        <div class="grid-2">
          <div class="form-group">
            <label>{{ $t('journal.saleDate') }}</label>
            <input v-model="correction.sale_date" type="date" :max="today" />
          </div>
          <div class="form-group">
            <label>{{ $t('journal.precision') }}</label>
            <select v-model="correction.sale_date_precision" :disabled="!correction.sale_date">
              <option value="jour">{{ $t('journal.precisions.jour') }}</option>
              <option value="approximative">{{ $t('journal.precisions.approximative') }}</option>
            </select>
          </div>
        </div>
        <div class="form-group">
          <label>{{ $t('journal.label') }} *</label>
          <input v-model="correction.label" dir="auto" required />
        </div>
        <div class="grid-3">
          <div class="form-group">
            <label>{{ $t('journal.price') }} *</label>
            <input v-model="correction.price" inputmode="decimal" required />
          </div>
          <div class="form-group">
            <label>{{ $t('journal.quantity') }}</label>
            <input v-model="correction.quantity" inputmode="numeric" :placeholder="$t('journal.quantityPlaceholder')" />
          </div>
          <div class="form-group">
            <label>{{ $t('journal.sourceRef') }}</label>
            <input v-model="correction.source_ref" />
          </div>
        </div>
        <div class="form-group">
          <label>{{ $t('journal.comment') }}</label>
          <input v-model="correction.comment" dir="auto" />
        </div>
        <div class="form-group">
          <label>{{ $t('journal.reasonOptional') }}</label>
          <input v-model="correction.reason" dir="auto" />
        </div>
        <p v-if="modalError" class="error" role="alert">{{ modalError }}</p>
        <div class="form-actions">
          <button type="button" class="btn-secondary" @click="correction = null">{{ $t('common.cancel') }}</button>
          <button type="submit" class="btn-primary" :disabled="saving">{{ $t('common.save') }}</button>
        </div>
      </form>
    </Modal>

    <!-- ==================== Annulation ==================== -->
    <Modal v-if="cancelTarget" :title="$t('journal.cancelTitle')" @close="cancelTarget = null">
      <form class="modal-form" @submit.prevent="submitCancel">
        <p><strong dir="auto">{{ cancelTarget.label }}</strong> — {{ formatCents(cancelTarget.price_cents) }}</p>
        <p class="hint">{{ $t('journal.cancelHint') }}</p>
        <div class="form-group">
          <label for="cancel-reason">{{ $t('journal.reasonRequired') }}</label>
          <input id="cancel-reason" v-model="cancelReason" dir="auto" required />
        </div>
        <p v-if="modalError" class="error" role="alert">{{ modalError }}</p>
        <div class="form-actions">
          <button type="button" class="btn-secondary" @click="cancelTarget = null">{{ $t('common.cancel') }}</button>
          <button type="submit" class="btn-danger" :disabled="saving || !cancelReason.trim()">{{ $t('journal.confirmCancel') }}</button>
        </div>
      </form>
    </Modal>

    <!-- ==================== Rapprochement ==================== -->
    <Modal v-if="linkTarget" :title="$t('journal.linkTitle')" width="560px" @close="linkTarget = null">
      <p><strong dir="auto">{{ linkTarget.label }}</strong> — {{ formatCents(linkTarget.price_cents) }}</p>
      <h4>{{ $t('journal.suggestions') }}</h4>
      <p v-if="!linkSuggestions.length" class="hint">{{ $t('journal.noSuggestion') }}</p>
      <ul class="pick-list">
        <li v-for="s in linkSuggestions" :key="s.product.id">
          <span dir="auto">{{ s.product.name }}</span>
          <small class="muted">{{ percent(s.score) }}</small>
          <button type="button" class="btn-secondary small" :disabled="saving" @click="applyLink(s.product.id)">{{ $t('journal.choose') }}</button>
        </li>
      </ul>
      <div class="form-group">
        <label for="link-search">{{ $t('journal.searchProduct') }}</label>
        <input id="link-search" v-model="linkSearch" type="search" dir="auto" />
      </div>
      <ul class="pick-list">
        <li v-for="product in linkSearchResults" :key="product.id">
          <span dir="auto">{{ product.name }}</span>
          <button type="button" class="btn-secondary small" :disabled="saving" @click="applyLink(product.id)">{{ $t('journal.choose') }}</button>
        </li>
      </ul>
      <p v-if="modalError" class="error" role="alert">{{ modalError }}</p>
      <div class="form-actions">
        <button v-if="linkTarget.product_id" type="button" class="btn-secondary" :disabled="saving" @click="applyLink(null)">{{ $t('journal.unlink') }}</button>
        <button type="button" class="btn-secondary" @click="linkTarget = null">{{ $t('common.close') }}</button>
      </div>
    </Modal>

    <!-- ==================== Historique ==================== -->
    <Modal v-if="historyTarget" :title="$t('journal.historyTitle')" width="620px" @close="historyTarget = null">
      <p><strong dir="auto">{{ historyTarget.label }}</strong></p>
      <p v-if="!historyItems.length" class="hint">{{ $t('journal.historyEmpty') }}</p>
      <ol class="history-list">
        <li v-for="item in historyItems" :key="item.id">
          <div><strong>{{ $t(`journal.auditActions.${item.action}`) }}</strong> — {{ formatDate(item.performed_at) }} · {{ $t('journal.by', { name: userName(item.performed_by) }) }}</div>
          <div v-if="item.reason" class="muted">{{ $t('journal.reason') }} : <span dir="auto">{{ item.reason }}</span></div>
          <ul v-if="item.action !== 'create'" class="changes">
            <li v-for="change in describeChanges(item)" :key="change.field">
              {{ $t(`journal.fields.${change.field}`) }} : <del dir="auto">{{ change.from }}</del> → <ins dir="auto">{{ change.to }}</ins>
            </li>
          </ul>
        </li>
      </ol>
    </Modal>

    <!-- ==================== Import ==================== -->
    <Modal v-if="importOpen" :title="$t('journal.importTitle')" width="760px" @close="closeImport">
      <p class="hint">{{ $t('journal.importHint') }}</p>
      <label class="file-picker">
        📄 {{ $t('journal.importChoose') }}
        <input type="file" accept=".csv,.txt,.xlsx,.xls" @change="readImport" />
      </label>
      <p v-if="importing" class="hint">{{ $t('journal.importReading') }}</p>
      <template v-if="importPlan">
        <p v-if="importPlan.encoding" class="hint">{{ $t('journal.importEncoding', { encoding: importPlan.encoding }) }}</p>
        <p v-if="importPlan.alreadyImported" class="error" role="alert">{{ $t('journal.importAlready', { date: formatDate(importPlan.alreadyImported.created_at) }) }}</p>
        <p class="ok">✅ {{ $t('journal.importValid', { count: importPlan.valid.length }) }}</p>
        <table v-if="importPlan.valid.length" class="data-table compact">
          <thead><tr><th>{{ $t('journal.table.saleDate') }}</th><th>{{ $t('journal.table.label') }}</th><th class="num">{{ $t('journal.table.price') }}</th><th class="num">{{ $t('journal.table.quantity') }}</th><th>{{ $t('journal.table.sourceRef') }}</th></tr></thead>
          <tbody>
            <tr v-for="(row, index) in importPlan.valid.slice(0, 8)" :key="index">
              <td>{{ row.sale_date ? formatDay(row.sale_date) : $t('journal.unknownDate') }}</td>
              <td dir="auto">{{ row.label }}</td>
              <td class="num">{{ formatCents(row.price_cents) }}</td>
              <td class="num">{{ row.quantity ?? '—' }}</td>
              <td class="muted">{{ row.source_ref }}</td>
            </tr>
          </tbody>
        </table>
        <template v-if="importPlan.rejected.length">
          <p class="error">⚠️ {{ $t('journal.importRejected', { count: importPlan.rejected.length }) }}</p>
          <table class="data-table compact">
            <thead><tr><th>{{ $t('journal.row') }}</th><th>{{ $t('journal.problem') }}</th></tr></thead>
            <tbody>
              <tr v-for="item in importPlan.rejected.slice(0, 50)" :key="item.row">
                <td>{{ item.row }}</td>
                <td>{{ Object.values(item.errors).map(errorText).join(' ') }}</td>
              </tr>
            </tbody>
          </table>
        </template>
      </template>
      <p v-if="modalError" class="error" role="alert">{{ modalError }}</p>
      <div class="form-actions">
        <button type="button" class="btn-secondary" @click="closeImport">{{ $t('common.cancel') }}</button>
        <button
          type="button" class="btn-primary"
          :disabled="saving || !importPlan || importPlan.alreadyImported || !importPlan.valid.length"
          @click="confirmImport"
        >{{ $t('journal.importConfirm', { count: importPlan?.valid.length || 0 }) }}</button>
      </div>
    </Modal>
  </div>
</template>

<script setup>
import { computed, nextTick, onMounted, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import Modal from '../components/common/Modal.vue'
import Pagination from '../components/common/Pagination.vue'
import { useSalesJournalStore, SalesValidationError } from '../stores/salesJournal.js'
import { useProductsStore } from '../stores/products.js'
import { useAuthStore } from '../stores/auth.js'
import { usePermissions } from '../composables/usePermissions.js'
import { usePagination } from '../composables/usePagination.js'
import { useToast } from '../composables/useToast.js'
import { useDebouncedRef } from '../composables/useDebounce.js'
import { db } from '../services/database/index.js'
import {
  filterEntries, summarizeByDay, suggestProducts, normalizeSearchText, localIsoDay, entriesToExportRows
} from '../services/sales/salesEntries.js'
import { formatCents, parsePriceToCents, sumCents } from '../utils/money.js'
import { formatDate, formatDay } from '../utils/format.js'
import { downloadFile, rowsToCsv, fileStamp } from '../utils/download.js'

const { t, te } = useI18n()
const store = useSalesJournalStore()
const productsStore = useProductsStore()
const auth = useAuthStore()
const { can } = usePermissions()
const toast = useToast()

const today = localIsoDay()
const labelInput = ref(null)
const saving = ref(false)
const fieldErrors = ref({})
const modalError = ref('')
const users = ref({})

// ---------- Saisie rapide ----------
const form = reactive({ sale_date: '', sale_date_precision: 'jour', page: '', line: '', label: '', price: '', quantity: '', comment: '' })
const linkDeclined = ref(false)

const activeProducts = computed(() => productsStore.items.filter(product => product.active !== 0 && product.active !== false))
const productsByNormalizedName = computed(() => new Map(activeProducts.value.map(product => [normalizeSearchText(product.name), product])))
const productsById = computed(() => Object.fromEntries(productsStore.items.map(product => [product.id, product])))
const matchedProduct = computed(() => productsByNormalizedName.value.get(normalizeSearchText(form.label)) || null)
watch(() => form.label, () => { linkDeclined.value = false })

function sourceRef() {
  const page = form.page.trim()
  const line = form.line.trim()
  if (page && line) return `p${page}-l${line}`
  if (page) return `p${page}`
  return line ? `l${line}` : ''
}

async function submitEntry() {
  if (saving.value) return
  saving.value = true
  fieldErrors.value = {}
  try {
    await store.add({
      sale_date: form.sale_date,
      sale_date_precision: form.sale_date ? form.sale_date_precision : undefined,
      label: form.label,
      price: form.price,
      quantity: form.quantity,
      comment: form.comment,
      source_ref: sourceRef(),
      product_id: matchedProduct.value && !linkDeclined.value ? matchedProduct.value.id : null
    })
    // La date, la précision et la page sont conservées ; le reste est vidé.
    Object.assign(form, { line: '', label: '', price: '', quantity: '', comment: '' })
    toast.success(t('journal.recorded'), 1500)
    await nextTick()
    labelInput.value?.focus()
  } catch (e) {
    if (e instanceof SalesValidationError) fieldErrors.value = e.errors
    else toast.error(e.message)
  } finally {
    saving.value = false
  }
}

function errorText(code) {
  return te(`journal.errors.${code}`) ? t(`journal.errors.${code}`) : code
}

// ---------- Filtres / liste ----------
const defaultFilters = () => ({ text: '', dateFrom: '', dateTo: '', includeUnknownDates: false, priceMin: '', priceMax: '', link: 'all', status: 'active' })
const filters = reactive(defaultFilters())
function resetFilters() { Object.assign(filters, defaultFilters()) }

const filtered = computed(() => filterEntries(store.sorted, {
  ...filters,
  priceMinCents: parsePriceToCents(filters.priceMin) ?? undefined,
  priceMaxCents: parsePriceToCents(filters.priceMax) ?? undefined
}))
const filteredAmount = computed(() => sumCents(filtered.value.filter(entry => entry.status === 'active').map(entry => entry.price_cents)))
const { page, pageSize, totalPages, paginated, goToPage, resetPage } = usePagination(filtered, 25)
watch(filters, resetPage)

const daySummary = computed(() => summarizeByDay(store.entries).slice(0, 14))
const qualityItems = computed(() => {
  const q = store.quality
  return [
    { key: 'linked', ratio: q.linkedRatio, count: q.linked },
    { key: 'dated', ratio: q.datedRatio, count: q.dated },
    { key: 'exactDate', ratio: q.exactDateRatio, count: q.exactDate },
    { key: 'withQuantity', ratio: q.withQuantityRatio, count: q.withQuantity }
  ]
})

function percent(ratio) { return `${Math.round((ratio || 0) * 100)} %` }
function productName(id) { return productsById.value[id]?.name || '?' }
function userName(id) {
  if (!id) return ''
  if (id === auth.user?.id) return auth.user.fullName || auth.user.email || id
  return users.value[id]?.full_name || users.value[id]?.email || id.slice(0, 8)
}

async function refresh() {
  try {
    await Promise.all([store.fetchAll(), productsStore.fetchAll()])
    try {
      users.value = Object.fromEntries((await db.find('profiles')).map(user => [user.id, user]))
    } catch { users.value = {} }
  } catch (e) {
    toast.error(e.message)
  }
}

// ---------- Correction ----------
const correction = ref(null)
function openCorrection(entry) {
  modalError.value = ''
  correction.value = {
    id: entry.id,
    sale_date: entry.sale_date || '',
    sale_date_precision: entry.sale_date ? entry.sale_date_precision : 'jour',
    label: entry.label,
    price: (entry.price_cents / 100).toFixed(2).replace('.', ','),
    quantity: entry.quantity ?? '',
    source_ref: entry.source_ref || '',
    comment: entry.comment || '',
    reason: ''
  }
}
async function submitCorrection() {
  const { id, reason, ...changes } = correction.value
  saving.value = true
  modalError.value = ''
  try {
    await store.correct(id, { ...changes, sale_date_precision: changes.sale_date ? changes.sale_date_precision : undefined }, reason)
    correction.value = null
    toast.success(t('journal.saved'))
  } catch (e) {
    modalError.value = e instanceof SalesValidationError ? Object.values(e.errors).map(errorText).join(' ') : e.message
  } finally {
    saving.value = false
  }
}

// ---------- Annulation ----------
const cancelTarget = ref(null)
const cancelReason = ref('')
function openCancel(entry) { modalError.value = ''; cancelReason.value = ''; cancelTarget.value = entry }
async function submitCancel() {
  saving.value = true
  modalError.value = ''
  try {
    await store.cancel(cancelTarget.value.id, cancelReason.value)
    cancelTarget.value = null
    toast.success(t('journal.cancelled'))
  } catch (e) {
    modalError.value = e instanceof SalesValidationError ? Object.values(e.errors).map(errorText).join(' ') : e.message
  } finally {
    saving.value = false
  }
}

// ---------- Rapprochement ----------
const linkTarget = ref(null)
const linkSearch = ref('')
const linkSuggestions = computed(() => linkTarget.value ? suggestProducts(linkTarget.value.label, activeProducts.value) : [])
// Recherche dans la base (nom, DCI, laboratoire, code-barres…), pas dans la liste chargée.
const debouncedLinkSearch = useDebouncedRef(linkSearch, 300)
const linkSearchResults = ref([])
let linkSearchSeq = 0
watch(debouncedLinkSearch, async (term) => {
  const seq = ++linkSearchSeq
  if (normalizeSearchText(term).length < 2) { linkSearchResults.value = []; return }
  try {
    const rows = await productsStore.search(term)
    if (seq === linkSearchSeq) linkSearchResults.value = rows.filter(product => product.active !== 0 && product.active !== false).slice(0, 10)
  } catch (e) {
    if (seq === linkSearchSeq) { linkSearchResults.value = []; modalError.value = e.message }
  }
})
function openLink(entry) { modalError.value = ''; linkSearch.value = ''; linkTarget.value = entry }
async function applyLink(productId) {
  saving.value = true
  modalError.value = ''
  try {
    await store.linkProduct(linkTarget.value.id, productId)
    linkTarget.value = null
    toast.success(t('journal.saved'))
  } catch (e) {
    modalError.value = e instanceof SalesValidationError ? Object.values(e.errors).map(errorText).join(' ') : e.message
  } finally {
    saving.value = false
  }
}

// ---------- Historique ----------
const historyTarget = ref(null)
const historyItems = ref([])
async function openHistory(entry) {
  historyTarget.value = entry
  historyItems.value = []
  try { historyItems.value = await store.history(entry.id) } catch (e) { toast.error(e.message) }
}
function displayValue(field, value) {
  if (value === null || value === undefined || value === '') return '∅'
  if (field === 'price_cents') return formatCents(value)
  if (field === 'sale_date') return formatDay(value)
  if (field === 'product_id') return productName(value)
  if (field === 'sale_date_precision') return t(`journal.precisions.${value}`)
  if (field === 'status') return t(`journal.statuses.${value}`)
  return String(value)
}
function describeChanges(item) {
  const before = item.old_values ? JSON.parse(item.old_values) : {}
  const after = item.new_values ? JSON.parse(item.new_values) : {}
  return Object.keys(after).map(field => ({ field, from: displayValue(field, before[field]), to: displayValue(field, after[field]) }))
}

// ---------- Export ----------
function exportRows() {
  return entriesToExportRows(filtered.value, { productsById: productsById.value, usersById: users.value })
}
function exportCsv() {
  downloadFile(rowsToCsv(exportRows()), `journal-ventes_${fileStamp()}.csv`, 'text/csv;charset=utf-8')
}
async function exportXlsx() {
  const XLSX = await import('xlsx')
  const sheet = XLSX.utils.json_to_sheet(exportRows())
  const workbook = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(workbook, sheet, 'Journal')
  XLSX.writeFile(workbook, `journal-ventes_${fileStamp()}.xlsx`)
}

// ---------- Import ----------
const importOpen = ref(false)
const importing = ref(false)
const importPlan = ref(null)
function openImport() { modalError.value = ''; importPlan.value = null; importOpen.value = true }
function closeImport() { importOpen.value = false; importPlan.value = null }
async function readImport(event) {
  const file = event.target.files?.[0]
  if (!file) return
  importing.value = true
  modalError.value = ''
  importPlan.value = null
  try {
    importPlan.value = await store.prepareImport(file)
  } catch (e) {
    modalError.value = e.message
  } finally {
    importing.value = false
    event.target.value = ''
  }
}
async function confirmImport() {
  saving.value = true
  modalError.value = ''
  try {
    const batch = await store.commitImport(importPlan.value)
    toast.success(t('journal.imported', { count: batch.row_count }))
    closeImport()
  } catch (e) {
    modalError.value = e instanceof SalesValidationError ? Object.values(e.errors).map(errorText).join(' ') : e.message
  } finally {
    saving.value = false
  }
}

onMounted(async () => {
  await refresh()
  labelInput.value?.focus()
})
</script>

<style scoped>
.journal { display: grid; grid-template-columns: minmax(0, 1fr); gap: 20px; }
.panel { background: var(--surface, #fff); border: 1px solid var(--line); border-radius: var(--radius, 14px); padding: 18px 20px; box-shadow: var(--shadow); }
.panel-head h2 { margin: 0 0 4px; font-size: 1.15rem; }
.hint { margin: 0 0 10px; color: var(--muted); font-size: .88rem; }
.notice { margin: 12px 0 0; color: var(--muted); font-size: .82rem; }
.muted { color: var(--muted); }
.small-text { font-size: .78rem; }

.entry-form { display: grid; grid-template-columns: repeat(auto-fill, minmax(130px, 1fr)); gap: 10px 12px; align-items: end; }
.field { display: flex; flex-direction: column; gap: 4px; }
.field label { font-size: .78rem; font-weight: 600; color: var(--muted); }
.field input, .field select { padding: 9px 10px; border: 1px solid var(--line); border-radius: 8px; font-size: 1rem; background: var(--surface, #fff); color: var(--ink); }
.field input[aria-invalid='true'] { border-color: var(--danger); box-shadow: 0 0 0 2px rgba(220, 38, 38, .15); }
.date-field { grid-column: span 2; }
.label-field { grid-column: span 3; }
.comment-field { grid-column: span 2; }
.inline { display: flex; gap: 6px; }
.inline input { flex: 1; min-width: 0; }
.link-info { font-size: .78rem; color: var(--brand-ink); }
.text-button { background: none; border: none; padding: 0 4px; color: inherit; text-decoration: underline; cursor: pointer; font-size: inherit; }
.small { padding: 6px 10px; font-size: .85rem; }
.error-list { margin: 10px 0 0; padding-inline-start: 18px; color: var(--danger); font-size: .88rem; }

.filters { display: flex; flex-wrap: wrap; gap: 10px 14px; align-items: center; font-size: .85rem; }
.filters label { display: flex; align-items: center; gap: 6px; }
.filters input, .filters select { padding: 7px 8px; border: 1px solid var(--line); border-radius: 8px; }
.filters .search { flex: 1 1 260px; }
.price-filter { width: 80px; }
.checkbox input { width: auto; }
.toolbar-row { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 10px; margin: 14px 0 10px; }
.toolbar-actions { display: flex; flex-wrap: wrap; gap: 8px; }

.table-wrap { overflow-x: auto; }
.journal-table { width: 100%; border-collapse: collapse; }
.journal-table th, .journal-table td { padding: 9px 10px; border-bottom: 1px solid var(--line); text-align: start; vertical-align: top; }
.num { text-align: end !important; font-variant-numeric: tabular-nums; white-space: nowrap; }
.empty-cell { text-align: center !important; color: var(--muted); padding: 20px !important; }
tr.cancelled td { opacity: .55; text-decoration: line-through; }
tr.cancelled td.row-actions, tr.cancelled td:nth-child(7) { text-decoration: none; }
.tag { display: inline-block; margin-inline-start: 6px; padding: 1px 6px; border-radius: 999px; background: var(--warning-soft); color: var(--warning-ink); font-size: .72rem; }
.tag.linked { background: var(--brand-soft); color: var(--brand-ink); }
.comment { display: block; color: var(--muted); font-size: .78rem; }
.status { padding: 2px 8px; border-radius: 999px; font-size: .75rem; font-weight: 600; background: var(--brand-soft); color: var(--brand-ink); }
.status.annulee { background: var(--danger-soft); color: var(--danger); }
.row-actions { white-space: nowrap; }
.row-actions button { background: none; border: 1px solid var(--line); border-radius: 6px; padding: 3px 7px; margin-inline-end: 4px; cursor: pointer; }
.row-actions button.danger { color: var(--danger); }

.summary-grid { display: grid; grid-template-columns: minmax(0, 1.3fr) minmax(0, 1fr); gap: 24px; }
.summary-grid h3 { margin: 0 0 6px; }
.compact { width: 100%; border-collapse: collapse; font-size: .88rem; }
.compact th, .compact td { padding: 6px 8px; border-bottom: 1px solid var(--line); text-align: start; }
.quality { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; }
.quality li { display: grid; grid-template-columns: 1fr 120px 48px auto; gap: 8px; align-items: center; font-size: .9rem; }
.quality meter { width: 100%; }

.modal-form .grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.modal-form .grid-3 { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; }
.pick-list { list-style: none; padding: 0; margin: 0 0 12px; display: grid; gap: 6px; }
.pick-list li { display: flex; align-items: center; gap: 10px; justify-content: space-between; padding: 6px 8px; border: 1px solid var(--line); border-radius: 8px; }
.pick-list li span { flex: 1; }
.history-list { padding-inline-start: 20px; display: grid; gap: 10px; }
.changes { margin: 4px 0 0; padding-inline-start: 18px; font-size: .88rem; }
del { color: var(--danger); }
ins { color: var(--success); text-decoration: none; }
.ok { color: var(--success); font-weight: 600; }
.file-picker { display: inline-flex; gap: 8px; align-items: center; padding: 10px 14px; border: 1px dashed var(--line); border-radius: 10px; cursor: pointer; margin-bottom: 10px; }
.file-picker input { max-width: min(220px, 100%); min-width: 0; }

@media (max-width: 900px) {
  .summary-grid { grid-template-columns: 1fr; }
  .label-field, .date-field, .comment-field { grid-column: 1 / -1; }
  .modal-form .grid-3 { grid-template-columns: 1fr; }
}
</style>
