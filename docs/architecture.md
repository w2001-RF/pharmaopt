# PharmaOpt — note d'architecture

Cette note décrit **comment PharmaOpt est construit aujourd'hui**, les décisions prises
et leurs raisons, puis les limites connues. Elle est mise à jour à chaque décision
structurante. La feuille de route est dans `plan-pharmaopt-corrige.md`.

## 1. Principes

Ces règles l'emportent sur toute autre considération.

1. **Ne rien inventer.** Une quantité, une date, un prix ou un stock inconnu reste vide.
2. **Ne rien effacer.** Une ligne du journal s'annule, elle ne se supprime pas. Chaque
   correction laisse une trace dans le journal d'audit.
3. **Le journal des ventes n'écrit jamais le stock.**
4. **Fonctionner sans Internet** sur le poste de la pharmacie, uniquement avec des outils
   libres et gratuits.
5. **Aucune donnée médicale nominative.**
6. **Masquer plutôt que supprimer** les fonctions héritées de School Store.

## 2. Vue d'ensemble

| Couche | Choix |
| --- | --- |
| Interface | Vue 3, Vite, Pinia, Vue Router, vue-i18n (fr, ar en RTL) |
| Données locales (par défaut) | SQLite dans le navigateur (sql.js / WebAssembly), fichier conservé dans l'OPFS |
| Données en ligne (facultatif) | Supabase (PostgreSQL + RLS) |
| Tests | Vitest ; SQLite réel sous Node ; schéma Supabase exécuté dans PGlite |
| Intégration continue | `.github/workflows/ci.yml` : lint, tests, build à chaque push |

Le code accède aux données uniquement via l'interface `DatabaseAdapter`
(`src/services/database/`). L'adaptateur est choisi par `VITE_DB_ADAPTER` : `sqlite`
(par défaut), `local` (tests), `supabase`. Firebase reste dans le code mais n'est pas
utilisé ; le retrait de cette dépendance fera l'objet d'une PR séparée.

## 3. Données locales (SQLite)

### 3.1 Premier lancement

Sur un poste neuf, l'application charge **`data/pharmaopt.db`**, une base livrée avec
elle (servie comme fichier statique, donc disponible hors ligne). Elle contient :

- le schéma complet ;
- trois catégories et deux comptes de démonstration ;
- 5 709 médicaments du référentiel officiel ;
- aucune vente.

Si ce fichier est absent ou illisible, l'application crée une base vide avec le même
schéma.

`data/pharmaopt.db` est **généré**, jamais modifié à la main :
`npm run db:build` (`scripts/build-reference-db.mjs`). Le script :

1. crée la base avec le code même de l'application (`SQLiteAdapter`), ce qui garantit un
   schéma identique ;
2. importe le fichier officiel versionné dans `data/sources/` ;
3. enregistre sa provenance dans la table `app_meta` (source, licence, année des prix,
   empreinte SHA-256 du fichier).

Source, licence ODbL et limites : `data/README.md`.

L'application **ne reprend plus** l'ancienne base `school_store.db` : PharmaOpt démarre
d'une base neuve. Un fichier `school_store.db` déjà présent dans le navigateur est
ignoré, sans être supprimé.

### 3.2 Persistance

