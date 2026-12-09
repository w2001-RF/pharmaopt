<template>
  <aside class="sidebar" :class="{ open, rail }" :aria-label="$t('layout.mainMenu')">
    <div class="brand">
      <span class="logo" aria-hidden="true">
        <svg viewBox="0 0 48 48"><path d="M18 6h12v12h12v12H30v12H18V30H6V18h12Z" /></svg>
      </span>
      <span class="brand-text"><strong>{{ $t('brand.name') }}</strong><small>{{ $t('brand.tagline') }}</small></span>
    </div>

    <router-link v-if="pos" to="/invoices/new" class="new-sale" :title="$t('nav.newSale')" @click="$emit('close')">
      <AppIcon name="register" :size="20" />
      <span class="label">{{ $t('nav.newSale') }}</span>
      <kbd class="label">F1</kbd>
    </router-link>

    <nav class="nav">
      <template v-for="group in groups" :key="group.key">
        <p v-if="group.items.length" class="group-title">{{ $t(group.title) }}</p>
        <router-link
          v-for="item in group.items"
          :key="item.to"
          :to="item.to"
          class="nav-item"
          :title="$t(item.label)"
          @click="$emit('close')"
        >
          <AppIcon :name="item.icon" :size="19" />
          <span class="label">{{ $t(item.label) }}</span>
        </router-link>
      </template>
    </nav>

    <div class="foot">
      <span class="mode" :class="online ? 'on' : 'off'" :title="online ? $t('layout.online') : $t('layout.offline')">
        <AppIcon :name="online ? 'online' : 'offline'" :size="16" />
        <span class="label">{{ storageLabel }} · {{ online ? $t('layout.online') : $t('layout.offline') }}</span>
      </span>
      <span class="label version">v{{ version }}</span>
    </div>
  </aside>
  <div v-if="open" class="backdrop" @click="$emit('close')"></div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useAuthStore } from '../../stores/auth.js'
import { APP_CONFIG } from '../../config/index.js'
import { db } from '../../services/database/index.js'
import AppIcon from '../common/AppIcon.vue'

defineProps({ open: Boolean, rail: Boolean })
defineEmits(['close'])
const auth = useAuthStore()
const { t } = useI18n()
const pos = APP_CONFIG.features.pos
const legacySales = APP_CONFIG.features.legacySales
const version = APP_CONFIG.version
const supabase = (import.meta.env.VITE_DB_ADAPTER || 'sqlite').toLowerCase() === 'supabase'
const synced = !!db.isSynced
const cloud = supabase || synced
const storageLabel = computed(() => synced ? t('layout.synced') : supabase ? t('layout.cloud') : t('layout.local'))

const online = ref(typeof navigator === 'undefined' ? true : navigator.onLine)
const setOnline = () => { online.value = navigator.onLine }
onMounted(() => { window.addEventListener('online', setOnline); window.addEventListener('offline', setOnline) })
onBeforeUnmount(() => { window.removeEventListener('online', setOnline); window.removeEventListener('offline', setOnline) })

const groups = computed(() => {
  const m = auth.isManager
  const when = (cond, item) => (cond ? [item] : [])
  return [
    { key: 'sales', title: 'nav.groupSales', items: [
      ...when(pos, { to: '/invoices', icon: 'receipt', label: 'nav.invoices' }),
      ...when(pos, { to: '/clients', icon: 'users', label: 'nav.clients' }),
      { to: '/journal', icon: 'journal', label: 'nav.salesJournal' }
    ] },
    { key: 'catalog', title: 'nav.groupCatalog', items: [
      ...when(m, { to: '/products', icon: 'pill', label: 'nav.products' }),
      ...when(m, { to: '/categories', icon: 'tag', label: 'nav.categories' }),
      ...when(m && cloud, { to: '/catalog/proposals', icon: 'check', label: 'nav.priceProposals' }),
      ...when(m && cloud, { to: '/catalog/delivery-notes', icon: 'camera', label: 'nav.deliveryNotes' })
    ] },
    { key: 'overview', title: 'nav.groupOverview', items: [
      { to: '/dashboard', icon: 'dashboard', label: 'nav.dashboard' },
      ...when(legacySales && m, { to: '/reports', icon: 'chart', label: 'nav.reports' })
    ] },
    { key: 'admin', title: 'nav.groupAdmin', items: [
      ...when(pos, { to: '/settings/pos', icon: 'settings', label: 'nav.posSettings' }),
      ...when(auth.isAgent, { to: '/team', icon: 'team', label: 'nav.team' }),
      ...when(auth.isSuperAdmin, { to: '/organizations', icon: 'building', label: 'organizations.title' }),
      ...when(m, { to: '/backup', icon: 'database', label: 'nav.backup' }),
      { to: '/profile', icon: 'user', label: 'profile.title' }
    ] }
  ]
})
</script>

