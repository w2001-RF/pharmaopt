import { createRouter, createWebHashHistory } from 'vue-router'
import { useAuthStore } from '../stores/auth.js'
import { APP_CONFIG } from '../config/index.js'

// Hash history = compatible GitHub Pages sans config serveur
const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/login', name: 'login', component: () => import('../views/LoginView.vue'), meta: { public: true } },
    {
      path: '/',
      component: () => import('../components/layout/AppLayout.vue'),
      children: [
        { path: '', redirect: '/dashboard' },
        { path: 'dashboard', name: 'dashboard', component: () => import('../views/DashboardView.vue') },
        { path: 'journal', name: 'sales-journal', component: () => import('../views/SalesJournalView.vue') },
        { path: 'backup', name: 'backup', component: () => import('../views/BackupView.vue'), meta: { roles: ['manager'] } },
        { path: 'products', name: 'products', component: () => import('../views/ProductsView.vue'), meta: { roles: ['manager'] } },
        { path: 'catalog/proposals', name: 'price-proposals', component: () => import('../views/PriceProposalsView.vue'), meta: { roles: ['manager'] } },
        { path: 'catalog/delivery-notes', name: 'delivery-notes', component: () => import('../views/DeliveryNotesView.vue'), meta: { roles: ['manager'] } },
        { path: 'categories', name: 'categories', component: () => import('../views/CategoriesView.vue'), meta: { roles: ['manager'] } },
        { path: 'clients', name: 'clients', component: () => import('../views/ClientsView.vue'), meta: { pos: true } },
        { path: 'reports', name: 'reports', component: () => import('../views/ReportsView.vue'), meta: { roles: ['manager'], legacySales: true } },
        { path: 'organizations', name: 'organizations', component: () => import('../views/OrganizationsView.vue'), meta: { superAdmin: true } },
        { path: 'team', name: 'team', component: () => import('../views/TeamView.vue'), meta: { roles: ['agent', 'manager'] } },
        { path: 'profile', name: 'profile', component: () => import('../views/ProfileView.vue') },
        // Caisse (APP_CONFIG.features.pos) : droits fins réglés par pharmacie (pos_settings)
        { path: 'invoices/new', name: 'invoice-new', component: () => import('../views/InvoiceCreateView.vue'), meta: { pos: true, fullBleed: true } },
        { path: 'invoices', name: 'invoices', component: () => import('../views/InvoicesView.vue'), meta: { pos: true } },
        { path: 'invoices/:id', name: 'invoice-detail', component: () => import('../views/InvoiceDetailView.vue'), meta: { pos: true } },
        { path: 'settings/pos', name: 'pos-settings', component: () => import('../views/PosSettingsView.vue'), meta: { pos: true } }
      ]
    },
    { path: '/:pathMatch(.*)*', name: 'NotFound', component: () => import('../views/NotFoundView.vue') }
  ]
})

let authInitPromise = null

router.beforeEach(async (to, from, next) => {
  const auth = useAuthStore()
  
  if (auth.loading && !authInitPromise) {
    authInitPromise = auth.init()
  }
  if (authInitPromise) {
    await authInitPromise
  }
  
  if (to.meta.public) return next()
  if (!auth.isAuthenticated) return next({ name: 'login' })
  if (to.name === 'login' && auth.isAuthenticated) return next({ name: 'dashboard' })
  if (to.meta.legacySales && !APP_CONFIG.features.legacySales) return next({ name: 'dashboard' })
  if (to.meta.pos && !APP_CONFIG.features.pos) return next({ name: 'dashboard' })
  if (to.meta.superAdmin && !auth.isSuperAdmin) return next({ name: 'dashboard' })
  if (to.meta.roles && !to.meta.roles.includes(auth.user?.role) && !auth.isSuperAdmin) return next({ name: 'dashboard' })
  next()
})

export default router
