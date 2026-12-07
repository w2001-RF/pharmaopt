<template>
  <div class="sales">
    <div class="page-head">
      <div>
        <h2>{{ $t('sales.title') }}</h2>
        <p>{{ $t('sales.subtitle') }}</p>
      </div>
      <div class="head-actions">
        <button class="btn-secondary" type="button" :disabled="store.loading" @click="refresh"><AppIcon name="refresh" :size="18" /> {{ $t('actions.refresh') }}</button>
        <router-link to="/invoices/new" class="btn-primary"><AppIcon name="register" :size="18" /> {{ $t('nav.newSale') }}</router-link>
      </div>
    </div>

    <div class="kpis">
      <div class="card kpi"><span>{{ $t('sales.kpi.count') }}</span><strong data-testid="kpi-count">{{ kpi.count }}</strong></div>
      <div class="card kpi"><span>{{ $t('sales.kpi.revenue') }}</span><strong>{{ formatMoney(kpi.revenue) }}</strong></div>
      <div class="card kpi"><span>{{ $t('sales.kpi.collected') }}</span><strong>{{ formatMoney(kpi.collected) }}</strong></div>
      <div class="card kpi"><span>{{ $t('sales.kpi.outstanding') }}</span><strong :class="{ warn: kpi.outstanding > 0 }">{{ formatMoney(kpi.outstanding) }}</strong></div>
    </div>

    <div class="card">
      <div class="toolbar">
        <label class="search">
          <AppIcon name="search" :size="18" />
          <input v-model="search" type="search" :placeholder="$t('sales.search')" :aria-label="$t('sales.search')" @input="resetPage" />
        </label>
        <div class="seg" role="group" :aria-label="$t('sales.period')">
          <button v-for="p in periods" :key="p" type="button" :class="{ on: period === p }" @click="period = p; resetPage()">{{ $t(`sales.periods.${p}`) }}</button>
        </div>
        <select v-model="statusFilter" class="select" :aria-label="$t('invoicesView.status')" @change="resetPage">
          <option value="">{{ $t('common.allStatuses') }}</option>
          <option value="paid">{{ $t('status.paid') }}</option>
          <option value="pending">{{ $t('status.pending') }}</option>
          <option value="cancelled">{{ $t('status.cancelled') }}</option>
        </select>
      </div>

      <div v-if="store.loading" class="empty">{{ $t('common.loading') }}</div>
      <div v-else-if="!filtered.length" class="empty">
        <AppIcon name="receipt" :size="32" />
        <p>{{ $t('invoicesView.noInvoices') }}</p>
      </div>
      <div v-else class="table-scroll">
        <table class="table-pro" data-testid="sales-table">
          <thead>
            <tr>
              <th>{{ $t('invoicesView.invoiceNumber') }}</th>
              <th>{{ $t('invoicesView.date') }}</th>
              <th>{{ $t('invoicesView.client') }}</th>
              <th class="hide-sm">{{ $t('invoicesView.createdBy') }}</th>
              <th class="hide-sm">{{ $t('pos.paymentMethod') }}</th>
              <th class="num">{{ $t('invoicesView.total') }}</th>
              <th>{{ $t('invoicesView.status') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="inv in paginated" :key="inv.id" class="clickable" tabindex="0" @click="open(inv)" @keydown.enter="open(inv)">
              <td><strong class="mono">{{ inv.invoice_number }}</strong></td>
              <td class="nowrap">{{ formatDate(inv.created_at) }}</td>
              <td dir="auto">{{ inv.customer_name || $t('register.walkIn') }}</td>
              <td class="hide-sm">{{ inv.agent_name || '—' }}</td>
              <td class="hide-sm">{{ methodLabel(inv.payment_method) }}</td>
              <td class="num" :class="{ struck: inv.status === 'cancelled' }"><strong>{{ formatMoney(inv.total_amount) }}</strong></td>
              <td><span class="pill" :class="statusClass(inv.status)">{{ $t(`status.${inv.status}`) }}</span></td>
            </tr>
          </tbody>
        </table>
      </div>
      <Pagination
        :page="page" :total-pages="totalPages" :total-items="filtered.length" :page-size="pageSize" :page-sizes="[10, 20, 50]"
        @change="goToPage" @update:page-size="size => { pageSize = size; resetPage() }"
      />
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { useInvoicesStore } from '../stores/invoices.js'
import { usePagination } from '../composables/usePagination.js'
import Pagination from '../components/common/Pagination.vue'
import AppIcon from '../components/common/AppIcon.vue'
import { formatDate, formatMoney } from '../utils/format.js'

const store = useInvoicesStore()
const router = useRouter()
const { t, te } = useI18n()
const search = ref('')
const statusFilter = ref('')
const periods = ['today', 'week', 'all']
const period = ref('today')

onMounted(() => store.fetchAll())
const refresh = () => store.fetchAll()

const startOf = p => {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  if (p === 'week') d.setDate(d.getDate() - 6)
  return p === 'all' ? null : d
}
const inPeriod = computed(() => {
  const from = startOf(period.value)
  return store.items.filter(inv => !from || new Date(inv.created_at) >= from)
})
const filtered = computed(() => {
  const q = search.value.trim().toLowerCase()
  return inPeriod.value.filter(inv =>
    (!statusFilter.value || inv.status === statusFilter.value) &&
    (!q || [inv.invoice_number, inv.customer_name, inv.agent_name].some(f => String(f || '').toLowerCase().includes(q)))
  )
})
const kpi = computed(() => {
  const valid = inPeriod.value.filter(inv => inv.status !== 'cancelled')
  const sum = (list, key) => Math.round(list.reduce((s, i) => s + Number(i[key] || 0), 0) * 100) / 100
  const revenue = sum(valid, 'total_amount')
  const collected = sum(valid, 'paid_amount')
  return { count: valid.length, revenue, collected, outstanding: Math.max(0, Math.round((revenue - collected) * 100) / 100) }
})
const { page, pageSize, totalPages, paginated, goToPage, resetPage } = usePagination(filtered, 20)

const statusClass = s => ({ paid: 'ok', pending: 'warn', cancelled: 'bad' }[s] || 'muted')
const methodLabel = m => (m && te(`register.methods.${m}`) ? t(`register.methods.${m}`) : (m || '—'))
const open = inv => router.push(`/invoices/${inv.id}`)
</script>

<style scoped>
.head-actions { display: flex; gap: 8px; flex-wrap: wrap; }
.head-actions a { text-decoration: none; }
.kpi strong.warn { color: var(--warning); }
.toolbar { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; padding: 14px; border-bottom: 1px solid var(--line); }
.search { flex: 1 1 260px; display: flex; align-items: center; gap: 8px; height: 40px; padding: 0 12px; border: 1px solid var(--line-strong); border-radius: var(--radius-sm); color: var(--muted); background: var(--surface); }
.search input { flex: 1; min-width: 0; border: 0; outline: 0; background: transparent; color: var(--ink); }
.seg { display: inline-flex; border: 1px solid var(--line-strong); border-radius: var(--radius-sm); overflow: hidden; }
.seg button { border: 0; padding: 0 14px; height: 38px; background: var(--surface); color: var(--muted); font-weight: 600; cursor: pointer; }
.seg button.on { background: var(--ink); color: var(--surface); }
.select { height: 40px; padding: 0 10px; border: 1px solid var(--line-strong); border-radius: var(--radius-sm); background: var(--surface); color: var(--ink); }
.table-scroll { overflow-x: auto; }
.clickable { cursor: pointer; }
.mono { font-variant-numeric: tabular-nums; font-size: .86rem; unicode-bidi: isolate; direction: ltr; }
.kpi strong, .table-pro .num { unicode-bidi: isolate; direction: ltr; }
.nowrap { white-space: nowrap; }
.struck strong { text-decoration: line-through; color: var(--muted); }
.empty { display: grid; justify-items: center; gap: 6px; padding: 48px 16px; color: var(--muted); }
.empty p { margin: 0; }
:deep(.pagination) { padding: 12px 14px; }
@media (max-width: 720px) { .hide-sm { display: none; } }
</style>
