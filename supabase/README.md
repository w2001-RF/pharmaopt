# Supabase pour PharmaOpt

Supabase est **optionnel** : l'application fonctionne hors ligne avec SQLite (adaptateur
par défaut). Ce dossier sert si vous déployez la version en ligne (`VITE_DB_ADAPTER=supabase`).

| Fichier | Rôle |
| --- | --- |
| `migrations/` | Migrations datées, appliquées dans l'ordre par `supabase db push` |
| `schema.sql` | Photo lisible du schéma complet obtenu après toutes les migrations |
| `schema.test.js` | Exécute le schéma dans PostgreSQL (PGlite) et vérifie RLS, rôles et règles |
| `functions/manage-organization-user/` | Fonction Edge d'invitation des membres |

Une migration déjà appliquée ne se modifie **jamais** : toute évolution passe par une
nouvelle migration datée, et `schema.sql` est mis à jour en même temps. Un test vérifie
que les migrations, appliquées dans l'ordre, donnent exactement `schema.sql` (colonnes,
contraintes, index, politiques RLS).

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
2. Appliquez le schéma : `supabase link --project-ref <ref>` puis `supabase db push`.
   (Coller `schema.sql` dans *SQL Editor* marche aussi, mais l'historique des migrations
   reste vide et un `db push` ultérieur tenterait de tout rejouer.)
3. Déployez la fonction d'invitation :
   `supabase functions deploy manage-organization-user`.
4. *Authentication → URL Configuration* : mettez l'adresse du site déployé
   (ex. `https://<compte>.github.io/pharmaopt/`) comme *Site URL* et *Redirect URL*.
5. Créez **immédiatement** le compte du pharmacien titulaire (premier compte = `owner`),
   puis désactivez les inscriptions publiques (*Authentication → Sign In / Providers →
   Allow new users to sign up*). Les autres membres sont ensuite invités depuis l'écran
   *Équipe*.
6. Chargez le catalogue officiel (3 catégories, 5 709 médicaments, stock inconnu) dans
   la pharmacie du titulaire :
   ```bash
   supabase db query --linked "select id, name from organizations"
   npm run db:export-supabase -- <id_de_la_pharmacie>
   # puis chaque fichier affiché, dans l'ordre :
   supabase db query --linked -f supabase/.temp/catalog-export/01-categories.sql
   ```
   Rejouable sans risque : un produit déjà présent (même identifiant ou même
   code-barres) n'est jamais écrasé. Il faut d'abord `npm run db:build` si
   `data/pharmaopt.db` est absent.
7. Renseignez dans GitHub (*Settings → Secrets and variables → Actions*)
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
