<template>
  <div class="dashboard">
    <section class="welcome-band">
      <div>
        <p class="eyebrow">{{ $t('pages.dashboard') }}</p>
        <h2>{{ $t('dashboard.greeting', { name: auth.user?.fullName }) }} <span aria-hidden="true">👋</span></h2>
        <p class="welcome-copy">{{ $t('dashboard.welcomeCopy') }}</p>
      </div>
      <div class="welcome-actions">
        <router-link v-if="pos" to="/invoices/new" class="welcome-action new-sale" data-testid="dashboard-new-sale">
          <AppIcon name="register" :size="22" /> {{ $t('nav.newSale') }} <kbd>F1</kbd>
        </router-link>
        <router-link to="/journal" class="welcome-action">✍️ {{ $t('dashboard.enterSales') }}</router-link>
        <router-link v-if="legacySales && !pos" to="/invoices/new" class="welcome-action">➕ {{ $t('dashboard.createInvoice') }}</router-link>
      </div>
    </section>
    <div v-if="backupReminder" class="backup-reminder" role="note">
      <span>💾 {{ backupReminder }}</span>
      <router-link to="/backup">{{ $t('dashboard.backupAction') }}</router-link>
    </div>
    <!-- Caisse (pharmacien) : chiffres du jour, du mois, 7 derniers jours, modes de paiement, meilleures ventes. -->
    <section v-if="showSales" class="kpi-section" data-testid="dashboard-sales" :aria-busy="loading">
      <div class="section-title">
        <h3>{{ $t('dashboard.kpi.salesTitle') }}</h3>
        <button type="button" class="refresh" :disabled="loading" @click="refreshDashboard">↻ {{ $t('actions.refresh') }}</button>
      </div>
      <div class="kpi-grid">
        <article class="kpi-tile primary" data-testid="kpi-today-revenue">
          <span class="k-label">{{ $t('dashboard.kpi.todayRevenue') }}</span>
          <strong class="k-value"><bdi dir="ltr">{{ formatCents(sales.today.revenueCents) }}</bdi></strong>
          <span class="k-note" :class="trendClass">
            <template v-if="sales.today.change === null">{{ $t('dashboard.kpi.noComparison') }}</template>
            <template v-else><bdi dir="ltr">{{ sales.today.change > 0 ? '+' : '' }}{{ sales.today.change }} %</bdi> {{ $t('dashboard.kpi.vsYesterday') }}</template>
          </span>
        </article>
        <article class="kpi-tile" data-testid="kpi-today-tickets">
          <span class="k-label">{{ $t('dashboard.kpi.todayTickets') }}</span>
          <strong class="k-value">{{ sales.today.tickets }}</strong>
          <span class="k-note">{{ $t('dashboard.kpi.yesterdayTickets', { count: sales.yesterday.tickets }) }}</span>
        </article>
        <article class="kpi-tile" data-testid="kpi-basket">
          <span class="k-label">{{ $t('dashboard.kpi.avgBasket') }}</span>
          <strong class="k-value"><bdi dir="ltr">{{ formatCents(sales.today.avgBasketCents) }}</bdi></strong>
          <span class="k-note">{{ $t('dashboard.kpi.monthAvg') }} <bdi dir="ltr">{{ formatCents(sales.month.avgBasketCents) }}</bdi></span>
        </article>
        <article class="kpi-tile" data-testid="kpi-discounts">
          <span class="k-label">{{ $t('dashboard.kpi.discounts') }}</span>
          <strong class="k-value"><bdi dir="ltr">{{ formatCents(sales.today.discountCents) }}</bdi></strong>
          <span class="k-note">{{ $t('dashboard.kpi.thisMonth') }} <bdi dir="ltr">{{ formatCents(sales.month.discountCents) }}</bdi></span>
        </article>
        <article class="kpi-tile" data-testid="kpi-month-revenue">
          <span class="k-label">{{ $t('dashboard.kpi.monthRevenue', { month: monthLabel }) }}</span>
          <strong class="k-value"><bdi dir="ltr">{{ formatCents(sales.month.revenueCents) }}</bdi></strong>
          <span class="k-note">{{ $t('dashboard.kpi.tickets', { count: sales.month.tickets }) }}</span>
        </article>
        <router-link to="/invoices" class="kpi-tile" :class="{ warn: sales.outstanding.count }" data-testid="kpi-outstanding">
          <span class="k-label">{{ $t('dashboard.kpi.outstanding') }}</span>
          <strong class="k-value"><bdi dir="ltr">{{ formatCents(sales.outstanding.cents) }}</bdi></strong>
          <span class="k-note">{{ $t('dashboard.kpi.outstandingCount', { count: sales.outstanding.count }) }}</span>
        </router-link>
        <router-link to="/invoices" class="kpi-tile" data-testid="kpi-cancelled">
          <span class="k-label">{{ $t('dashboard.kpi.cancelled') }}</span>
          <strong class="k-value">{{ sales.month.cancelled }}</strong>
          <span class="k-note"><bdi dir="ltr">{{ formatCents(sales.month.cancelledCents) }}</bdi> · {{ $t('dashboard.kpi.thisMonthShort') }}</span>
        </router-link>
        <article class="kpi-tile" data-testid="kpi-returns">
          <span class="k-label">{{ $t('dashboard.kpi.returned') }}</span>
          <strong class="k-value">{{ sales.month.returnedUnits }}</strong>
          <span class="k-note">{{ $t('dashboard.kpi.returnedNote') }}</span>
        </article>
      </div>

      <div class="panels">
        <article class="panel chart-panel" data-testid="kpi-week-chart">
          <h4>{{ $t('dashboard.kpi.weekTitle') }}</h4>
          <p class="panel-sub">{{ $t('dashboard.kpi.weekTotal') }} <strong><bdi dir="ltr">{{ formatCents(weekTotal) }}</bdi></strong></p>
          <div class="bars" role="img" :aria-label="weekSummary">
            <div v-for="(d, i) in sales.week" :key="d.day" class="bar-col" :class="{ today: i === sales.week.length - 1 }">
              <span v-if="i === sales.week.length - 1 && d.revenueCents" class="bar-value"><bdi dir="ltr">{{ formatCents(d.revenueCents) }}</bdi></span>
              <span
                class="bar" tabindex="0"
                :style="{ height: barHeight(d.revenueCents) }"
                :title="`${dayLabel(d.day)} — ${formatCents(d.revenueCents)} · ${$t('dashboard.kpi.tickets', { count: d.tickets })}`"
                :aria-label="`${dayLabel(d.day)} : ${formatCents(d.revenueCents)}, ${$t('dashboard.kpi.tickets', { count: d.tickets })}`"
              ></span>
              <span class="bar-day">{{ dayLabel(d.day, true) }}</span>
            </div>
          </div>
        </article>

        <article class="panel" data-testid="kpi-payments">
          <h4>{{ $t('dashboard.kpi.paymentsTitle') }}</h4>
          <p v-if="!sales.today.tickets" class="empty">{{ $t('dashboard.kpi.noSaleToday') }}</p>
          <ul v-else class="ranked">
            <li v-for="m in paymentRows" :key="m.method">
              <span class="r-name">{{ $t(`register.methods.${m.method}`) }}</span>
              <span class="r-value"><bdi dir="ltr">{{ formatCents(m.cents) }}</bdi></span>
              <span class="r-track" aria-hidden="true"><span class="r-fill" :style="{ width: m.share + '%' }"></span></span>
            </li>
          </ul>
        </article>

        <article class="panel" data-testid="kpi-top-products">
          <h4>{{ $t('dashboard.kpi.topTitle', { month: monthLabel }) }}</h4>
          <p v-if="!sales.topProducts.length" class="empty">{{ $t('dashboard.kpi.noSaleMonth') }}</p>
          <ol v-else class="ranked">
            <li v-for="p in topRows" :key="p.productId || p.name">
              <span class="r-name" dir="auto">{{ p.name }}</span>
              <span class="r-value"><bdi dir="ltr">{{ formatCents(p.revenueCents) }}</bdi> <small>· {{ $t('dashboard.kpi.units', { count: p.units }) }}</small></span>
              <span class="r-track" aria-hidden="true"><span class="r-fill" :style="{ width: p.share + '%' }"></span></span>
            </li>
          </ol>
        </article>
      </div>
    </section>

    <!-- Journal des ventes : activité et qualité des données saisies. -->
    <section class="kpi-section" data-testid="dashboard-journal">
      <div class="section-title"><h3>{{ $t('dashboard.kpi.journalTitle') }}</h3><router-link to="/journal">{{ $t('dashboard.enterSales') }} →</router-link></div>
      <div class="kpi-grid">
        <router-link to="/journal" class="kpi-tile">
          <span class="k-label">{{ $t('dashboard.journalToday') }}</span>
          <strong class="k-value">{{ journal.todayLines }}</strong>
          <span class="k-note"><bdi dir="ltr">{{ formatCents(journal.todayAmount) }}</bdi> {{ $t('dashboard.kpi.recorded') }}</span>
        </router-link>
        <router-link to="/journal" class="kpi-tile">
          <span class="k-label">{{ $t('dashboard.kpi.journalMonth', { month: monthLabel }) }}</span>
          <strong class="k-value">{{ journal.monthLines }}</strong>
          <span class="k-note"><bdi dir="ltr">{{ formatCents(journal.monthAmount) }}</bdi> {{ $t('dashboard.kpi.recorded') }}</span>
        </router-link>
        <router-link to="/journal" class="kpi-tile" :class="{ warn: journal.unlinked }">
          <span class="k-label">{{ $t('dashboard.journalUnlinked') }}</span>
          <strong class="k-value">{{ journal.unlinked }}</strong>
          <span class="k-note">{{ $t('dashboard.kpi.ofLines', { count: journal.total }) }}</span>
        </router-link>
        <router-link to="/journal" class="kpi-tile" :class="{ warn: journal.undated }">
          <span class="k-label">{{ $t('dashboard.kpi.undated') }}</span>
          <strong class="k-value">{{ journal.undated }}</strong>
          <span class="k-note">{{ $t('dashboard.kpi.approximate', { count: journal.approximate }) }}</span>
        </router-link>
      </div>
    </section>

    <!-- Catalogue : informations requises encore manquantes sur les fiches. -->
    <section v-if="auth.isManager" class="kpi-section" data-testid="dashboard-catalog">
      <div class="section-title"><h3>{{ $t('dashboard.kpi.catalogTitle') }}</h3><router-link to="/products">{{ $t('dashboard.manageProducts') }} →</router-link></div>
      <p class="section-hint">{{ $t('dashboard.kpi.catalogHint', { count: catalog.total }) }}</p>
      <ul class="todo-grid">
        <li v-for="row in catalogRows" :key="row.key" :class="{ ok: !row.count, bad: row.bad && row.count }" :data-testid="`todo-${row.key}`">
          <router-link to="/products">
            <strong>{{ row.count }}</strong>
            <span>{{ $t(`dashboard.kpi.todo.${row.key}`) }}</span>
          </router-link>
        </li>
      </ul>
    </section>

    <div v-if="legacySales" class="stats-grid">
      <div v-if="legacySales" class="stat-card">
        <div class="stat-icon">🧾</div>
        <div class="stat-info">
          <div class="stat-value">{{ stats.invoices }}</div>
          <div class="stat-label">{{ $t('dashboard.invoices') }}</div>
        </div>
      </div>
      <div v-if="legacySales" class="stat-card highlight">
        <div class="stat-icon">💰</div>
        <div class="stat-info">
          <div class="stat-value"><bdi dir="ltr">{{ formatMoney(stats.totalRevenue) }}</bdi></div>
          <div class="stat-label">{{ $t('dashboard.revenue') }}</div>
        </div>
      </div>
      <div v-if="legacySales" class="stat-card">
        <div class="stat-icon">👥</div>
        <div class="stat-info"><div class="stat-value">{{ stats.clients }}</div><div class="stat-label">{{ $t('dashboard.clients') }}</div></div>
      </div>
      <div v-if="legacySales" class="stat-card">
        <div class="stat-icon">⏳</div>
        <div class="stat-info"><div class="stat-value">{{ stats.pending }}</div><div class="stat-label">{{ $t('dashboard.pending') }}</div></div>
      </div>
    </div>
    <div class="quick-actions">
      <router-link v-if="pos" to="/invoices/new" class="action-card action-sale">
        <span class="action-icon"><AppIcon name="register" :size="24" /></span>
        <span>{{ $t('nav.newSale') }}</span>
      </router-link>
      <router-link to="/journal" class="action-card">
        <span class="action-icon">✍️</span>
        <span>{{ $t('dashboard.enterSales') }}</span>
      </router-link>
      <router-link v-if="legacySales && !pos" to="/invoices/new" class="action-card">
        <span class="action-icon">➕</span>
        <span>{{ $t('dashboard.createInvoice') }}</span>
      </router-link>
      <router-link v-if="auth.isManager" to="/products" class="action-card">
        <span class="action-icon">📦</span>
        <span>{{ $t('dashboard.manageProducts') }}</span>
      </router-link>
      <router-link v-if="legacySales" to="/invoices" class="action-card">
        <span class="action-icon">📋</span>
        <span>{{ $t('dashboard.history') }}</span>
      </router-link>
      <router-link v-if="legacySales && auth.isManager" to="/clients" class="action-card">
        <span class="action-icon">👥</span><span>{{ $t('dashboard.manageClients') }}</span>
      </router-link>
      <router-link v-if="legacySales && auth.isManager" to="/reports" class="action-card">
        <span class="action-icon">📊</span><span>{{ $t('nav.reports') }}</span>
      </router-link>
    </div>
    <section v-if="auth.isManager && lowStockProducts.length" class="history low-stock-alert">
      <div class="section-head"><h3>⚠️ {{ $t('dashboard.lowStock') }}</h3><router-link to="/products">{{ $t('actions.viewAll') }}</router-link></div>
      <div class="invoice-list">
        <router-link v-for="product in lowStockProducts" :key="product.id" to="/products" class="invoice-row">
          <span><strong>{{ product.name }}</strong></span>
          <span>{{ product.stock }} {{ $t('productsView.inStock') }}</span>
        </router-link>
      </div>
    </section>
    <section v-if="legacySales" class="history">
      <div class="section-head"><h3>{{ $t('actions.recent') }}</h3><div class="section-actions"><button type="button" :disabled="loading" :title="$t('actions.refresh')" @click="refreshDashboard">↻ {{ $t('actions.refresh') }}</button><router-link to="/invoices">{{ $t('actions.viewAll') }}</router-link></div></div>
      <div v-if="recentInvoices.length === 0" class="empty">{{ $t('dashboard.noInvoices') }}</div>
      <div v-else class="invoice-list">
        <router-link v-for="invoice in recentInvoices" :key="invoice.id" :to="`/invoices/${invoice.id}`" class="invoice-row">
          <span><strong>{{ invoice.invoice_number }}</strong><small>{{ invoice.customer_name || $t('dashboard.unknownClient') }}</small></span>
          <span>{{ formatMoney(invoice.total_amount) }}</span>
          <span class="status" :class="invoice.status">{{ statusLabel(invoice.status) }}</span>
        </router-link>
      </div>
    </section>
  </div>
