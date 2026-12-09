<template>
  <div class="app-layout" :class="{ 'full-bleed': fullBleed }">
    <Sidebar :open="sidebarOpen" :rail="fullBleed" @close="sidebarOpen = false" />
    <div class="main-area">
      <header class="topbar">
        <button class="icon-btn hamburger" @click="sidebarOpen = !sidebarOpen" :aria-label="sidebarOpen ? $t('layout.closeMenu') : $t('layout.openMenu')">
          <AppIcon name="menu" />
        </button>
        <h1 class="topbar-title">{{ pageTitle }}</h1>

        <div class="tools" v-if="auth.user">
          <SyncStatus />
          <time class="clock" :datetime="now.toISOString()">
            <span class="day">{{ dayLabel }}</span>
            <strong>{{ timeLabel }}</strong>
          </time>
          <label class="picker language-picker" :title="$t('language')">
            <AppIcon name="globe" :size="18" />
            <select :value="locale" :aria-label="$t('language')" @change="setLocale($event.target.value)">
              <option v-for="code in supportedLocales" :key="code" :value="code">{{ $t(`languages.${code}`) }}</option>
            </select>
          </label>
          <label class="picker theme-picker" :title="$t('theme.label')">
            <AppIcon name="sun" :size="18" />
            <select :value="preference" :aria-label="$t('theme.label')" @change="setTheme($event.target.value)">
              <option value="system">{{ $t('theme.system') }}</option>
              <option value="light">{{ $t('theme.light') }}</option>
              <option value="dark">{{ $t('theme.dark') }}</option>
            </select>
          </label>
          <router-link to="/profile" class="user-chip" :title="$t('profile.shortcut')">
            <span class="avatar" aria-hidden="true">{{ initials }}</span>
            <span class="who">
              <span class="user-name">{{ auth.user.fullName }}</span>
              <span class="role">{{ $te(`roles.${auth.user.role}`) ? $t(`roles.${auth.user.role}`) : auth.user.role }}</span>
            </span>
          </router-link>
          <button class="icon-btn" @click="logout" :title="$t('actions.logout')" :aria-label="$t('actions.logout')">
            <AppIcon name="logout" />
          </button>
        </div>
      </header>
      <main class="content">
        <router-view />
      </main>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, onBeforeUnmount } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { useAuthStore } from '../../stores/auth.js'
import { useTenantStore } from '../../stores/tenant.js'
import Sidebar from './Sidebar.vue'
import SyncStatus from './SyncStatus.vue'
import AppIcon from '../common/AppIcon.vue'
import { setLocale, supportedLocales } from '../../i18n/index.js'
import { useTheme } from '../../composables/useTheme.js'
import { APP_CONFIG } from '../../config/index.js'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const tenant = useTenantStore()
const { t, locale } = useI18n()
const { preference, setTheme } = useTheme()
const sidebarOpen = ref(false)
const fullBleed = computed(() => Boolean(route.meta.fullBleed))

const titleKeys = {
  dashboard: 'pages.dashboard', 'sales-journal': 'pages.salesJournal', backup: 'pages.backup', products: 'pages.products', categories: 'pages.categories', clients: 'pages.clients',
  reports: 'pages.reports', team: 'pages.team', organizations: 'organizations.title', profile: 'profile.title', 'invoice-new': 'pages.newInvoice', invoices: 'pages.invoices',
  'invoice-detail': 'pages.detail', 'pos-settings': 'pages.posSettings', 'price-proposals': 'pages.priceProposals', 'delivery-notes': 'pages.deliveryNotes'
}
const pageTitle = computed(() => t(titleKeys[route.name] || ''))
const initials = computed(() => (auth.user?.fullName || auth.user?.email || '?')
  .split(/[\s@.]+/).filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join(''))

// Horloge du poste (rafraîchie chaque seconde, chiffres latins comme les montants).
const now = ref(new Date())
let clockTimer = null
const timeLabel = computed(() => now.value.toLocaleTimeString(APP_CONFIG.numberLocale, { hour: '2-digit', minute: '2-digit' }))
const dayLabel = computed(() => now.value.toLocaleDateString(locale.value === 'ar' ? 'ar-MA-u-nu-latn' : 'fr-FR', { weekday: 'short', day: '2-digit', month: 'short' }))

