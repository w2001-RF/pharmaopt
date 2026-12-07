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
    <div class="stats-grid">
      <router-link to="/journal" class="stat-card">
        <div class="stat-icon">✍️</div>
        <div class="stat-info">
          <div class="stat-value">{{ journal.todayLines }}</div>
          <div class="stat-label">{{ $t('dashboard.journalToday') }}</div>
        </div>
      </router-link>
      <router-link to="/journal" class="stat-card">
        <div class="stat-icon">💰</div>
        <div class="stat-info">
          <div class="stat-value"><bdi dir="ltr">{{ formatCents(journal.todayAmount) }}</bdi></div>
          <div class="stat-label">{{ $t('dashboard.journalTodayAmount') }}</div>
        </div>
      </router-link>
      <router-link to="/journal" class="stat-card">
        <div class="stat-icon">🔗</div>
        <div class="stat-info">
          <div class="stat-value">{{ journal.unlinked }}</div>
          <div class="stat-label">{{ $t('dashboard.journalUnlinked') }}</div>
        </div>
      </router-link>
      <div class="stat-card">
        <div class="stat-icon">📦</div>
        <div class="stat-info">
          <div class="stat-value">{{ stats.products }}</div>
          <div class="stat-label">{{ $t('dashboard.products') }}</div>
        </div>
      </div>
      <div class="stat-card">
        <div class="stat-icon">🏷️</div>
        <div class="stat-info">
          <div class="stat-value">{{ stats.categories }}</div>
          <div class="stat-label">{{ $t('dashboard.categories') }}</div>
        </div>
      </div>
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
      <div v-if="auth.isManager" class="stat-card" :class="{ highlight: stats.lowStock > 0 }">
        <div class="stat-icon">⚠️</div>
        <div class="stat-info"><div class="stat-value">{{ stats.lowStock }}</div><div class="stat-label">{{ $t('dashboard.lowStock') }}</div></div>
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
import { localIsoDay } from '../services/sales/salesEntries.js'
import { ref, computed, onMounted } from 'vue'
import { useAuthStore } from '../stores/auth.js'
import { db } from '../services/database/index.js'
import { isLowStock } from '../stores/products.js'
import { formatMoney } from '../utils/format.js'
import { useI18n } from 'vue-i18n'
import AppIcon from '../components/common/AppIcon.vue'

const auth = useAuthStore()
const legacySales = APP_CONFIG.features.legacySales
const pos = APP_CONFIG.features.pos
const journal = ref({ todayLines: 0, todayAmount: 0, unlinked: 0 })

const backupReminder = computed(() => {
  if (!auth.isManager || !db.backupFormat) return ''
  const last = localStorage.getItem(STORAGE_KEYS.lastBackup)
  if (!last) return t('dashboard.backupNever')
  const days = Math.floor((Date.now() - new Date(last).getTime()) / 86400000)
  return days >= BACKUP_REMINDER_DAYS ? t('dashboard.backupOld', { days }) : ''
})

async function refreshJournal() {
  // « Aujourd'hui » = lignes saisies aujourd'hui (date de saisie), quelle que soit la date de vente.
  const today = localIsoDay()
  const entries = (await db.find('sales_entries', { where: { status: 'active' } })) || []
  const todays = entries.filter(entry => entry.entered_at && localIsoDay(new Date(entry.entered_at)) === today)
  journal.value = {
    todayLines: todays.length,
    todayAmount: todays.reduce((sum, entry) => sum + entry.price_cents, 0),
    unlinked: entries.filter(entry => !entry.product_id).length
  }
}
const { t } = useI18n()
const stats = ref({ products: 0, categories: 0, clients: 0, invoices: 0, pending: 0, totalRevenue: 0, lowStock: 0 })
const recentInvoices = ref([])
const lowStockProducts = ref([])
const loading = ref(false)

onMounted(refreshDashboard)

async function refreshDashboard() {
  loading.value = true
  try {
  await refreshJournal()
  const products = await db.find('products')
  stats.value.products = products.length
  const lowStock = products.filter(isLowStock)
  stats.value.lowStock = lowStock.length
  lowStockProducts.value = lowStock.slice(0, 8)
  stats.value.categories = await db.count('categories')
  // Tables héritées (facturation) : absentes du schéma Supabase PharmaOpt, ne pas les interroger.
  if (!legacySales) return
  stats.value.clients = await db.count('clients')
  const invoices = await db.find('invoices')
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
@media (max-width: 640px) { .welcome-band { align-items: stretch; flex-direction: column; padding: 22px; } .welcome-actions { flex-direction: column; } .welcome-action { text-align: center; justify-content: center; } .invoice-row { grid-template-columns: 1fr auto; } .invoice-row .status { grid-column: 1 / -1; justify-self: start; } }
</style>