</template>

<script setup>
import { APP_CONFIG, STORAGE_KEYS, BACKUP_REMINDER_DAYS } from '../config/index.js'
import { formatCents } from '../utils/money.js'
import { ref, computed, onMounted } from 'vue'
import { useAuthStore } from '../stores/auth.js'
import { db } from '../services/database/index.js'
import { productListSelect } from '../services/catalog/productImage.js'
import { isLowStock } from '../stores/products.js'
import { formatMoney } from '../utils/format.js'
import { useI18n } from 'vue-i18n'
import AppIcon from '../components/common/AppIcon.vue'
import { PAYMENT_METHODS, catalogKpis, journalKpis, salesKpis } from '../services/dashboard/dashboardKpis.js'

const auth = useAuthStore()
const { t, locale } = useI18n()
const legacySales = APP_CONFIG.features.legacySales
const pos = APP_CONFIG.features.pos
// Chiffres de caisse : réservés au pharmacien responsable.
const showSales = computed(() => pos && auth.isManager)

const journal = ref(journalKpis([]))
const sales = ref(salesKpis({ invoices: [] }))
const catalog = ref(catalogKpis([]))
const stats = ref({ clients: 0, invoices: 0, pending: 0, totalRevenue: 0 })
const recentInvoices = ref([])
const lowStockProducts = ref([])
const loading = ref(false)

