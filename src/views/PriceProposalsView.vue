<template>
  <div class="proposals-view">
    <div class="page-head">
      <div>
        <h2>{{ $t('pages.priceProposals') }}</h2>
        <p>{{ $t('catalogReview.intro') }}</p>
      </div>
      <button v-if="available" type="button" class="btn-secondary" :disabled="loading" @click="refresh">↻ {{ $t('actions.refresh') }}</button>
    </div>

    <p v-if="!available" class="card notice">{{ $t('catalogReview.unavailable') }}</p>
    <template v-else>
      <p v-if="!online" class="card notice warn" role="status">{{ $t('catalogReview.offline') }}</p>

      <div class="side-cards">
        <!-- Code-barres inconnu → Open Food Facts -->
        <form class="card tool" @submit.prevent="lookup">
          <h3>{{ $t('catalogReview.lookupTitle') }}</h3>
          <p class="hint">{{ $t('catalogReview.lookupHint') }}</p>
          <div class="inline">
            <input v-model.trim="barcode" inputmode="numeric" maxlength="14" :placeholder="$t('catalogReview.barcode')" :aria-label="$t('catalogReview.barcode')" />
            <button type="submit" class="btn-primary" :disabled="lookingUp || !barcode">{{ $t('catalogReview.lookupButton') }}</button>
          </div>
          <p v-if="lookupMessage" class="hint" role="status">
            {{ lookupMessage }}
            <a v-if="lookupPage" :href="lookupPage" target="_blank" rel="noopener noreferrer">{{ $t('catalogReview.openSource') }}</a>
          </p>
        </form>

        <!-- Base publique AMMPS -->
        <section class="card tool">
          <h3>{{ $t('catalogReview.syncTitle') }}</h3>
          <p class="hint">{{ syncText }}</p>
          <p v-if="syncState?.last_error" class="error">{{ $t('catalogReview.syncError', { error: syncState.last_error }) }}</p>
          <button v-if="canDecide" type="button" class="btn-secondary" :disabled="syncBusy || !online" @click="runSync">{{ $t('catalogReview.syncRun') }}</button>
        </section>
      </div>

      <div class="toolbar">
        <div class="tabs" role="tablist">
          <button
            v-for="tab in tabs" :key="tab" type="button" role="tab"
            :aria-selected="status === tab" :class="{ active: status === tab }" @click="setStatus(tab)"
          >{{ $t(`catalogReview.tabs.${tab}`) }}</button>
        </div>
        <select v-model="source" :aria-label="$t('catalogReview.source')">
          <option value="">{{ $t('catalogReview.sourceAll') }}</option>
          <option v-for="s in sources" :key="s" :value="s">{{ $t(`catalogReview.sources.${s}`) }}</option>
        </select>
      </div>

      <div v-if="status === 'pending' && canDecide && visible.length" class="card actions">
        <label class="check"><input type="checkbox" :checked="allSelected" @change="toggleAll($event.target.checked)" /> {{ $t('catalogReview.selectPage') }}</label>
        <span class="muted">{{ $t('catalogReview.selected', { n: selected.size }) }}</span>
        <input v-model="note" class="note" maxlength="200" :placeholder="$t('catalogReview.note')" :aria-label="$t('catalogReview.note')" />
        <button type="button" class="btn-primary" :disabled="busy || !selected.size" @click="decide('apply_now')">{{ $t('catalogReview.applyNow') }}</button>
        <button type="button" class="btn-secondary" :disabled="busy || !selected.size" :title="$t('catalogReview.afterStockHint')" @click="decide('after_stock')">{{ $t('catalogReview.afterStock') }}</button>
        <button type="button" class="btn-danger" :disabled="busy || !selected.size" @click="decide('reject')">{{ $t('catalogReview.reject') }}</button>
      </div>
      <p v-if="status === 'pending' && canDecide && visible.length" class="hint">{{ $t('catalogReview.afterStockHint') }}</p>

      <div v-if="loading" class="empty">{{ $t('common.loading') }}</div>
      <p v-else-if="error" class="error" role="alert">{{ error }}</p>
      <p v-else-if="!visible.length" class="card empty">{{ $t('catalogReview.empty') }}</p>
      <div v-else class="card table-wrap">
        <table class="table-pro">
          <thead>
            <tr>
              <th v-if="selectable" class="sel"></th>
              <th>{{ $t('catalogReview.product') }}</th>
              <th>{{ $t('catalogReview.source') }}</th>
              <th class="num">{{ $t('catalogReview.current') }}</th>
              <th class="num">{{ $t('catalogReview.proposed') }}</th>
              <th class="num">{{ $t('catalogReview.change') }}</th>
              <th class="num">{{ $t('catalogReview.stock') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="p in paginated" :key="p.id" :class="{ picked: selected.has(p.id) }">
              <td v-if="selectable" class="sel">
                <input type="checkbox" :checked="selected.has(p.id)" :aria-label="nameOf(p)" @change="toggle(p.id, $event.target.checked)" />
              </td>
              <td>
                <span class="pill" :class="p.kind === 'price' ? 'info' : 'warn'">{{ $t(`catalogReview.kinds.${p.kind}`) }}</span>
                <strong class="name">{{ nameOf(p) }}</strong>
                <small v-if="p.kind === 'new_product'" class="meta">
                  <template v-if="p.product_data?.laboratory">{{ $t('catalogReview.laboratory') }} : {{ p.product_data.laboratory }} · </template>
                  <template v-if="p.product_data?.barcode">{{ $t('catalogReview.barcode') }} : {{ p.product_data.barcode }}</template>
                </small>
                <small v-else-if="p.product" class="meta">{{ [p.product.dosage, p.product.presentation].filter(Boolean).join(' · ') }}</small>
                <small v-if="p.status === 'scheduled'" class="meta strong">{{ $t('catalogReview.oldStockLeft', { n: p.old_stock_remaining }) }}</small>
                <small v-if="p.note" class="meta">« {{ p.note }} »</small>
              </td>
              <td>
                {{ $te(`catalogReview.sources.${p.source}`) ? $t(`catalogReview.sources.${p.source}`) : p.source }}
                <small class="meta">{{ $t('catalogReview.observed', { date: formatDate(p.observed_at) }) }}</small>
                <a v-if="sourceLink(p)" :href="sourceLink(p)" target="_blank" rel="noopener noreferrer" class="meta">{{ $t('catalogReview.openSource') }}</a>
              </td>
              <td class="num">{{ p.current_ppv_cents ? formatCents(p.current_ppv_cents) : '—' }}</td>
              <td class="num"><strong>{{ p.proposed_ppv_cents ? formatCents(p.proposed_ppv_cents) : '—' }}</strong></td>
              <td class="num">
                <span v-if="changeOf(p) !== null" dir="ltr" class="pill" :class="changeOf(p) > 0 ? 'bad' : 'ok'">{{ changeOf(p) > 0 ? '+' : '' }}{{ changeOf(p) }} %</span>
                <span v-else>—</span>
              </td>
              <td class="num">{{ stockOf(p) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <Pagination
        v-if="!loading && !error && visible.length"
        :page="page" :total-pages="totalPages" :total-items="visible.length" :page-size="pageSize" :page-sizes="PAGE_SIZES"
        data-testid="proposals-pagination" @change="goToPage" @update:page-size="changePageSize"
      />
    </template>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useAuthStore } from '../stores/auth.js'
import { useTenantStore } from '../stores/tenant.js'
import { useToast } from '../composables/useToast.js'
import { usePagination } from '../composables/usePagination.js'
import Pagination from '../components/common/Pagination.vue'
import { formatCents } from '../utils/money.js'
import { formatDate } from '../utils/format.js'
import { OFF_SOURCE, isValidBarcode } from '../../supabase/functions/_shared/openFoodFacts.js'
import {
  catalogSyncStatus, catalogValidationAvailable, listProposals, lookupBarcode,
  priceChangePercent, reviewProposals, runCatalogSync
} from '../services/catalog/catalogValidation.js'

const { t } = useI18n()
const auth = useAuthStore()
const tenant = useTenantStore()
const toast = useToast()

const available = catalogValidationAvailable()
const tabs = ['pending', 'scheduled', 'applied', 'rejected']
const sources = ['ammps', 'delivery_note', 'openfoodfacts']
const status = ref('pending')
const source = ref('')
const proposals = ref([])
const loading = ref(false)
const busy = ref(false)
const error = ref('')
const note = ref('')
const selected = ref(new Set())

const barcode = ref('')
const lookingUp = ref(false)
const lookupMessage = ref('')
const lookupPage = ref('')
const syncState = ref(null)
const syncBusy = ref(false)

const online = ref(typeof navigator === 'undefined' ? true : navigator.onLine)
const setOnline = () => { online.value = navigator.onLine }

const canDecide = computed(() => auth.isSuperAdmin || auth.isManager || tenant.isOwnerOrManager)
const selectable = computed(() => status.value === 'pending' && canDecide.value)
const visible = computed(() => proposals.value.filter(p => !source.value || p.source === source.value))
// Une page à la fois : on ne valide pas un prix qu'on n'a pas eu sous les yeux.
const PAGE_SIZES = [10, 20, 50, 100]
const { page, pageSize, totalPages, paginated, goToPage, resetPage } = usePagination(visible, 20)
function changePageSize(size) {
  pageSize.value = size
  resetPage()
}
const allSelected = computed(() => paginated.value.length > 0 && paginated.value.every(p => selected.value.has(p.id)))

const syncText = computed(() => {
  const s = syncState.value
  if (!s) return t('catalogReview.syncNever')
  if (s.phase === 'fetch' && s.total_pages) return t('catalogReview.syncProgress', { page: s.next_page, total: s.total_pages })
  if (s.pass_finished_at) return t('catalogReview.syncIdle', { date: formatDate(s.pass_finished_at) })
  return t('catalogReview.syncNever')
})

const nameOf = p => p.product?.name || p.product_data?.name || p.product_data?.ammps_name || '—'
const changeOf = p => priceChangePercent(p.current_ppv_cents, p.proposed_ppv_cents)
function stockOf(p) {
  if (p.kind !== 'price') return '—'
  const stock = p.product?.stock
  return stock === null || stock === undefined ? t('catalogReview.stockUnknown') : stock
}
function sourceLink(p) {
  const code = p.source === 'openfoodfacts' ? (p.product_data?.barcode || String(p.source_ref || '').replace(/^off:/, '')) : null
  return code ? OFF_SOURCE.pageUrl(code) : (p.product_data?.notice_url || null)
}

async function ensureOrganization() {
  if (!tenant.organization && auth.user?.id) await tenant.fetchCurrentOrganization(auth.user.id)
}

async function refresh() {
  if (!available) return
  loading.value = true
  error.value = ''
  try {
    await ensureOrganization()
    proposals.value = await listProposals(tenant.organizationId, { status: status.value })
    selected.value = new Set()
  } catch (e) {
    error.value = e.message
  } finally {
    loading.value = false
  }
  loadSyncState()
}

async function loadSyncState() {
  try { syncState.value = await catalogSyncStatus() } catch { syncState.value = null }
}

function setStatus(tab) { status.value = tab }
watch(status, () => { resetPage(); refresh() })
// Autre source : retour à la première page, et une ligne cachée ne reste pas sélectionnée.
watch(source, () => {
  resetPage()
  const shown = new Set(visible.value.map(p => p.id))
  selected.value = new Set([...selected.value].filter(id => shown.has(id)))
})

function toggle(id, on) {
  const next = new Set(selected.value)
  if (on) next.add(id); else next.delete(id)
  selected.value = next
}
function toggleAll(on) {
  const next = new Set(selected.value)
  for (const p of paginated.value) {
    if (on) next.add(p.id); else next.delete(p.id)
  }
  selected.value = next
}

async function decide(decision) {
  busy.value = true
  try {
    const results = await reviewProposals([...selected.value], decision, note.value)
    const counts = {}
    for (const r of results) {
      const key = ['apply_now', 'after_stock', 'reject', 'stock_unknown', 'forbidden', 'not_a_price'].includes(r.result) ? r.result : 'other'
      counts[key] = (counts[key] || 0) + 1
    }
    const summary = Object.entries(counts).map(([key, n]) => `${n} ${t(`catalogReview.results.${key}`)}`).join(' · ')
    const problems = (counts.stock_unknown || 0) + (counts.forbidden || 0) + (counts.not_a_price || 0)
    if (problems) toast.info(summary, 6000)
    else toast.success(summary)
    note.value = ''
    await refresh()
  } catch (e) {
    toast.error(e.message)
  } finally {
    busy.value = false
  }
}

async function lookup() {
  lookupMessage.value = ''
  lookupPage.value = ''
  if (!isValidBarcode(barcode.value)) { lookupMessage.value = t('catalogReview.lookupInvalid'); return }
  lookingUp.value = true
  try {
    await ensureOrganization()
    const result = await lookupBarcode(tenant.organizationId, barcode.value)
    if (result.status === 'known') lookupMessage.value = t('catalogReview.lookupKnown', { name: result.product?.name || '' })
    else if (result.status === 'proposed') lookupMessage.value = t('catalogReview.lookupProposed', { name: result.proposal?.product_data?.name || '' })
    else if (result.status === 'already_proposed') lookupMessage.value = t('catalogReview.lookupAlready')
    else lookupMessage.value = t('catalogReview.lookupNotFound')
    lookupPage.value = result.status === 'known' ? '' : OFF_SOURCE.pageUrl(barcode.value)
    if (result.status === 'proposed' && status.value === 'pending') await refresh()
  } catch (e) {
    lookupMessage.value = e.message
  } finally {
    lookingUp.value = false
  }
}

async function runSync() {
  syncBusy.value = true
  try {
    await ensureOrganization()
    await runCatalogSync(tenant.organizationId)
    toast.success(t('catalogReview.syncStarted'))
    await loadSyncState()
  } catch (e) {
    toast.error(e.message)
  } finally {
    syncBusy.value = false
  }
}

onMounted(() => {
  window.addEventListener('online', setOnline)
  window.addEventListener('offline', setOnline)
  refresh()
})
onBeforeUnmount(() => {
  window.removeEventListener('online', setOnline)
  window.removeEventListener('offline', setOnline)
})
</script>

<style scoped>
.notice { padding: 14px 16px; margin-bottom: 14px; }
.notice.warn { background: var(--warning-soft); color: var(--warning-ink); }
.side-cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 12px; margin-bottom: 16px; }
.tool { padding: 14px 16px; }
.tool h3 { margin: 0 0 4px; font-size: 1rem; }
.hint { color: var(--muted); font-size: .85rem; margin: 4px 0 8px; }
.inline { display: flex; gap: 8px; }
.inline input { flex: 1; min-width: 0; padding: 9px 11px; border: 1px solid var(--line-strong); border-radius: var(--radius-sm); background: var(--surface); color: var(--ink); font: inherit; }
.toolbar { display: flex; gap: 12px; align-items: center; justify-content: space-between; flex-wrap: wrap; margin-bottom: 12px; }
.toolbar select { padding: 8px 10px; border: 1px solid var(--line-strong); border-radius: var(--radius-sm); background: var(--surface); color: var(--ink); font: inherit; }
.tabs { display: flex; gap: 4px; flex-wrap: wrap; background: var(--surface-2); padding: 4px; border-radius: var(--radius-sm); }
.tabs button { border: 0; background: transparent; color: var(--muted); padding: 7px 12px; border-radius: 6px; font: inherit; font-weight: 600; cursor: pointer; }
.tabs button.active { background: var(--surface); color: var(--ink); box-shadow: var(--shadow); }
.actions { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; padding: 10px 14px; margin-bottom: 4px; }
.actions .note { flex: 1; min-width: 160px; padding: 8px 10px; border: 1px solid var(--line-strong); border-radius: var(--radius-sm); background: var(--surface); color: var(--ink); font: inherit; }
.check { display: inline-flex; gap: 6px; align-items: center; font-weight: 600; }
.muted { color: var(--muted); font-size: .85rem; }
.table-wrap { overflow-x: auto; }
.sel { width: 36px; }
.name { display: block; margin-top: 4px; }
.meta { display: block; color: var(--muted); font-size: .78rem; margin-top: 2px; }
.meta.strong { color: var(--warning-ink); font-weight: 600; }
tr.picked td { background: var(--info-soft); }
.empty { padding: 18px; color: var(--muted); }
.error { color: var(--danger-ink); }
</style>
