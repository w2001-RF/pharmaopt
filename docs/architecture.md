# PharmaOpt — Note d'architecture (phase 0)

Ce document consigne l'audit du dépôt hérité de School Store et les décisions
d'architecture de la section 3 du plan (`plan-pharmaopt-corrige.md`). Il est mis à
jour à chaque décision structurante.

## 1. Build et tests de référence

Mesurés sur la branche `feat/pharmaopt-foundation` au point de départ (Node 24, npm 11).

| Commande | Résultat initial | Après correction phase 0 |
| --- | --- | --- |
| `npm ci` | OK (avertissement `allowScripts` pour `protobufjs`, tiré par `firebase`) | idem |
| `npm run lint` | OK, aucune erreur | OK |
| `npm run test:run` | 61 tests verts **mais 4 erreurs non gérées** : l'import des stores instancie le singleton SQLite, dont le `.wasm` est introuvable sous jsdom → code de sortie non nul | 61 tests verts, 0 erreur : `VITE_DB_ADAPTER=local` est forcé dans `test.env` (`vite.config.js`) |
| `npm run build` | OK ; avertissement de taille sur le chunk `database` (~586 kB, dont Firebase) | idem |

Une intégration continue (`.github/workflows/ci.yml`) exécute `lint`, `test:run` et `build` à chaque push et pull request.

## 2. Constats de l'audit

### 2.1 Persistance SQLite

- `SQLiteAdapter` charge **toute la base en mémoire** (sql.js) et la réécrit entièrement
  après chaque écriture (`db.export()`).
- Le fichier est écrit dans l'**OPFS** (*Origin Private File System*,
  `navigator.storage.getDirectory()`), dossier `sqlite/`, et non via l'API File System
  Access comme supposé dans le plan. Conséquences :
  - pas de sélecteur de fichier, pas de permission utilisateur ; le fichier n'est pas
    visible dans l'explorateur Windows : **il faut un export explicite pour sauvegarder** ;
  - compatibilité : Chrome/Edge ≥ 86/102, Firefox ≥ 111, Safari ≥ 15.2 pour
    `getDirectory`, mais `createWritable()` n'existe sur Safari qu'à partir de la 17
    environ. **Navigateur recommandé : Chrome ou Edge** sur le poste principal ;
  - les données sont liées à l'**origine** (protocole + hôte + port) : changer d'URL
    (ex. `localhost:5173` → GitHub Pages) donne une base vide ;
  - « Effacer les données du site » dans le navigateur **supprime la base**.
- Fermeture brutale : chaque écriture est persistée avant que la promesse ne se résolve ;
  une coupure pendant `createWritable()/close()` laisse l'ancien fichier intact (l'écriture
  OPFS est atomique à la fermeture du flux). Le risque résiduel est la perte de la
  **dernière** opération en cours. À vérifier en conditions réelles (plan §8).
- `update()` ajoute toujours `updated_at = datetime('now')` : toute table modifiée via
  l'API générique doit posséder cette colonne.
- Les mots de passe locaux sont hachés avec un hash 32 bits non cryptographique
  (« démo uniquement »). Acceptable sur un poste unique hors ligne, **à remplacer** avant
  tout usage multi-postes (phase 8).

### 2.2 Flux qui modifient le stock

| Flux | Fichier | Comportement |
| --- | --- | --- |
| Validation de facture | `src/stores/invoices.js` (`createInvoice`) | Vérifie le stock, puis décrémente « best-effort » : RPC `decrement_stock` (Supabase) sinon `db.update(stock = max(0, stock − qté))`. **Non atomique hors Supabase ; stock négatif écrasé à 0.** |
| Transaction de facture | `supabase/legacy/school-store/migrations/20260901000001_create_invoice_transaction.sql` | RPC `create_invoice_transaction` (School Store). **Archivée : absente du schéma Supabase PharmaOpt.** |
| Retour d'articles | `src/stores/invoices.js` (`returnItems`) | Réincrémente le stock, non atomique. |
| Ajustement manuel | `src/stores/products.js` (`adjustStock`) | `max(0, stock + delta)` puis journal `stock_adjustments` best-effort. |
| Édition produit | `ProductsView.vue` | Le champ `stock` est éditable directement. |