const dateLocale = computed(() => (locale.value === 'ar' ? 'ar-MA-u-nu-latn' : 'fr-FR'))
const monthLabel = computed(() => new Date().toLocaleDateString(dateLocale.value, { month: 'long' }))
const dayLabel = (iso, short = false) => new Date(`${iso}T12:00:00`).toLocaleDateString(dateLocale.value, short ? { weekday: 'short' } : { weekday: 'long', day: 'numeric', month: 'long' })

const trendClass = computed(() => {
  const change = sales.value.today.change
  return change === null || change === 0 ? '' : change > 0 ? 'up' : 'down'
})
const weekTotal = computed(() => sales.value.week.reduce((sum, d) => sum + d.revenueCents, 0))
const weekMax = computed(() => Math.max(0, ...sales.value.week.map(d => d.revenueCents)))
const barHeight = cents => (weekMax.value ? `${Math.max(cents ? 4 : 0, Math.round((cents / weekMax.value) * 100))}%` : '0%')
const weekSummary = computed(() => sales.value.week.map(d => `${dayLabel(d.day)} : ${formatCents(d.revenueCents)}`).join(' ; '))

const withShare = (rows, key) => {
  const max = Math.max(0, ...rows.map(r => r[key]))
  return rows.map(r => ({ ...r, share: max ? Math.round((r[key] / max) * 100) : 0 }))
}
const paymentRows = computed(() => withShare(
  PAYMENT_METHODS.map(method => ({ method, cents: sales.value.paymentsToday[method] })).filter(r => r.cents > 0).sort((a, b) => b.cents - a.cents),
  'cents'
))
const topRows = computed(() => withShare(sales.value.topProducts, 'revenueCents'))

