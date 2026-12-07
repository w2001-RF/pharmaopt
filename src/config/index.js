/**
 * Paramètres métier centralisés de PharmaOpt.
 * Toute valeur surchargée par variable d'environnement est documentée dans .env.example.
 */
// import.meta.env n'existe que sous Vite ; les scripts Node (scripts/) importent aussi ce module.
const env = import.meta.env || {}

export const APP_CONFIG = {
  name: env.VITE_APP_NAME || 'PharmaOpt',
  version: env.VITE_APP_VERSION || '0.1.0',

  // Devise : dirham marocain, affiché « DH » (ex. « 12,50 DH »).
  currency: env.VITE_APP_CURRENCY || 'MAD',
  currencySymbol: 'DH',
  // Formatage des nombres : fr-FR dans toutes les langues pour garder les chiffres latins
  // (décision phase 0, à confirmer pour l'arabe).
  numberLocale: 'fr-FR',

  // Langues exposées dans l'interface. en/es restent dans le code mais sont masquées.
  visibleLocales: ['fr', 'ar'],
  defaultLocale: 'fr',

  scannerCooldown: Number(env.VITE_SCANNER_COOLDOWN) || 1500,
  lowStockThreshold: Number(env.VITE_LOW_STOCK_THRESHOLD) || 10,

  features: {
    // Facturation, POS et clients hérités de School Store : masqués tant que les règles
    // de sortie de stock ne sont pas validées par le pharmacien responsable.
    legacySales: env.VITE_FEATURE_LEGACY_SALES === 'true',
    // Caisse (POS) : vente au comptoir, tickets, fichier clients. Désactivable : VITE_FEATURE_POS=false.
    pos: env.VITE_FEATURE_POS !== 'false'
  }
}

/** Clés de stockage navigateur (préfixe unique pour l'application). */
export const STORAGE_KEYS = {
  locale: 'pharmaopt-locale',
  theme: 'pharmaopt-theme',
  session: 'pharmaopt_session',
  localDb: 'pharmaopt_db',
  localAuth: 'pharmaopt_auth',
  lastBackup: 'pharmaopt-last-backup',
  productsView: 'pharmaopt-products-view'
}

/** Rappel de sauvegarde sur le tableau de bord au-delà de ce nombre de jours. */
export const BACKUP_REMINDER_DAYS = 7

/** Anciennes clés School Store, lues une fois pour reprendre les préférences existantes. */
export const LEGACY_STORAGE_KEYS = {
  locale: 'school-store-locale',
  theme: 'school-store-theme',
  session: 'school_store_session',
  localDb: 'school_store_db',
  localAuth: 'school_store_auth'
}

/**
 * Lit une valeur sous la nouvelle clé ; à défaut, reprend (copie) la valeur de l'ancienne clé.
 * L'ancienne clé n'est pas supprimée, pour permettre un retour arrière.
 */
export function readWithLegacy(storage, key, legacyKey) {
  const current = storage.getItem(key)
  if (current !== null) return current
  const legacy = storage.getItem(legacyKey)
  if (legacy !== null) storage.setItem(key, legacy)
  return legacy
}
