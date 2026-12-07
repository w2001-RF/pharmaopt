# Contribuer à PharmaOpt

## Branches

- `main` n'est **jamais** modifiée directement.
- `feat/pharmaopt-foundation` est la branche d'intégration du projet PharmaOpt.
- Chaque phase du plan a sa branche issue de la fondation :
  `feat/pharmaopt-phase-<N>-<sujet>` (ex. `feat/pharmaopt-phase-2-sales-journal`).
- Correctifs : `fix/<sujet>`.

## Commits

Format court, inspiré de Conventional Commits :

```
<type>(<portée>): <résumé à l'impératif>
```

Types : `feat`, `fix`, `refactor`, `test`, `docs`, `chore`, `ci`.
Exemple : `feat(journal): annulation tracée d'une entrée`.

## Avant d'ouvrir une pull request

```bash
npm ci
npm run lint
npm run test:run
npm run build
```

L'intégration continue (`.github/workflows/ci.yml`) relance ces trois commandes.

## Contenu attendu d'une pull request (plan §12)

1. Description du besoin.
2. Fichiers modifiés.
3. Migrations de données éventuelles (SQLite `_ensureSchema` et/ou une **nouvelle** migration datée dans `supabase/migrations/`, en mettant `supabase/schema.sql` à jour et en complétant `supabase/schema.test.js`).
4. Tests exécutés et résultats.
5. Limites connues.
6. Procédure de retour arrière si la modification touche aux données.

## Règles métier non négociables

- Ne jamais inventer une quantité, une date ou une valeur de catalogue.
- Le journal des ventes ne modifie jamais le stock.
- Les montants des nouvelles tables sont stockés en **centimes entiers** ;
  utiliser `src/utils/money.js` pour toute conversion.
- Pas de suppression physique des données métier : annulation tracée.
- Une fonctionnalité héritée inutilisée est d'abord **masquée**, pas supprimée.

## Données livrées et interface

- `data/pharmaopt.db` est **généré** : ne pas le modifier à la main. Après un changement
  du schéma SQLite ou du fichier source, lancer `npm run db:build` et committer le
  résultat avec le code.
- Toute nouvelle colonne de `products` est ajoutée **à la fois** dans
  `PRODUCT_REFERENCE_COLUMNS` (`SQLiteAdapter.js`) et dans `supabase/schema.sql`, avec
  le même nom.
- Couleurs : utiliser les variables de `src/style.css` (`--brand`, `--ink`, `--muted`,
  `--danger-soft`…), jamais de code hexadécimal dans les composants. Vérifier le rendu en
  thème clair **et** sombre, en français **et** en arabe.

## Tests

- Vitest + jsdom. En test, l'adaptateur `local` est forcé (`vite.config.js`).
- Les tests qui ont besoin du vrai schéma SQLite instancient `SQLiteAdapter` avec un
  stockage mémoire et le `.wasm` lu depuis `node_modules` (voir
  `src/services/database/SQLiteAdapter.test.js`).
