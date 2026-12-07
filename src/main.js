import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import router from './router/index.js'
import { i18n } from './i18n/index.js'
import './style.css'
import './utils/dbHelpers.js' // Initialise window.__dbHelper
import { startSync } from './services/sync/index.js'

const app = createApp(App)

app.config.errorHandler = (err, instance, info) => {
  console.error('Global Vue error:', err, 'Info:', info)
}
window.addEventListener('unhandledrejection', event => {
  console.error('Unhandled Promise Rejection:', event.reason)
})

app.use(createPinia())
app.use(router)
app.use(i18n)
app.mount('#app')

// Hors ligne : la base vit dans le navigateur. On demande qu'elle ne soit pas effacée
// quand l'espace manque (le navigateur peut refuser ; rien ne change alors).
navigator.storage?.persist?.().catch(() => {})
// Mode VITE_DB_ADAPTER=sync : synchronisation avec Supabase dès que la connexion le permet.
startSync()

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`)
      .catch(error => console.error('Service worker registration failed:', error))
  })
}
