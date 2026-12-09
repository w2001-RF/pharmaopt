import { SupabaseAdapter } from './SupabaseAdapter.js'
import { FirebaseAdapter } from './FirebaseAdapter.js'
import { SQLiteAdapter, DEFAULT_DB_NAME } from './SQLiteAdapter.js'
import { LocalAdapter } from './LocalAdapter.js'
import { SyncedAdapter } from './SyncedAdapter.js'
import { getDeviceId } from '../sync/device.js'
import { fetchWithTimeout } from '../sync/syncMapping.js'

/**
 * Base de départ livrée avec l'application (data/pharmaopt.db : schéma complet, catégories,
 * comptes de démonstration et catalogue de référence des médicaments). Chargée une seule
 * fois, au tout premier lancement sur un poste ; ensuite la base vit dans l'OPFS.
 * Le fichier est servi avec l'application : aucun accès Internet requis.
 */
async function loadInitialDatabase() {
  const { default: url } = await import('../../../data/pharmaopt.db?url')
  const response = await fetch(url)
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return new Uint8Array(await response.arrayBuffer())
}

/**
 * Factory qui crée l'adapter approprié selon la configuration.
 *
 * Pour ajouter un nouveau moteur :
 *   1. Créer une classe qui étend DatabaseAdapter (cf. 11 méthodes)
 *   2. Ajouter le case ci-dessous
 *   3. Documenter les variables d'env requises dans .env.example
 */
export function createDatabase() {
  const type = (import.meta.env.VITE_DB_ADAPTER || 'sqlite').toLowerCase()

  switch (type) {
    // ---------- Cloud production ----------
    case 'supabase':
      return new SupabaseAdapter({
        url: import.meta.env.VITE_SUPABASE_URL,
        anonKey: import.meta.env.VITE_SUPABASE_ANON_KEY
      })

    case 'firebase':
      return new FirebaseAdapter({
        apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
        authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
        projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
        storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
        messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
        appId: import.meta.env.VITE_FIREBASE_APP_ID
      })

    // ---------- Hors ligne + synchronisation (web et mobile) ----------
    // Base SQLite sur le poste (fonctionne sans Internet) synchronisée avec Supabase
    // dès que la connexion revient. Voir docs/architecture.md, « Hors ligne ».
    case 'sync':
      return new SyncedAdapter({
        dbName: import.meta.env.VITE_SQLITE_DB_NAME || DEFAULT_DB_NAME,
        initialData: loadInitialDatabase,
        deviceId: getDeviceId(),
        remote: new SupabaseAdapter({
          url: import.meta.env.VITE_SUPABASE_URL,
          anonKey: import.meta.env.VITE_SUPABASE_ANON_KEY,
          fetch: fetchWithTimeout(30000)
        })
      })

    // ---------- Développement local ----------
    case 'sqlite':
      return new SQLiteAdapter({
        dbName: import.meta.env.VITE_SQLITE_DB_NAME || DEFAULT_DB_NAME,
        initialData: loadInitialDatabase
      })

    case 'local':
      return new LocalAdapter()

    // ---------- Fallback ----------
    default:
      console.warn(
        `[DB] Adapter "${type}" inconnu. Options : sync | supabase | firebase | sqlite | local. ` +
        `Fallback sur "sqlite" pour le développement.`
      )
      return new SQLiteAdapter({ initialData: loadInitialDatabase })
  }
}

// Instance singleton (lazy : la factory est appelée une seule fois)
export const db = createDatabase()

// Helper pratique pour le débogage en console
if (typeof window !== 'undefined') {
  window.__db = db
}
