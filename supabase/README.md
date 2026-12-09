# Supabase pour PharmaOpt

Supabase est **optionnel** : l'application fonctionne hors ligne avec SQLite (adaptateur
par défaut). Ce dossier sert si vous déployez la version en ligne (`VITE_DB_ADAPTER=supabase`).

| Fichier | Rôle |
| --- | --- |
| `migrations/` | Migrations datées, appliquées dans l'ordre par `supabase db push` |
| `schema.sql` | Photo lisible du schéma complet obtenu après toutes les migrations |
| `schema.test.js` | Exécute le schéma dans PostgreSQL (PGlite) et vérifie RLS, rôles et règles |
| `functions/manage-organization-user/` | Fonction Edge d'invitation des membres |
| `functions/catalog-sync/`, `functions/delivery-note-import/` | Données externes (AMMPS, Open Food Facts, photos de BL) déposées en propositions à valider |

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

## Données externes à valider (migration `20261209000000_catalog_validation.sql`)

Aucune source externe ne modifie directement le catalogue. Elles déposent des
**propositions** (`price_change_proposals`) ou des **bons de livraison lus**
(`delivery_imports`) qu'un titulaire ou un responsable valide.

| Source | Fonction | Ce qui est proposé |
| --- | --- | --- |
| Base publique AMMPS | `functions/catalog-sync` (`action: 'run'`) | nouveaux PPV / prix hôpital, nouvelles spécialités commercialisées |
| Open Food Facts (Maroc) | `functions/catalog-sync` (`action: 'barcode'`) | fiche d'un code-barres inconnu (parapharmacie), sans prix ni stock |
| Photo d'un bon de livraison | `functions/delivery-note-import` | réception, prix d'achat, code grossiste, nouveaux PPV |

### Décisions (`review_price_proposals(ids, decision)`)

- `apply_now` : le prix change tout de suite (trace dans `audit_log`) ;
- `after_stock` : les boîtes déjà en rayon restent à l'ancien prix ; chaque sortie de
  stock (vente, casse, inventaire) est décomptée et le prix change à la dernière. Les
  réceptions arrivent au nouveau prix et ne comptent pas. Impossible si le stock n'est
  pas compté (`stock_unknown`) : appliquer maintenant ou plus tard ;
- `reject` : la même valeur venant de la même source n'est plus reproposée.

Un bon de livraison se valide avec `review_delivery_import(id, 'apply', lignes)` : le
stock n'est augmenté que s'il est compté, et un PPV différent devient une proposition.

### Mise en service

```bash
supabase db push                                   # migration
supabase functions deploy catalog-sync
supabase functions deploy delivery-note-import
supabase secrets set CATALOG_SYNC_SECRET=<valeur aléatoire longue>
```

Lecture AMMPS planifiée (15 pages toutes les 10 minutes, 2 s entre deux pages, soit
environ 9 h pour les 830 pages ; nouvelle passe tous les 7 jours). Dans l'éditeur SQL,
avec les extensions `pg_cron` et `pg_net` activées et le secret rangé dans Vault
(`select vault.create_secret('<même valeur>', 'catalog_sync_secret');`) :

```sql
select cron.schedule('catalog-sync-ammps', '*/10 * * * *', $$
  select net.http_post(
    url := 'https://<ref-du-projet>.supabase.co/functions/v1/catalog-sync',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-catalog-sync-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'catalog_sync_secret')),
    body := '{"action":"run"}'::jsonb,
    timeout_milliseconds := 120000)
$$);
```

Réglages facultatifs : `CATALOG_SYNC_PAGES_PER_RUN` (15), `CATALOG_SYNC_REFRESH_DAYS` (7).
Le code commun aux fonctions et à l'application est dans `functions/_shared/`.

## Photos produit (migration `20261209120000_product_image_thumb.sql`)

La liste des produits ne lit plus la photo complète (`image_url`) : elle lit
`image_thumb` (miniature de quelques Ko, 40 000 caractères au plus) et `has_image`
(tenue par le serveur). La photo complète n'est demandée, produit par produit, qu'à
l'ouverture de la loupe ou de la fiche (`src/services/catalog/productImage.js`).

- Un déclencheur garde la miniature cohérente : photo retirée ou remplacée sans
  miniature → miniature effacée ; photo en ligne (https) → elle sert de miniature.
- Les photos importées avant cette migration n'ont pas de miniature : l'application
  lit leur photo complète seulement quand le produit apparaît à l'écran. Les enregistrer
  à nouveau (changer la photo) crée la miniature.
- **Ordre de déploiement** : appliquer la migration (`supabase db push`) **avant** de
  publier l'application. Un poste synchronisé envoie la colonne `image_thumb`, que le
  serveur refuserait sans elle.
- `has_image` n'est plus une colonne calculée depuis `20261210000000_product_has_image_column.sql` :
  Postgres refusait toute modification venant d'une application restée en cache (elle
  renvoie la fiche entière, `has_image` compris). Le même déclencheur la recalcule à
  chaque écriture de la photo et ignore la valeur envoyée.