- sql.js garde **toute la base en mémoire** et réécrit le fichier après chaque écriture.
- Le fichier est dans l'**OPFS** (stockage privé du navigateur), dossier `sqlite/`.
  Il n'est pas visible dans l'explorateur Windows. Conséquences :
  - les données sont liées à l'**adresse** (protocole, hôte, port) : changer d'URL
    donne une base vide ;
  - « Effacer les données du site » **supprime la base** ;
  - navigateur recommandé : **Chrome ou Edge** (Safari < 17 n'a pas `createWritable`).
- Une coupure pendant l'écriture laisse l'ancien fichier intact : l'écriture dans l'OPFS
  est atomique à la fermeture. Au pire, la dernière opération est perdue.
- `transaction()` exécute plusieurs écritures en une seule transaction SQL (tout ou rien).

### 3.3 Sauvegarde

- **Export manuel** du fichier `.sqlite` depuis l'écran *Sauvegarde*.
- **Restauration contrôlée** : l'application vérifie l'intégrité et les tables du
  fichier, puis enregistre une copie de sécurité de la base actuelle avant de la
  remplacer.
- **Copie automatique** une fois par jour ; les 7 dernières sont gardées. Elle reste sur
  le même poste : seul l'export vers une clé USB ou un autre poste protège contre la
  perte du poste.

### 3.4 Règles garanties par la base

Des contraintes `CHECK` et des triggers SQLite appliquent ces règles, même si
l'interface est contournée :

- `price_cents` est un entier strictement positif ;
- une quantité vaut `NULL` ou un entier strictement positif ;
- une date vide implique la précision `inconnue` ;
- la suppression d'une ligne du journal est refusée ;
- une ligne annulée ne peut pas être réactivée ;
- `audit_log` est en ajout seul.

## 4. Données en ligne (Supabase, facultatif)

`supabase/migrations/` crée une base PharmaOpt **neuve** ; `supabase/schema.sql` est la
photo du schéma obtenu après toutes les migrations, et `supabase/schema.test.js` vérifie
les deux dans PostgreSQL. Rien n'est repris de l'ancien schéma School Store. Le
catalogue officiel se charge avec `npm run db:export-supabase`. Mise en place, rôles et
sécurité : `supabase/README.md`.

Points clés :

- **Isolation par pharmacie** (`organization_id` + RLS) sur toutes les tables.
- **Rôle dérivé des adhésions.** Le rôle choisi à l'inscription est ignoré. Le premier
  compte d'un projet vide devient titulaire ; les comptes suivants doivent être invités.
- Le schéma inclut déjà les tables cibles des phases 4 à 7 : fournisseurs, achats,
  réceptions, lots, mouvements de stock en ajout seul, inventaires, calculs
  d'optimisation.
- Facturation, caisse et clients hérités **ne sont pas** dans ce schéma : ne pas activer
  `VITE_FEATURE_LEGACY_SALES` avec Supabase.

## 5. Modèle des données métier

### 5.1 Journal des ventes

Les règles sont dans `src/services/sales/salesEntries.js`. Les valeurs stockées sont en
ASCII ; les libellés affichés sont traduits.

| Champ | Valeurs |
| --- | --- |
| `sale_date_precision` | `jour`, `approximative`, `inconnue` |
| `status` | `active`, `annulee` |

Chaque règle ci-dessous est couverte par un test :

1. `quantity` reste `NULL` sauf saisie explicite.
2. Une date vide donne la précision `inconnue` ; aucune date n'est déduite de l'heure de
   saisie.
3. Un prix comme `12,50`, `12.5` ou `12` est accepté sans arrondi silencieux ; plus de
   deux décimales est refusé.
4. Annuler une ligne change son statut, sans la supprimer.
5. Chaque correction ou annulation est enregistrée dans `audit_log` : ancienne valeur,
   nouvelle valeur, auteur, date et motif.
6. Deux lignes identiques restent deux lignes. À l'import, les doublons sont détectés par
   fichier (empreinte) et par référence du carnet, jamais par contenu.

### 5.2 Catalogue

Le catalogue est la table `products`. Les champs médicament sont facultatifs et portent
les mêmes noms en SQLite et en Supabase : `dci`, `dosage`, `dosage_form`,
`presentation`, `ppv_cents`, `hospital_price_cents`, `reimbursement_rate`, `is_generic`,
`source`, `source_ref`.

- **Stock `NULL` = inconnu.** Ce n'est pas zéro et cela ne déclenche aucune alerte de
  stock bas.
- **Prix de vente.** `products.price` (en dirhams, décimal) reste le prix lu par les
  écrans actuels. Les nouveaux montants sont en **centimes** (`*_cents`). L'unification
  est prévue en phase 3.
- **Identifiants stables.** Une référence importée a un identifiant dérivé de son
  code-barres, identique d'une génération de la base à l'autre.

### 5.3 Caisse (POS)

Écran de vente au comptoir (`#/invoices/new`), historique des ventes (`#/invoices`),
fichier clients (`#/clients`) et réglages (`#/settings/pos`). Activé par défaut,
désactivable par `VITE_FEATURE_POS=false`.

- **Ajout d'un produit** : douchette USB (elle « tape » le code puis Entrée dans le champ de
  recherche), caméra du téléphone (`html5-qrcode`), recherche nom/DCI, ou tuile. Une
  référence sans code-barres (ajoutée depuis l'AMMPS) se vend par recherche.
- **Prix** : celui de la fiche produit (ou le tarif du client). Le caissier ne le modifie
  pas ; une baisse passe par la remise, soumise aux droits et au plafond.
- **Stock** : décrémenté **seulement s'il est connu**. Un stock connu insuffisant bloque la
  vente ; un stock inconnu (`NULL`) reste inconnu. `invoice_items.stock_tracked` mémorise
  ce qui a été décrémenté, pour le remettre à l'annulation.
- **Droits réglés par pharmacie** (`pos_settings`) : rôles autorisés à vendre, à faire une
  remise, à annuler ; plafond de remise en %. Le titulaire garde toujours tous les droits.
  En local, `manager` = titulaire et `agent` = caissier.
- **Client** : client de passage (paiement complet obligatoire) ou fiche client (nom,
  téléphone, ICE…), qui permet le paiement partiel ou à crédit.
- **Aucune suppression** : une vente s'annule avec un motif obligatoire, reste dans
  l'historique et dans `audit_log`.
- **Écritures atomiques** : en local, une seule transaction SQLite (facture, lignes,
  paiement, stock, audit) ; en Supabase, uniquement par les fonctions
  `create_invoice_transaction`, `add_invoice_payment` et `cancel_invoice`
  (`SECURITY DEFINER`, droits revérifiés côté serveur).
- **Ticket** : format 80 mm (imprimante thermique), en-tête et pied réglables, imprimé
  depuis le navigateur (`window.print`).

### 5.4 Montants

Toutes les nouvelles tables stockent les montants en **centimes entiers**. Conversion et
affichage (« 12,50 DH ») sont centralisés dans `src/utils/money.js`.

## 6. Interface

- **Langues** : français et arabe. Pour l'arabe, l'interface passe en RTL et garde les
  chiffres latins (format `fr-FR`), choix **à confirmer** avec la pharmacie. L'anglais et
  l'espagnol restent dans le code mais ne sont pas proposés.
- **Couleurs** : variables CSS définies dans `src/style.css`.
  - Le vert « croix de pharmacie » est la couleur de la marque.
  - Les fonds neutres sont légèrement teintés de vert.
  - Quatre couleurs d'état : succès, alerte, danger, info. Chacune existe en trois
    nuances (`-soft` pour le fond, `-line` pour la bordure, `-ink` pour le texte), plus
    une teinte `-solid` pour les boutons.
  - Un thème sombre complet est fourni.
  - Les textes visent un contraste d'au moins 4,5:1 (WCAG AA).
  - Les écrans utilisent ces variables, et non des couleurs codées en dur.
  - Les anciens noms (`--teal`, `--coral`…) restent comme alias.
- **Polices** : polices du système (dont Noto Sans Arabic si disponible). Rien n'est
  téléchargé, ce qui garde l'interface utilisable hors ligne.
- **Présentation de type logiciel de caisse** : menu latéral sombre groupé (Ventes,
  Catalogue, Pilotage, Administration) avec un bouton « Nouvelle vente » (F1), qui se
  réduit en barre d'icônes sur l'écran de caisse et les écrans moyens ; barre du haut avec
  horloge, langue, thème et utilisateur. Icônes au trait dessinées pour l'application
  (`AppIcon.vue`), sans dépendance ni téléchargement.
- **Raccourcis de caisse** : F1 nouvelle vente, F2 recherche, F4 client, F9 encaisser,
  + / − / Suppr sur la ligne sélectionnée, Entrée pour valider.
- **Montants en arabe** : toujours « 12,50 DH » (isolés en gauche-à-droite), et les noms
  latins des produits gardent leur sens de lecture.
- **Fonctions héritées** : seuls les rapports de School Store restent masqués
  (`APP_CONFIG.features.legacySales`).

## 7. Décisions

| Sujet | Décision | Raison |
| --- | --- | --- |
| Source de vérité | Un poste principal avec SQLite | Pas de dépendance au réseau ; pas de saisie concurrente au MVP |
| Supabase | Facultatif, base neuve | Multi-postes plus tard, sans hériter des failles de School Store |
| Base de départ | `data/pharmaopt.db` généré depuis le référentiel officiel | Catalogue utile dès le premier jour, provenance traçable |
| Ancienne base School Store | Non reprise | Demande explicite : PharmaOpt part d'une base neuve |
| Montants | Centimes entiers | Pas d'erreurs d'arrondi ; même format dans tous les adaptateurs |
| Rôles locaux | `manager` (pharmacien) et `agent` (assistant) | Seuls les responsables corrigent ou annulent |
| Firebase | Non utilisé | Retrait de la dépendance dans une PR séparée |
| Données clients | Fichier clients nominatif (nom, téléphone, ICE) | Choix de la pharmacie : factures au nom du client et ventes à crédit |
| Stock à la vente | Décrémenté seulement s'il est connu | Ne jamais inventer une quantité ; ne jamais passer en négatif sans le dire |
| Droits de caisse | Réglables par pharmacie, titulaire toujours autorisé | Chaque officine répartit différemment caisse, remises et annulations |
| Catalogue AMMPS | Mise à jour des références 2014 + ajout des spécialités commercialisées | Prix et statuts actuels ; une référence retirée n'a rien à faire en caisse |

## 8. Historique de l'audit (phase 0)

Constats faits sur le dépôt hérité de School Store, et suite donnée :

| Constat | Suite |
| --- | --- |
| Les tests finissaient en erreur : le `.wasm` de sql.js est introuvable sous jsdom | Adaptateur `local` forcé dans `test.env` |
| Pas de journal d'audit générique (la migration « audit_trail » créait seulement `stock_adjustments` et `payments`) | Table `audit_log` créée en phase 2 |
| `stock_movements` n'existait qu'en Supabase | Défini dans le nouveau schéma Supabase ; à aligner en SQLite en phase 5 |
| Persistance en OPFS et non via l'API File System Access | Documenté (§3.2) ; sauvegarde par export |
| **Bug** : `_ensureSchema` lisait le nom de colonne à l'index 2 de `PRAGMA table_info` au lieu de 1 ; toutes les migrations suivantes étaient ignorées sans message | Corrigé, avec un test de non-régression |
| **Faille Supabase** : le rôle choisi à l'inscription était copié tel quel (n'importe qui devenait `manager`) | Rôle dérivé des adhésions (§4) |
| **Faille Supabase** : produits, catégories et clients étaient lisibles par tout utilisateur connecté | RLS par pharmacie sur toutes les tables |
| Flux de facturation hérités : stock décrémenté de façon non atomique, stock négatif ramené à 0 | Fonctions masquées ; le journal n'y touche pas ; à revoir en phase 5 |
| L'interface chargeait des polices depuis Google Fonts | Remplacées par les polices du système |