<style scoped>
.sidebar {
  --rail-w: 68px;
  width: 236px; background: var(--sidebar-bg); color: var(--sidebar-ink);
  display: flex; flex-direction: column; flex-shrink: 0;
  position: sticky; top: 0; height: 100vh; overflow-y: auto; overflow-x: hidden;
  border-inline-end: 1px solid rgba(255, 255, 255, .06);
}
.brand { display: flex; align-items: center; gap: 11px; padding: 16px 16px 14px; min-height: 64px; }
.logo { display: grid; place-items: center; width: 36px; height: 36px; border-radius: 10px; background: var(--brand); flex-shrink: 0; }
.logo svg { width: 22px; height: 22px; fill: #fff; }
.brand-text strong { display: block; font-size: 1.02rem; letter-spacing: -.01em; color: #fff; }
.brand-text small { display: block; margin-top: 1px; font-size: .68rem; letter-spacing: .06em; text-transform: uppercase; opacity: .6; }

.new-sale {
  display: flex; align-items: center; gap: 10px; margin: 4px 12px 10px; padding: 11px 12px;
  border-radius: 10px; background: var(--brand); color: #fff; text-decoration: none; font-weight: 650;
  box-shadow: 0 6px 16px rgba(0, 0, 0, .22);
}
.new-sale:hover { filter: brightness(1.08); }
.new-sale kbd { margin-inline-start: auto; font: 600 .68rem/1 var(--font-sans); padding: 3px 5px; border-radius: 5px; border-color: transparent; background: rgba(255, 255, 255, .18); color: #fff; }

.nav { display: flex; flex-direction: column; padding: 2px 0 12px; flex: 1; }
.group-title { margin: 14px 20px 6px; font-size: .66rem; font-weight: 700; letter-spacing: .09em; text-transform: uppercase; opacity: .45; }
.nav-item {
  position: relative; display: flex; align-items: center; gap: 12px;
  margin: 1px 10px; padding: 9px 12px; border-radius: 8px;
  color: var(--sidebar-ink); opacity: .78; text-decoration: none; font-size: .92rem;
}
.nav-item:hover { background: rgba(255, 255, 255, .07); opacity: 1; }
.nav-item.router-link-active { background: rgba(255, 255, 255, .1); opacity: 1; color: #fff; font-weight: 600; }
.nav-item.router-link-active::before {
  content: ''; position: absolute; inset-inline-start: -10px; top: 8px; bottom: 8px; width: 3px; border-radius: 0 3px 3px 0; background: var(--brand);
}

.foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 12px 16px; border-top: 1px solid rgba(255, 255, 255, .08); font-size: .74rem; }
.mode { display: inline-flex; align-items: center; gap: 6px; opacity: .8; }
.mode.on .app-icon { color: #6ee7a8; }
.mode.off .app-icon { color: #fbbf24; }
.version { opacity: .45; }

/* Rail : icônes seules (écran de caisse, écrans moyens). */
.sidebar.rail { width: var(--rail-w); }
.sidebar.rail .label, .sidebar.rail .brand-text, .sidebar.rail .group-title, .sidebar.rail .version { display: none; }
.sidebar.rail .brand { justify-content: center; padding-inline: 0; }
.sidebar.rail .new-sale, .sidebar.rail .nav-item { justify-content: center; padding-inline: 0; }
.sidebar.rail .nav { padding-top: 8px; }
.sidebar.rail .foot { justify-content: center; }

.backdrop { display: none; }

@media (max-width: 1180px) and (min-width: 769px) {
  .sidebar { width: var(--rail-w); }
  .sidebar .label, .sidebar .brand-text, .sidebar .group-title, .sidebar .version { display: none; }
  .sidebar .brand, .sidebar .foot { justify-content: center; padding-inline: 0; }
  .sidebar .new-sale, .sidebar .nav-item { justify-content: center; padding-inline: 0; }
}

@media (max-width: 768px) {
  .sidebar, .sidebar.rail {
    position: fixed; inset-block: 0; inset-inline-start: 0; z-index: 100; width: 260px;
    transform: translateX(-100%); transition: transform .25s ease;
  }
  :root[dir='rtl'] .sidebar { transform: translateX(100%); }
  .sidebar.open, :root[dir='rtl'] .sidebar.open { transform: translateX(0); }
  .sidebar.rail .label, .sidebar.rail .brand-text, .sidebar.rail .group-title, .sidebar.rail .version { display: revert; }
  .sidebar.rail .new-sale, .sidebar.rail .nav-item { justify-content: flex-start; padding-inline: 12px; }
  .backdrop { display: block; position: fixed; inset: 0; background: rgba(0, 0, 0, .45); z-index: 99; }
}
</style>