function onKey(e) {
  if (e.key === 'F1' && APP_CONFIG.features.pos) {
    e.preventDefault()
    if (route.name !== 'invoice-new') router.push('/invoices/new')
  }
}
onMounted(() => {
  clockTimer = setInterval(() => { now.value = new Date() }, 1000)
  window.addEventListener('keydown', onKey)
})
onBeforeUnmount(() => {
  clearInterval(clockTimer)
  window.removeEventListener('keydown', onKey)
})

async function logout() {
  await auth.signOut()
  tenant.reset()
  router.push('/login')
}
</script>

<style scoped>
.app-layout { display: flex; min-height: 100vh; background: var(--paper); }
.main-area { flex: 1; display: flex; flex-direction: column; min-width: 0; }
.topbar {
  height: var(--topbar-h); padding: 0 20px; display: flex; align-items: center; gap: 14px;
  background: var(--surface); border-bottom: 1px solid var(--line);
  position: sticky; top: 0; z-index: 10;
}
.topbar-title { flex: 1; margin: 0; font-size: 1.08rem; font-weight: 650; color: var(--ink); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.tools { display: flex; align-items: center; gap: 8px; }
.icon-btn {
  display: inline-grid; place-items: center; width: 36px; height: 36px; border-radius: 8px;
  border: 1px solid var(--line); background: var(--surface); color: var(--ink); cursor: pointer;
}
.icon-btn:hover { background: var(--surface-2); }
.hamburger { display: none; }
.clock { display: flex; flex-direction: column; align-items: flex-end; line-height: 1.1; padding: 0 10px; border-inline-end: 1px solid var(--line); margin-inline-end: 2px; }
.clock .day { font-size: .68rem; color: var(--muted); text-transform: capitalize; }
.clock strong { font-size: .98rem; font-variant-numeric: tabular-nums; }
.picker { position: relative; display: inline-flex; align-items: center; gap: 4px; height: 36px; padding: 0 4px 0 9px; border: 1px solid var(--line); border-radius: 8px; color: var(--muted); background: var(--surface); }
.picker select { border: 0; background: transparent; color: var(--ink); font-size: .84rem; padding: 6px 2px; max-width: 96px; cursor: pointer; }
.picker select:focus-visible { outline: none; }
.picker:focus-within { outline: 3px solid var(--focus-ring); outline-offset: 1px; }
.user-chip { display: inline-flex; align-items: center; gap: 9px; padding: 3px 10px 3px 3px; border-radius: 999px; text-decoration: none; color: var(--ink); border: 1px solid var(--line); }
:root[dir='rtl'] .user-chip { padding: 3px 3px 3px 10px; }
.user-chip:hover { background: var(--surface-2); }
.avatar { display: grid; place-items: center; width: 30px; height: 30px; border-radius: 50%; background: var(--brand-soft); color: var(--brand-ink); font-size: .76rem; font-weight: 700; }
.who { display: flex; flex-direction: column; line-height: 1.15; }
.user-name { font-size: .84rem; font-weight: 600; max-width: 150px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.role { font-size: .68rem; color: var(--muted); text-transform: uppercase; letter-spacing: .05em; }

.content { width: 100%; max-width: 1440px; margin: 0 auto; padding: 24px 28px 40px; flex: 1; }
.full-bleed .content { max-width: none; padding: 0; display: flex; flex-direction: column; min-height: 0; }

@media (max-width: 1100px) {
  .clock { display: none; }
  .who { display: none; }
  .user-chip { padding: 3px; }
}
@media (max-width: 768px) {
  .hamburger { display: inline-grid; }
  .topbar { padding: 0 12px; gap: 8px; }
  .content { padding: 16px 14px calc(28px + env(safe-area-inset-bottom)); }
  .picker select { max-width: 70px; }
}
@media (max-width: 480px) {
  /* Téléphone : langue et thème deviennent des boutons-icônes ; le menu natif s'ouvre au toucher
     (texte tronqué « Frar », « Syst » auparavant). */
  .picker { width: 40px; height: 40px; padding: 0; justify-content: center; }
  .picker select { position: absolute; inset: 0; width: 100%; max-width: none; opacity: 0; font-size: 16px; }
  .icon-btn { width: 40px; height: 40px; }
  .user-chip { display: none; }
}
/* iPhone (encoche, barre d'accueil) : rien sous les zones non sûres en paysage. */
.app-layout { padding-left: env(safe-area-inset-left); padding-right: env(safe-area-inset-right); }
</style>
