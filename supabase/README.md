# Supabase pour PharmaOpt

Supabase est **optionnel** : l'application fonctionne hors ligne avec SQLite (adaptateur
par défaut). Ce dossier sert si vous déployez la version en ligne (`VITE_DB_ADAPTER=supabase`).

| Fichier | Rôle |
| --- | --- |
| `schema.sql` | Schéma complet PharmaOpt, pour un **projet neuf** |
| `migrations/20261206000000_pharmaopt_init.sql` | Même contenu, appliqué par `supabase db push` |
| `schema.test.js` | Exécute le schéma dans PostgreSQL (PGlite) et vérifie RLS, rôles et règles |
| `functions/manage-organization-user/` | Fonction Edge d'invitation des membres |
| `legacy/school-store/` | Ancien schéma School Store, **archivé, jamais appliqué** |

`schema.sql` et la migration initiale doivent rester identiques (vérifié par les tests).
Toute évolution ultérieure se fait par une **nouvelle** migration datée, et `schema.sql`
reste alors la photo du schéma complet (à régénérer avec `supabase db dump --schema public`).

## Contenu du schéma

- **Pharmacies et utilisateurs** : `organizations`, `profiles`, `organization_members`.
- **Catalogue** : `categories`, `products` (DCI, dosage, forme, laboratoire, PPV… facultatifs).
- **Journal des ventes** : `sales_entries`, `import_batches`, `audit_log`, vue `daily_sales_stats`.
- **Achats** : `suppliers`, `product_suppliers`, `supplier_price_history`,
  `purchase_orders`, `purchase_items`, `receptions`, `reception_items`.
- **Stock** : `lots`, `stock_movements` (ajout seul), vue `stock_levels`,
  `inventory_sessions`, `inventory_items`.
- **Optimisation** : `optimization_runs`.

Les tables des phases 4 à 7 existent déjà dans la base mais l'interface ne les utilise
pas encore.

## Sécurité

- Chaque table porte un `organization_id` : un utilisateur ne voit que les pharmacies
  dont il est membre actif (RLS).
- Le rôle choisi à l'inscription est **ignoré**. Le premier compte créé dans un projet
  vide devient titulaire (`owner`) de « Ma pharmacie » ; les suivants n'ont accès à rien
  tant qu'un titulaire ou un responsable ne les a pas invités.
- `profiles.role` (`manager` / `agent`, utilisé par l'interface) est calculé à partir des
  adhésions : `owner` ou `manager` ⇒ `manager`.

| Rôle | Pour qui | Droits |
| --- | --- | --- |
| `owner` | Pharmacien titulaire | Tout, dont attribuer le rôle `owner` |
| `manager` | Pharmacien adjoint | Tout sauf attribuer `owner` |
| `stock_manager` | Gestion du stock | Catalogue, achats, stock, saisie du journal |
| `cashier` | Préparateur, vendeur | Saisie du journal en son nom |
| `accountant` | Comptable | Lecture |
| `viewer` | Consultation | Lecture |

Le journal des ventes, `audit_log` et `stock_movements` refusent toute suppression ; une
ligne du journal se corrige ou s'annule, avec une trace dans l'audit.

## Mise en place d'un nouveau projet

1. Créez un projet sur [supabase.com](https://supabase.com), région la plus proche.
2. Appliquez le schéma, au choix :
   - CLI : `supabase link --project-ref <ref>` puis `supabase db push` ;
   - ou collez `schema.sql` dans *SQL Editor* et exécutez-le.
3. Déployez la fonction d'invitation :
   `supabase functions deploy manage-organization-user`.
4. *Authentication → URL Configuration* : mettez l'adresse du site déployé
   (ex. `https://<compte>.github.io/pharmaopt/`) comme *Site URL* et *Redirect URL*.
5. Créez **immédiatement** le compte du pharmacien titulaire (premier compte = `owner`),
   puis désactivez les inscriptions publiques (*Authentication → Sign In / Providers →
   Allow new users to sign up*). Les autres membres sont ensuite invités depuis l'écran
   *Équipe*.
6. Renseignez dans GitHub (*Settings → Secrets and variables → Actions*)
   `VITE_SUPABASE_URL` et `VITE_SUPABASE_ANON_KEY` (clé *anon / publishable*, jamais la
   clé *service_role*).

Vérification locale, sans réseau : `npx vitest run supabase/schema.test.js`.

## Limites connues

- La facturation, le POS et les clients hérités ne sont **pas** dans ce schéma. Ne pas
  activer `VITE_FEATURE_LEGACY_SALES` avec Supabase.
- `products.price` est encore en dirhams décimaux pour les écrans actuels ; les nouveaux
  montants sont en centimes (`*_cents`). Conversion prévue en phase 3.
- Les tables des phases 4 à 7 seront ajustées par de nouvelles migrations quand leurs
  écrans seront développés.