// bad : anomalie à corriger (pas seulement une information à compléter).
const catalogRows = computed(() => [
  { key: 'negativeStock', count: catalog.value.negativeStock, bad: true },
  { key: 'lowStock', count: catalog.value.lowStock, bad: true },
  { key: 'missingPrice', count: catalog.value.missingPrice, bad: true },
  { key: 'missingBarcode', count: catalog.value.missingBarcode },
  { key: 'unknownStock', count: catalog.value.unknownStock },
  { key: 'missingCategory', count: catalog.value.missingCategory },
  { key: 'oldReferencePrice', count: catalog.value.oldReferencePrice }
])

const backupReminder = computed(() => {
  if (!auth.isManager || !db.backupFormat) return ''
  const last = localStorage.getItem(STORAGE_KEYS.lastBackup)
  if (!last) return t('dashboard.backupNever')
  const days = Math.floor((Date.now() - new Date(last).getTime()) / 86400000)
  return days >= BACKUP_REMINDER_DAYS ? t('dashboard.backupOld', { days }) : ''
})

onMounted(refreshDashboard)

async function refreshDashboard() {
  loading.value = true
  try {
    const now = new Date()
    journal.value = journalKpis((await db.find('sales_entries')) || [], now)
    // Sans les photos complètes : le tableau de bord n'en a pas besoin.
    const products = (await db.find('products', { select: productListSelect(db) })) || []
    catalog.value = catalogKpis(products)
    lowStockProducts.value = products.filter(isLowStock).slice(0, 8)
    // Tables de caisse / facturation : seulement si la fonction est active.
    if (!pos && !legacySales) return
    const invoices = (await db.find('invoices')) || []
    if (showSales.value) {
      const items = (await db.find('invoice_items')) || []
      sales.value = salesKpis({ invoices, items, now })
    }
    if (!legacySales) return
    stats.value.clients = await db.count('clients')
    recentInvoices.value = invoices.slice(0, 8)
    stats.value.invoices = invoices.length
    stats.value.pending = invoices.filter(invoice => invoice.status === 'pending').length
    stats.value.totalRevenue = invoices
      .filter(i => i.status === 'paid')
      .reduce((s, i) => s + Number(i.total_amount), 0)
  } finally { loading.value = false }
}

