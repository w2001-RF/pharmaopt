import { defineConfig, loadEnv } from 'vite'
import vue from '@vitejs/plugin-vue'
import basicSsl from '@vitejs/plugin-basic-ssl'
import { precachePlugin } from './scripts/vite-plugin-precache.js'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  return {
    // npm run dev:mobile (mode « mobile ») ou VITE_HTTPS=true : HTTPS avec un certificat auto-signé, pour
    // ouvrir l'application depuis un téléphone du réseau local (stockage hors ligne,
    // Web Crypto et service worker n'existent qu'en contexte sécurisé).
    plugins: [vue(), precachePlugin(), ...(mode === 'mobile' || env.VITE_HTTPS === 'true' ? [basicSsl()] : [])],
    base: env.VITE_BASE_PATH || '/',
    // ✅ Force Vite à pré-packager ces dépendances
    optimizeDeps: {
      include: [
        'sql.js',
        'firebase/app',
        'firebase/auth',
        'firebase/firestore',
        '@supabase/supabase-js',
        'html5-qrcode',
        'pinia',
        'vue',
        'vue-router'
      ],
      // Évite la pré-optimisation qui peut casser le WASM
      exclude: []
    },
    build: {
      outDir: 'dist',
      // ✅ sql.js charge un .wasm, on doit le traiter comme asset
      assetsInlineLimit: 0,
      rollupOptions: {
        output: {
          // Le WASM doit rester un fichier séparé pour sql.js
          assetFileNames: (assetInfo) => {
            if (assetInfo.name?.endsWith('.wasm')) {
              return 'assets/[name]-[hash][extname]'
            }
            return 'assets/[name]-[hash][extname]'
          }
        }
      }
    },
    
    // ✅ Sert correctement le .wasm en dev
    server: {
      fs: {
        allow: ['..']
      },
      allowedHosts: 'all',
      // Sources téléchargées (pages AMMPS…) : pas des fichiers de l'application, pas de rechargement.
      watch: { ignored: ['**/data/sources/**'] }
    },
    test: {
      environment: 'jsdom',
      setupFiles: ['./vitest.setup.js'],
      globals: true,
      // Les stores importent le singleton `db` : en test on utilise l'adapter
      // localStorage (jsdom) au lieu de sql.js, dont le .wasm n'est pas servi.
      env: { VITE_DB_ADAPTER: 'local' },
      coverage: {
        provider: 'v8',
        reporter: ['text', 'json', 'html']
      }
    }
  }
})


// Le base path est lu depuis .env à la construction.
// Créez un fichier .env.production avec :
//   VITE_BASE_PATH=/nom-du-repo/