## 9. Avancement et limites connues

Livré sur des branches empilées, à fusionner dans l'ordre :

| Branche | Contenu |
| --- | --- |
| `feat/pharmaopt-foundation` | Phase 0 : audit, CI, tests propres, cette note, CONTRIBUTING |
| `feat/pharmaopt-phase-1-rebranding` | Phase 1 : PharmaOpt, dirhams, fr/ar, masquage des fonctions héritées |
| `feat/pharmaopt-phase-2-sales-journal` | Phase 2 : journal des ventes, audit, import/export, sauvegarde et restauration |
| `feat/pharmaopt-supabase-schema` | Nouveau schéma Supabase, sécurisé et testé |
| `feat/pharmaopt-reference-catalog` | `data/pharmaopt.db` et catalogue officiel, champs médicament, nouvelle palette, documentation |

Limites connues :

- **Prix du catalogue** : les références rapprochées de la base AMMPS portent le PPV
  actuel (« PPV AMMPS ») ; les autres gardent le PPV 2014, signalé à l'écran.
- Le journal et le catalogue sont chargés entièrement en mémoire et filtrés dans le
  navigateur. Cela convient pour quelques dizaines de milliers de lignes ; à revoir
  (filtres SQL, pagination) avant les tests de charge pluriannuels de la phase 8.
- La liste de suggestions du journal propose les 5 709 noms du catalogue en une seule
  fois. Elle reste rapide sur un poste récent ; à remplacer par une recherche progressive
  en phase 3.
- Les copies automatiques restent sur le même poste.
- Le composant de pagination hérité affiche ses libellés en français, y compris en arabe.
- Le schéma Supabase n'a pas encore été appliqué sur un projet réel.
  `SupabaseAdapter.transaction` enchaîne les écritures une par une, sans garantie de
  tout ou rien.
- Les comptes de démonstration (`demo1234`) et le hachage local des mots de passe, qui
  n'est pas cryptographique, doivent être remplacés avant un usage réel.
- Le menu « Équipe » est visible mais ne fonctionne qu'avec Supabase.