function statusLabel(status) {
  const key = { paid: 'status.paid', pending: 'status.pending', cancelled: 'status.cancelled' }[status]
  return key ? t(key) : status
}
</script>

<style scoped>
.backup-reminder {
  display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 10px;
  margin: 0 0 18px; padding: 12px 16px; border-radius: 12px;
  background: var(--warning-soft); border: 1px solid var(--warning-line); color: var(--warning-ink);
}
.backup-reminder a { font-weight: 700; color: inherit; }
a.stat-card { text-decoration: none; color: inherit; }
.dashboard h2 { margin: 0 0 20px; }
.welcome-band { display: flex; align-items: end; justify-content: space-between; gap: 24px; padding: 26px 28px; margin-bottom: 24px; border-radius: 18px; background: linear-gradient(120deg, var(--sidebar-bg), var(--brand-strong) 70%); color: white; box-shadow: 0 14px 30px rgba(7, 92, 57, .2); }
.welcome-band h2 { margin: 0 0 8px; color: white; font-size: 2rem; }
.eyebrow { margin: 0 0 8px; color: var(--line-strong); font-size: .76rem; font-weight: 700; letter-spacing: .12em; text-transform: uppercase; }
.welcome-copy { margin: 0; color: rgba(255, 255, 255, .85); }
.welcome-action { flex-shrink: 0; padding: 12px 16px; border-radius: 10px; background: #ffffff; color: #06492d; text-decoration: none; font-weight: 700; }
.welcome-actions { display: flex; flex-wrap: wrap; gap: 10px; flex-shrink: 0; }
.welcome-action.new-sale { display: inline-flex; align-items: center; gap: 10px; padding: 14px 22px; font-size: 1.08rem; background: var(--success-solid); color: #fff; box-shadow: 0 8px 20px rgba(0,0,0,.18); }
.welcome-action.new-sale kbd { background: rgba(255,255,255,.2); color: #fff; border-color: rgba(255,255,255,.35); }
.action-card.action-sale { background: var(--success-solid); color: #fff; border-color: transparent; font-weight: 700; }
.action-sale .action-icon { display: inline-grid; }
.welcome-action:hover { transform: translateY(-2px); box-shadow: 0 8px 18px rgba(0,0,0,.15); }
.stats-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 16px; margin-bottom: 24px; }
.stat-card {
  background: white; padding: 20px; border: 1px solid var(--line); border-radius: var(--radius); display: flex; gap: 16px;
  align-items: center; box-shadow: var(--shadow);
}
.stat-card:hover { transform: translateY(-3px); box-shadow: 0 16px 30px rgba(16, 48, 34,.12); }
.stat-card.highlight { background: linear-gradient(135deg, var(--accent), var(--accent)); color: white; border-color: transparent; }
.stat-icon { display: grid; place-items: center; width: 48px; height: 48px; border-radius: 12px; background: var(--brand-soft); font-size: 1.65rem; }
.highlight .stat-icon { background: rgba(255,255,255,.18); }
.stat-value { font-size: 1.6rem; font-weight: 700; }
.stat-label { font-size: 0.85rem; opacity: 0.8; }
.quick-actions { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 16px; }
.action-card {
  background: white; padding: 20px; border: 1px solid var(--line); border-radius: 12px; text-decoration: none; color: var(--ink);
  display: flex; align-items: center; gap: 12px; font-weight: 500;
  box-shadow: var(--shadow); transition: transform 0.2s;
}
.action-card:hover { transform: translateY(-2px); }
.action-icon { font-size: 1.5rem; }
.history { margin-top: 24px; background: white; padding: 20px; border: 1px solid var(--line); border-radius: 12px; box-shadow: var(--shadow); }
.section-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; }
.section-head h3 { margin: 0; }
.section-head a { color: var(--info); text-decoration: none; }
.section-actions { display: flex; align-items: center; gap: 12px; }
.section-actions button { padding: 6px 10px; border: 1px solid var(--line-strong); border-radius: 6px; background: white; color: var(--ink); cursor: pointer; }
.section-actions button:disabled { cursor: wait; opacity: .55; }
.invoice-list { display: grid; gap: 8px; }
.invoice-row { display: grid; grid-template-columns: 1fr auto auto; gap: 16px; align-items: center; padding: 12px; color: var(--ink); text-decoration: none; border: 1px solid var(--line); border-radius: 8px; }
.invoice-row:hover { background: var(--surface-2); }
.invoice-row span:first-child { display: flex; flex-direction: column; gap: 3px; }
.invoice-row small { color: var(--muted); }
.status { padding: 3px 9px; border-radius: 12px; font-size: .75rem; font-weight: 600; }
.status.paid { background: var(--success-soft); color: var(--success-ink); }
.status.pending { background: var(--warning-soft); color: var(--warning-ink); }
.status.cancelled { background: var(--danger-soft); color: var(--danger-ink); }
.empty { padding: 20px; color: var(--muted); text-align: center; }

/* Indicateurs */
.kpi-section { margin-bottom: 26px; }
.section-title { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 12px; }
.section-title h3 { margin: 0; font-size: 1.08rem; }
.section-title a { color: var(--brand-ink); font-weight: 600; text-decoration: none; font-size: .9rem; }
.section-hint { margin: -6px 0 12px; color: var(--muted); font-size: .88rem; }
.refresh { padding: 6px 12px; border: 1px solid var(--line-strong); border-radius: 8px; background: var(--surface); color: var(--ink); cursor: pointer; }
.refresh:disabled { cursor: wait; opacity: .55; }
.kpi-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 200px), 1fr)); gap: 12px; }
.kpi-tile {
  display: flex; flex-direction: column; gap: 4px; min-width: 0; padding: 14px 16px; border: 1px solid var(--line); border-radius: var(--radius);
  background: var(--surface); color: var(--ink); box-shadow: var(--shadow); text-decoration: none;
}
a.kpi-tile:hover { border-color: var(--brand); }
.kpi-tile.primary { border-color: var(--brand); box-shadow: inset 0 3px 0 var(--brand), var(--shadow); }
.kpi-tile.warn { box-shadow: inset 0 3px 0 var(--warning), var(--shadow); }
.k-label { color: var(--muted); font-size: .74rem; font-weight: 700; text-transform: uppercase; letter-spacing: .04em; }
.k-value { font-size: 1.5rem; font-variant-numeric: tabular-nums; line-height: 1.2; overflow-wrap: anywhere; }
.k-note { color: var(--muted); font-size: .8rem; }
.k-note.up { color: var(--success-ink); font-weight: 600; }
.k-note.down { color: var(--danger-ink); font-weight: 600; }
.k-note.up::before { content: '▲ '; }
.k-note.down::before { content: '▼ '; }