**Aucun de ces flux n'est utilisé par le journal des ventes** (phase 2), qui n'écrit
jamais de stock.

### 2.3 Écarts entre le plan et le code

| Hypothèse du plan | Réalité constatée |
| --- | --- |
| « Journal d'audit (`20260901_audit_trail.sql`) » | Cette migration crée seulement `stock_adjustments` et `payments`. **Il n'existe pas de journal d'audit générique.** Une table `audit_log` est créée en phase 2. |
| « Table `stock_movements` existante » | N'existe que côté Supabase. SQLite a `stock_adjustments`. La phase 5 devra unifier. |
| Six rôles (`owner`, `manager`, `cashier`…) | Ils n'existent que dans `organization_members` (Supabase). Côté SQLite/local et dans `usePermissions`, seuls `manager` et `agent` existent. |
| Multi-organisation avec RLS | Les colonnes `organization_id` et la fonction `current_user_organization_id()` existent mais la migration indique qu'elles ne sont **pas encore utilisées** par les politiques RLS des tables métier. |
| Persistance via File System Access | OPFS (voir 2.1). |

## 3. Décisions (section 3 du plan)

| Décision | Choix retenu pour le MVP |
| --- | --- |
| Source de vérité | **Un poste principal**, adaptateur `sqlite` (par défaut). Pas de saisie concurrente multi-appareils. Navigateur : Chrome ou Edge, toujours la même URL. |
| Supabase | Optionnel. Les migrations des nouvelles tables sont fournies pour garder la porte ouverte, mais le fonctionnement quotidien n'en dépend pas. |
| Firebase | **Non utilisé** par PharmaOpt. L'adaptateur reste dans le code (aucune suppression sans confirmation, plan §12) ; le retrait de la dépendance `firebase` (et du chunk associé) est proposé dans une PR séparée. |
| Montants | **Centimes entiers** pour toutes les nouvelles tables (`price_cents`). Les tables héritées (`products.price`, factures) restent en décimal jusqu'à la phase 3. Conversion et arrondi centralisés dans `src/utils/money.js`. |
| Facturation / POS / clients | Code conservé, **masqué du menu** via `APP_CONFIG.features.legacySales = false`. |
| Langues | `fr` et `ar` exposées ; `en` et `es` conservées mais masquées (`APP_CONFIG.visibleLocales`). Chiffres latins en arabe (formatage `fr-FR`) — **à confirmer** avec l'utilisateur. |
| Sauvegarde | Export manuel du fichier `.sqlite` + restauration contrôlée (vérification du schéma avant remplacement) + copie de sécurité automatique dans l'OPFS avant chaque restauration et une fois par jour. La copie automatique reste sur le même poste : **l'export manuel vers une clé USB ou un second poste reste indispensable**. |
| Identification | Réutilisation de l'authentification locale existante ; chaque entrée du journal porte `entered_by`. |

## 4. Modèle du journal des ventes (phase 2)

Voir `src/services/sales/salesEntries.js` pour les règles et
`supabase/schema.sql` (section 3) pour la version Supabase.

Choix de codage (les valeurs stockées sont ASCII pour éviter les erreurs d'encodage ;
les libellés affichés sont traduits) :

| Champ | Valeurs |
| --- | --- |
| `sale_date_precision` | `jour`, `approximative`, `inconnue` |
| `status` | `active`, `annulee` |

Règles appliquées par le code (et testées) :

1. `quantity` est `NULL` sauf saisie explicite d'un entier strictement positif.
2. `sale_date` vide ⇒ `sale_date_precision = 'inconnue'` ; une date sans précision
   explicite est `jour`. Aucune date n'est déduite de `entered_at`.
3. `price_cents` est un entier strictement positif, analysé depuis la saisie
   (`12,50`, `12.5`, `12`) sans arrondi silencieux au-delà de deux décimales.
4. Aucune suppression physique : l'annulation passe `status` à `annulee`.
5. Toute correction ou annulation écrit une ligne dans `audit_log`
   (ancienne valeur, nouvelle valeur, auteur, date, motif).
6. Aucun regroupement ni dédoublonnage par contenu ; à l'import, les doublons sont
   détectés par (`import_batch_id` d'un même fichier, `source_ref`).
7. Le journal n'écrit **jamais** dans `products.stock`, `stock_adjustments` ni
   `stock_movements`.

## 5. Données locales existantes (renommage)

La base locale passe de `school_store.db` à `pharmaopt.db`. Au démarrage, si
`pharmaopt.db` n'existe pas et que `school_store.db` existe dans l'OPFS, son contenu est
**copié** (l'ancien fichier est conservé). Même principe pour les clés `localStorage`
de l'adaptateur `local`, de la langue et du thème. Retour arrière : l'ancien fichier
reste intact, il suffit de redéfinir `VITE_SQLITE_DB_NAME=school_store.db`.

## 6. État d'avancement et limites connues (6 décembre 2026)

Livré (branches locales, non poussées) :

| Branche | Contenu |
| --- | --- |
| `feat/pharmaopt-foundation` | Phase 0 : audit, CI, tests propres, cette note, CONTRIBUTING |
| `feat/pharmaopt-phase-1-rebranding` | Phase 1 : PharmaOpt, MAD « 12,50 DH », fr/ar, masquage facturation/POS/clients/rapports, reprise `school_store.db` |
| `feat/pharmaopt-phase-2-sales-journal` | Phase 2 : journal des ventes, audit, import historique, export CSV/XLSX, sauvegarde/restauration |

Correctif hérité : `_ensureSchema` lisait le nom de colonne à l'index 2 de
`PRAGMA table_info` (c'est l'index 1). Le contrôle `password_hash` échouait toujours et
le `try/catch` sautait **toutes** les migrations suivantes des bases School Store.

Limites connues :

- Le journal est chargé entièrement en mémoire et filtré côté client : adapté à quelques
  dizaines de milliers de lignes ; à revoir (filtres SQL, pagination serveur) avant les
  tests de charge pluriannuels (phase 8).
- Les instantanés automatiques restent dans l'OPFS du même poste ; seul l'export manuel
  protège contre la perte du poste ou l'effacement des données du navigateur.
- Le composant `Pagination` hérité a des libellés codés en dur en français (affichés
  aussi en arabe).
- Supabase : le schéma est vérifié dans PostgreSQL (PGlite, `supabase/schema.test.js`) mais
  pas encore sur un projet réel ; `SupabaseAdapter.transaction` est séquentiel (non atomique).
- Les comptes de démonstration (`demo1234`) et le hachage local non cryptographique
  doivent être remplacés avant un usage réel.
- « Équipe » reste visible dans le menu mais nécessite Supabase (comportement hérité).

## 7. Nouveau projet Supabase (décembre 2026)

Le projet Supabase de School Store n'est pas réutilisé. `supabase/schema.sql` (identique à
la migration unique `supabase/migrations/20261206000000_pharmaopt_init.sql`) crée une base
PharmaOpt neuve ; l'ancien schéma et ses 13 migrations sont archivés dans
`supabase/legacy/school-store/` et ne sont plus appliqués. Détails et procédure :
[`supabase/README.md`](../supabase/README.md).

Écarts corrigés par rapport au schéma School Store :

- **Élévation de privilège à l'inscription** : le rôle saisi dans le formulaire
  d'inscription était copié dans `profiles.role` ; n'importe qui pouvait devenir `manager`.
  Le rôle est désormais dérivé des adhésions, et seul le premier compte d'un projet vide
  devient titulaire.
- **Fuite entre organisations** : produits, catégories, clients… étaient lisibles par tout
  utilisateur authentifié. Toutes les tables sont filtrées par `organization_id`.
- Code-barres et noms de catégorie uniques **par pharmacie** (et non globalement).
- `stock_movements` étendu (lot, motif obligatoire pour les ajustements, source) et en
  ajout seul ; le stock calculé (`stock_levels`) peut être négatif et reste visible.
- Montants des nouvelles tables en centimes ; `products.price` reste décimal jusqu'à la
  phase 3 pour les écrans existants.
- Tables cibles des phases 4 à 7 (fournisseurs, achats, réceptions, lots, inventaires,
  optimisation) créées dès maintenant.

Non repris : factures, POS, clients, paiements (`VITE_FEATURE_LEGACY_SALES` ne doit pas
être activé avec Supabase) ; le tableau de bord n'interroge plus ces tables quand la
fonctionnalité est masquée.