.panels { display: grid; grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr) minmax(0, 1.2fr); gap: 12px; margin-top: 12px; }
.panel { min-width: 0; padding: 16px; border: 1px solid var(--line); border-radius: var(--radius); background: var(--surface); box-shadow: var(--shadow); }
.panel h4 { margin: 0 0 4px; font-size: .95rem; }
.panel-sub { margin: 0 0 10px; color: var(--muted); font-size: .84rem; }
.panel .empty { padding: 18px 0; }

.bars { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 2px; align-items: end; height: 170px; padding-top: 22px; border-bottom: 1px solid var(--line); }
.bar-col { position: relative; display: flex; flex-direction: column; align-items: center; justify-content: flex-end; height: 100%; }
.bar { display: block; width: min(70%, 30px); border-radius: 4px 4px 0 0; background: var(--brand-soft); outline-offset: 2px; transition: background-color .15s; }
.bar-col.today .bar { background: var(--brand); }
.bar:hover, .bar:focus-visible { background: var(--brand-strong); }
.bar-value { position: absolute; top: -20px; font-size: .74rem; font-weight: 700; white-space: nowrap; }
.bar-day { position: absolute; bottom: -20px; font-size: .72rem; color: var(--muted); text-transform: capitalize; }
.chart-panel { padding-bottom: 30px; }

.ranked { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; }
.ranked li { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 2px 10px; align-items: baseline; font-size: .88rem; }
.r-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
.r-value { font-variant-numeric: tabular-nums; white-space: nowrap; }
.r-value small { color: var(--muted); }
.r-track { grid-column: 1 / -1; height: 6px; border-radius: 999px; background: var(--surface-2); overflow: hidden; }
.r-fill { display: block; height: 100%; border-radius: 999px; background: var(--brand); }

.todo-grid { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 190px), 1fr)); gap: 10px; }
.todo-grid a { display: flex; align-items: center; gap: 12px; padding: 12px 14px; border: 1px solid var(--line); border-radius: var(--radius); background: var(--surface); color: var(--ink); text-decoration: none; }
.todo-grid a:hover { border-color: var(--brand); }
.todo-grid strong { min-width: 52px; font-size: 1.25rem; font-variant-numeric: tabular-nums; color: var(--warning-ink); }
.todo-grid span { font-size: .86rem; line-height: 1.3; }
.todo-grid .ok strong { color: var(--success-ink); }
.todo-grid .bad a { border-color: var(--danger-line); background: var(--danger-soft); }
.todo-grid .bad strong { color: var(--danger-ink); }

@media (max-width: 1100px) { .panels { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); } .chart-panel { grid-column: 1 / -1; } }
@media (max-width: 640px) {
  .panels { grid-template-columns: minmax(0, 1fr); }
  /* Téléphone : deux indicateurs par ligne pour garder la page courte. */
  .kpi-grid, .todo-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
  .kpi-tile { padding: 10px 12px; }
  .k-label { font-size: .68rem; }
  .k-value { font-size: 1.15rem; }
  .k-note { font-size: .74rem; }
  .todo-grid a { flex-direction: column; align-items: flex-start; gap: 2px; padding: 10px 12px; }
  .todo-grid strong { min-width: 0; font-size: 1.1rem; }
  .todo-grid span { font-size: .8rem; }
}
@media (max-width: 640px) { .welcome-band { align-items: stretch; flex-direction: column; padding: 22px; } .welcome-actions { flex-direction: column; } .welcome-action { text-align: center; justify-content: center; } .invoice-row { grid-template-columns: 1fr auto; } .invoice-row .status { grid-column: 1 / -1; justify-self: start; } }
</style>
