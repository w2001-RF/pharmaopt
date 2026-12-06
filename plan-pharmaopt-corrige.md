# PharmaOpt — Plan de transformation du projet

| | |
|---|---|
| **Dépôt cible** | `PTPCars/pharmaopt` |
| **Projet source** | fork de `w2001-RF/school-store` |
| **Branche de travail** | `feat/pharmaopt-foundation`, puis une branche par phase (`feat/pharmaopt-phase-N-…`) |
| **Devise** | MAD, affichée « DH » |
| **Langues** | français et arabe (RTL) |
| **Contraintes** | solutions gratuites et open source ; fonctionnement dégradé sans Internet |
| **Version du plan** | 2 — 6 décembre 2026 (corrigée après lecture du code du dépôt) |

---

## 1. Objectif

Transformer l'application School Store Manager en **PharmaOpt**, une application locale de gestion et d'aide à la décision pour une pharmacie marocaine.

Le développement est progressif :

1. fiabiliser l'enregistrement des opérations réelles (journal des ventes) ;
2. structurer le catalogue et les stocks ;
3. ajouter l'optimisation et la prévision seulement lorsque des données fiables existent.

### Principes métier

1. Les ventes sont consignées manuellement avec **le nom du médicament et son prix uniquement**.
2. Le système **n'invente aucune quantité**, ne suppose pas une quantité égale à 1 et ne déduit aucune sortie de stock à partir de ces seules informations.
3. La quantité est un champ **facultatif, vide par défaut**. Elle n'est renseignée que si elle est réellement connue (voir phase 2). Cela permet de commencer à collecter la donnée sans jamais la fabriquer.
4. Chaque ligne du carnet est une observation de vente indépendante, même si le même médicament apparaît plusieurs fois.
5. Deux dates sont distinguées : la **date de vente** (saisie, éventuellement inconnue ou approximative) et la **date de saisie** (horodatage automatique). Une date inconnue est marquée comme telle, jamais inventée.
6. Le modèle supporte plusieurs fournisseurs, même si un seul est utilisé au démarrage.
7. Le système reste utilisable sur le poste principal sans Internet.
8. Le MVP ne stocke aucune donnée médicale nominative de patient.
9. PharmaOpt est un outil de gestion. Il **ne remplace pas** les registres réglementaires de la pharmacie (ordonnancier, registre des substances vénéneuses et stupéfiants, etc.).

---

## 2. État initial du dépôt (constaté dans le code)

### Stack

- Vue 3, Vite, Pinia, Vue Router, Vue I18n, Vitest + ESLint + Prettier.
- `xlsx` et `html5-qrcode`.
- **Quatre adaptateurs de base de données** derrière une interface commune (`src/services/database/`) : `SQLiteAdapter` (sql.js, **adaptateur par défaut**), `LocalAdapter`, `SupabaseAdapter`, `FirebaseAdapter`. Le choix se fait via `VITE_DB_ADAPTER`.
- Schéma et migrations Supabase (`supabase/schema.sql`, `supabase/migrations/`) et une fonction Edge (`manage-organization-user`).
- Importeurs CSV, XLSX, JSON, SQL et Access (`src/services/imports/`).
- PWA déjà amorcée : `public/manifest.webmanifest` et `public/sw.js`, enregistrés en production dans `src/main.js`.

### Fonctionnalités déjà présentes (à réutiliser plutôt qu'à recréer)

- Authentification, rôles (`owner`, `manager`, `cashier`, `stockManager`, `accountant`, `viewer`) et `usePermissions`.
- Multi-organisation (multi-tenancy) avec politiques RLS côté Supabase.
- Journal d'audit (`20260901_audit_trail.sql`).
- Table `stock_movements` et transaction atomique de facture côté Supabase.
- Seuil de stock faible, retours d'articles, point de vente (POS), impression thermique.
- Traductions **fr, en, es et ar** déjà en place.
- Tests existants : `products`, `invoices`, `format`, `useHardware`, `useToast`, `ThermalPrinter`.

### Écarts et risques identifiés

| Constat | Fichier | Conséquence |
|---|---|---|
| Devise incohérente : `EUR` par défaut dans la config, `MAD` codé en dur dans `formatMoney` (le paramètre est ignoré), `EUR` dans l'imprimante thermique | `src/config/index.js`, `src/utils/format.js`, `src/services/hardware/ThermalPrinter.js` | Corriger les trois points et centraliser |
| **La facturation décrémente le stock** à partir d'une quantité, avec `Math.max(0, …)` qui masque les stocks négatifs, en mode « best-effort » non atomique hors Supabase | `src/stores/invoices.js` | Contraire aux principes 2 et 3 et à la phase 5. Ce flux ne doit pas servir au journal des ventes |
| Le nom du package et le nom de la base locale sont encore `school-store` / `school_store.db` | `package.json`, `src/services/database/index.js` | Renommer la base locale fait « disparaître » les données existantes : prévoir une migration ou un export/import |
| Persistance SQLite navigateur écrite via un fichier local (`db.export()` vers un flux d'écriture) | `src/services/database/SQLiteAdapter.js` | À vérifier : compatibilité navigateur (API File System Access disponible surtout sur Chrome/Edge), comportement en cas de fermeture brutale |
| Dépendance `firebase` présente alors que l'objectif est open source et local | `package.json` | Décider de la garder ou de la retirer en phase 0 |
| README encore celui de School Store | `README.md` | Phase 1 |

**État des droits GitHub :** l'accès en lecture est confirmé ; une tentative de création de branche a reçu une erreur 403. Aucune modification ni aucun commit n'est considéré comme effectué tant que les droits d'écriture ne sont pas accordés.

---

## 3. Décisions d'architecture à prendre en phase 0

Ces décisions conditionnent tout le reste. Elles ne doivent pas être repoussées à la fin du projet.

| Décision | Proposition par défaut pour le MVP |
|---|---|
| Source de vérité des données | **Un seul poste principal** avec l'adaptateur SQLite local. Pas de saisie concurrente sur plusieurs appareils dans le MVP. |
| Rôle de Supabase | Optionnel : sauvegarde distante ou synchronisation ultérieure, pas une dépendance du fonctionnement quotidien. Vérifier les conditions actuelles de l'offre gratuite (mise en pause des projets inactifs, quotas) avant de s'y appuyer. |
| Firebase | Désactivé pour PharmaOpt (dépendance retirée ou adaptateur non utilisé). |
| Représentation des montants | Montants stockés en **centimes (entier)** côté JavaScript et SQLite ; `DECIMAL(10,2)` côté Supabase. Arrondi unique et testé à l'affichage. |
| Flux facture / POS existant | Conservé dans le code mais **masqué du menu** PharmaOpt tant que les règles de sortie de stock ne sont pas validées. |
| Langues | fr et ar exposées dans l'interface ; en et es conservées dans le code mais masquées. Chiffres latins en arabe (à confirmer avec l'utilisateur). |
| Sauvegarde | Export complet manuel + export automatique quotidien vers un fichier ; **restauration testée dès le MVP**. |

---

## 4. Périmètre fonctionnel

### MVP

- Tableau de bord simple.
- **Journal des ventes simplifié** (priorité critique).
- Catalogue des médicaments et produits ; recherche par nom, code-barres, catégorie.
- Import initial du catalogue depuis CSV/XLSX.
- Interface française et arabe ; devise MAD.
- Fonctionnement local sur le poste principal ; PWA.
- Sauvegarde, export **et restauration testée**.
- Identification de l'utilisateur pour chaque saisie (réutilisation de l'authentification existante ou profil local simple).

### Itérations suivantes

- Fournisseurs, réceptions et commandes d'achat.
- Lots, dates de péremption, inventaires physiques, mouvements de stock.
- Alertes de rupture et de péremption.
- Rapports et indicateurs de qualité des données.
- Synchronisation multi-appareils.
- Prévision de la demande et optimisation des commandes.

### Hors périmètre initial

- Diagnostic ou recommandation thérapeutique.
- Substitution automatique de médicaments.
- Dossier médical ou données personnelles de santé des clients.
- Déduction automatique des quantités vendues à partir du prix.
- Prévisions présentées comme fiables avant constitution d'un historique exploitable.
- Remplacement des registres réglementaires (ordonnancier, etc.).

---

## 5. Plan de réalisation par phases

### Phase 0 — Préparation et audit du dépôt

**Objectif :** disposer d'une base de travail saine sans toucher à `main`.

- [ ] Obtenir les droits d'écriture sur `PTPCars/pharmaopt` (erreur 403 à résoudre).
- [ ] Créer la branche `feat/pharmaopt-foundation`.
- [ ] `npm install`, `npm run dev`, `npm test`, `npm run lint`, `npm run build` : noter les résultats (build de référence).
- [ ] Vérifier le fonctionnement de chaque adaptateur, en priorité SQLite : où et quand les données sont écrites, comportement après fermeture du navigateur, navigateurs compatibles.
- [ ] Cartographier les flux qui modifient le stock (`invoices.js`, retours, RPC `decrement_stock`, transaction Supabase).
- [ ] Trancher les décisions de la section 3 et les consigner dans `docs/architecture.md`.
- [ ] Ajouter `CONTRIBUTING.md` (conventions de branches, commits, tests).

**Livrables :** branche de travail, note d'architecture, build et tests de référence.
**Critères d'acceptation :** l'application démarre localement ; le build est reproductible ; les décisions de la section 3 sont écrites.

### Phase 1 — Rebranding et configuration pharmacie

- [ ] Renommer l'application et le package en `pharmaopt` ; mettre à jour titre HTML, `manifest.webmanifest`, icônes, README.
- [ ] Renommer la base locale (`pharmaopt.db`) avec une procédure de reprise des données existantes si nécessaire.
- [ ] Corriger la devise aux trois endroits identifiés ; faire respecter le paramètre de `formatMoney` ; format d'affichage « 12,50 DH ».
- [ ] Centraliser les paramètres métier dans `src/config/`.
- [ ] Compléter et relire les traductions fr/ar ; vérifier l'affichage RTL sur chaque écran conservé.
- [ ] Remplacer le vocabulaire magasin par le vocabulaire pharmacie.
- [ ] Masquer du menu les écrans non utilisés au MVP (POS, facturation, clients) sans les supprimer.

**Critères d'acceptation :** aucune mention visible de School Store ; prix en MAD partout (écran, export, impression) ; fr et ar utilisables ; tests de format mis à jour.

### Phase 2 — Journal des ventes simplifié (critique)

Cette phase passe **avant** le catalogue : chaque jour non saisi est de l'historique perdu, et le journal fonctionne avec des libellés libres sans catalogue.

#### Données d'une entrée (`sales_entries`)

| Champ | Obligatoire | Remarque |
|---|---|---|
| `id` | oui | UUID généré localement (utile pour une future synchronisation) |
| `sale_date` | non | Vide = date inconnue |
| `sale_date_precision` | oui | `jour`, `approximative` ou `inconnue` |
| `entered_at` | oui | Horodatage automatique de la saisie |
| `entered_by` | oui | Utilisateur ayant saisi |
| `label` | oui | Libellé tel qu'écrit dans le carnet |
| `product_id` | non | Renseigné seulement si la correspondance est confirmée |
| `price_cents` | oui | Prix enregistré, en centimes de MAD, strictement positif |
| `quantity` | non | Vide par défaut ; jamais pré-remplie |
| `comment` | non | |
| `source_ref` | non | Référence du carnet (page, ligne) pour retrouver l'original |
| `import_batch_id` | non | Pour les imports historiques |
| `status` | oui | `active` ou `annulée` (pas de suppression physique) |

#### Tâches

- [ ] Écran de saisie rapide au clavier (enchaînement de lignes sans souris).
- [ ] Sélection d'un produit du catalogue **ou** libellé libre.
- [ ] Chaque ligne reste un enregistrement distinct ; aucun regroupement automatique.
- [ ] Correction et annulation avec trace dans le journal d'audit existant (ancienne valeur, nouvelle valeur, auteur, date).
- [ ] Recherche par date, libellé, intervalle de prix, présence ou non d'un produit lié.
- [ ] Rapprochement assisté libellé → produit (suggestions, validation manuelle).
- [ ] Import de données historiques : contrôle des doublons par **lot d'import et référence source**, pas par contenu (deux lignes identiques peuvent être légitimes).
- [ ] Export CSV/XLSX.
- [ ] Tests : doublons légitimes, dates inconnues, libellés libres en arabe, prix invalides, annulation.

**Important :** ce journal n'est pas un registre fiable des quantités et ne déclenche **aucune** écriture de stock.

**Critères d'acceptation :** une ligne du carnet se saisit en quelques secondes et se retrouve ; deux lignes identiques restent deux observations ; aucune quantité ni date n'est créée implicitement ; une correction laisse une trace.

### Phase 3 — Catalogue des médicaments

**Objectif :** gérer de 1 500 à 3 000 références.

- [ ] Adapter le modèle `Product` : identifiant, nom, code-barres, catégorie, prix de vente, statut actif, dates de création/modification.
- [ ] Champs facultatifs, remplis seulement si disponibles : DCI, dosage, forme, laboratoire, présentation, prix public de vente (PPV) réglementé, prix pratiqué si différent (parapharmacie).
- [ ] Ne jamais fabriquer de valeur pour un champ inconnu.
- [ ] Recherche et filtres adaptés, tolérants aux accents et à l'arabe.
- [ ] Scan par lecteur USB (mode clavier) et par caméra.
- [ ] Import CSV/XLSX avec aperçu, validation, rapport d'erreurs, et en option une liste publique des médicaments si une source officielle exploitable et réutilisable est identifiée.
- [ ] Détection des doublons de code-barres sans fusion automatique.
- [ ] Export de sauvegarde du catalogue.

**Critères d'acceptation :** import contrôlé de plusieurs milliers de références ; recherche fluide (objectif : moins de 200 ms sur le poste principal) ; erreurs d'import explicites ; aucune donnée existante perdue.

### Phase 4 — Fournisseurs, achats et réceptions

- [ ] Référentiel fournisseurs (coordonnées professionnelles, conditions commerciales).
- [ ] Relation produit ↔ plusieurs fournisseurs : référence fournisseur, prix d'achat, délai estimé, historique des prix.
- [ ] Commandes d'achat : brouillon, envoyée, partiellement reçue, reçue, annulée.
- [ ] Réceptions, y compris **sans commande préalable** (livraisons non commandées, dépannages).
- [ ] Réceptions partielles.
- [ ] Import/export des commandes.

**Critères d'acceptation :** plusieurs fournisseurs enregistrés ; une commande créée et réceptionnée partiellement sans perte de traçabilité.

### Phase 5 — Stocks, lots et péremption

Réutiliser la table `stock_movements` existante en l'étendant (lot, motif, source), plutôt que d'en créer une nouvelle.

- [ ] Lots : numéro, quantité reçue, date de péremption.
- [ ] Réceptions enregistrées comme mouvements entrants.
- [ ] Ajustements d'inventaire avec motif et utilisateur.
- [ ] Sorties uniquement lorsqu'une quantité réelle est connue et validée.
- [ ] Stock **calculé à partir des mouvements** ; un stock négatif est signalé comme anomalie, jamais ramené silencieusement à zéro (à corriger dans le code hérité).
- [ ] FEFO pour proposer le lot qui expire le plus tôt.
- [ ] Alertes de péremption et de stock faible (réutiliser le seuil existant).
- [ ] Sessions d'inventaire physique.
- [ ] Transactions atomiques pour toute opération de stock, quel que soit l'adaptateur.

**Dépendance :** aucune décrémentation automatique à partir des ventes tant que la saisie ne fournit pas une quantité réelle et que les règles ne sont pas validées par le pharmacien responsable.

**Critères d'acceptation :** stock recalculable à partir des mouvements ; lots et péremptions traçables ; ajustements auditables.

### Phase 6 — Rapports et indicateurs

Les rapports simples du journal (nombre de lignes et montant enregistré par jour) peuvent être livrés dès la phase 2.

- [ ] Ventes enregistrées par jour/semaine/mois.
- [ ] Chiffre d'affaires **enregistré**, avec mention des limites (lignes sans date, couverture du carnet).
- [ ] Classement des produits par nombre d'observations et par montant enregistré.
- [ ] Suivi des stocks, lots et péremptions lorsque ces données existent.
- [ ] Suivi des achats et des prix fournisseurs.
- [ ] Indicateurs de qualité : part des lignes liées au catalogue, part avec date connue, part avec quantité connue.
- [ ] Export CSV/XLSX.

**Précaution :** sans quantités fiables ni coûts d'achat complets, ne pas présenter les classements comme des volumes vendus ni calculer une marge réelle.

### Phase 7 — Recherche opérationnelle et optimisation

**Préalable :** plusieurs mois de données avec quantités, stocks vérifiés, réceptions et délais.

#### Cas d'usage prioritaires

1. Prévention des ruptures.
2. Réduction du surstock.
3. Gestion des péremptions.
4. Panier de commande sous contrainte de budget.
5. Comparaison des fournisseurs (prix, délai, disponibilité).

#### Modèles envisageables

- Classification ABC lorsque l'historique est représentatif.
- Point de commande : demande moyenne pendant le délai fournisseur + stock de sécurité.
- FEFO (déjà en phase 5).
- Programmation linéaire ou mixte avec OR-Tools (budget, minimums de commande, contraintes fournisseur). OR-Tools étant une bibliothèque Python/C++, prévoir soit un petit service local, soit un solveur exécutable dans le navigateur (par exemple `glpk.js` ou HiGHS en WebAssembly) pour rester sans serveur.
- Scénarios de sensibilité (délais, variabilité de la demande).

**Critères d'acceptation :** chaque recommandation affiche les données utilisées, les hypothèses, les contraintes et une explication compréhensible ; l'utilisateur garde la décision finale.

### Phase 8 — Fiabilité, synchronisation et mise en production

L'authentification, les rôles et l'audit existent déjà : cette phase les **adapte et les vérifie** plutôt que de les créer.

- [ ] Adapter les rôles existants à la pharmacie (pharmacien titulaire, pharmacien assistant, préparateur…) et vérifier les autorisations côté interface et côté données.
- [ ] Sauvegarde/restauration testée sur un poste vierge.
- [ ] Protection contre les doubles soumissions.
- [ ] Si plusieurs appareils : file locale d'opérations avec identifiant unique, synchronisation idempotente, résolution explicite des conflits (jamais d'écrasement silencieux).
- [ ] Tests hors ligne et de reprise de synchronisation.
- [ ] Tests de charge sur plusieurs milliers de références et plusieurs années de journal.
- [ ] Validation par le pharmacien responsable.
- [ ] Vérification des obligations applicables au Maroc, notamment la loi 09-08 sur la protection des données personnelles (CNDP) et les règles professionnelles de la pharmacie, auprès des personnes compétentes.

---

## 6. Modèle de données cible

| Entité | Rôle | Statut |
|---|---|---|
| `organizations`, `profiles` / membres | Pharmacie, utilisateurs et rôles | Existe, à adapter |
| `categories` | Catégories de produits | Existe |
| `products` | Catalogue | Existe, à étendre |
| `sales_entries` | Ligne fidèle au carnet | **Nouveau** |
| `import_batches` | Traçabilité des imports | **Nouveau** |
| `audit_log` | Journal d'audit | Existe |
| `suppliers` | Fournisseurs | Nouveau |
| `product_suppliers` | Produit ↔ fournisseur, conditions, prix | Nouveau |
| `purchase_orders`, `purchase_items` | Commandes d'achat | Nouveau |
| `receptions`, `reception_items` | Réceptions, avec ou sans commande | Nouveau |
| `lots` | Lots et dates de péremption | Nouveau |
| `stock_movements` | Entrées, sorties, ajustements | Existe, à étendre |
| `inventory_sessions`, `inventory_items` | Inventaires physiques | Nouveau |
| `daily_product_stats` | Agrégats calculés (vue ou table recalculable) | Nouveau |
| `optimization_runs` | Historique des calculs et recommandations | Nouveau |
| `invoices`, `invoice_items`, `clients` | Facturation héritée | Existe, masqué au MVP |

Chaque nouvelle entité doit être implémentée dans l'interface `DatabaseAdapter` et au minimum dans l'adaptateur retenu en phase 0 ; les migrations Supabase sont tenues à jour si Supabase reste prévu.

---

## 7. Architecture technique

- **Frontend :** Vue 3, Vite, Pinia, Vue Router.
- **Interface :** Vue I18n, français/arabe, RTL.
- **PWA :** service worker existant à compléter (mise en cache de l'application et du fichier `.wasm` de sql.js).
- **Données :** adaptateur choisi en phase 0 (SQLite local par défaut) ; Supabase en option.
- **Scan :** lecteur USB en mode clavier et caméra via `html5-qrcode`.
- **Import/export :** CSV et XLSX (importeurs existants).
- **Optimisation :** décidée en phase 7 (solveur WebAssembly ou service Python local avec OR-Tools).

Pas de backend FastAPI/PostgreSQL tant que le MVP est satisfait par la stack existante. Une migration vers un serveur local ne sera décidée qu'après un audit et des tests multi-appareils.

---

## 8. Stratégie de tests

- [ ] Calculs de montants en centimes, arrondis et formats MAD.
- [ ] Journal : doublons légitimes, dates inconnues, libellés libres arabes, prix invalides, annulation, quantité jamais pré-remplie.
- [ ] Import : colonnes manquantes, codes-barres dupliqués, caractères arabes, encodages.
- [ ] Persistance après fermeture brutale et redémarrage du navigateur.
- [ ] Sauvegarde puis restauration sur poste vierge (dès le MVP).
- [ ] Réceptions partielles et réceptions sans commande.
- [ ] Mouvements de stock, stock négatif signalé, inventaire.
- [ ] FEFO et alertes de péremption.
- [ ] Interface RTL.
- [ ] PWA hors ligne.
- [ ] Synchronisation répétée et idempotence (si multi-appareils).

Les tests sont lancés à chaque push via une intégration continue gratuite (GitHub Actions : `lint`, `test`, `build`).

---

## 9. Ordre de livraison

| Ordre | Livraison | Priorité |
|---|---|---|
| 1 | Droits GitHub, audit du dépôt, décisions d'architecture | Bloquante |
| 2 | Rebranding PharmaOpt, MAD, fr/ar | Haute |
| 3 | Journal des ventes simplifié + sauvegarde/restauration | Critique |
| 4 | Catalogue, recherche, import | Haute |
| 5 | Fournisseurs, commandes, réceptions | Moyenne |
| 6 | Lots, inventaires, péremption | Haute (dépend de 5 pour les réceptions) |
| 7 | Rapports et qualité des données | Moyenne (rapports du journal dès l'étape 3) |
| 8 | Optimisation et prévisions | Après collecte de données |
| 9 | Synchronisation multi-appareils, durcissement, validation terrain | Avant production multi-postes |

---

## 10. Conditions de validation avant mise en production

- [ ] Le pharmacien responsable valide les écrans et les règles métier.
- [ ] Le catalogue initial est contrôlé et sauvegardé.
- [ ] Les montants sont correctement gérés en MAD (écran, export, impression).
- [ ] Les données du carnet sont reproduites sans quantité ni date inventées.
- [ ] Les opérations de stock proviennent de réceptions, comptages ou sorties réelles.
- [ ] La restauration d'une sauvegarde a été testée.
- [ ] Les conflits entre appareils sont traités explicitement (si plusieurs appareils).
- [ ] Les utilisateurs et permissions sont vérifiés.
- [ ] Les obligations réglementaires et de protection des données applicables au Maroc ont été vérifiées auprès des personnes compétentes.

---

## 11. Questions encore ouvertes

| Question | Phase concernée |
|---|---|
| Le carnet indique-t-il la date de chaque vente, ou seulement une date par page ? | 2 |
| Les prix saisis sont-ils toujours des prix de vente au détail (PPV) ? Y a-t-il des remises ? | 2 |
| La quantité est-elle parfois connue au moment de la saisie ? | 2 |
| Le catalogue initial existe-t-il dans un fichier, ou sera-t-il constitué progressivement ? | 3 |
| Quel est le processus réel de réception et de comptage des stocks ? | 4–5 |
| Faut-il plusieurs appareils en saisie simultanée, et lequel hébergera la base ? | 0 puis 8 |
| Où seront conservées les copies de sauvegarde (clé USB, second poste, cloud) ? | 2 |

---

## 12. Règles de conduite du développement

Chaque phase est livrée dans une branche dédiée issue de `feat/pharmaopt-foundation`, fusionnée par pull request, avec :

1. la description du besoin ;
2. les fichiers modifiés ;
3. les migrations de données éventuelles ;
4. les tests exécutés et leurs résultats ;
5. les limites connues ;
6. une procédure de retour arrière si la modification touche aux données.

**Ne pas supprimer une fonctionnalité existante avant d'avoir confirmé qu'elle n'est pas réutilisable : la masquer d'abord. Ne jamais modifier directement `main`.**

---

## Annexe — Corrections apportées à la version 1

1. **État du dépôt corrigé** : auth, rôles, multi-organisation, audit, `stock_movements`, PWA, traduction arabe et quatre adaptateurs (dont Firebase) existent déjà. Les phases concernées passent de « créer » à « adapter ».
2. **Risque ajouté** : le flux de facturation hérité décrémente le stock et ramène silencieusement les stocks négatifs à zéro ; il est masqué au MVP et sa correction est planifiée.
3. **Devise** : l'incohérence porte sur trois fichiers, pas seulement sur la valeur par défaut.
4. **Journal des ventes avancé** avant le catalogue, car c'est la seule donnée produite aujourd'hui et il fonctionne sans catalogue.
5. **Décisions d'architecture** (source de vérité, poste unique, montants en centimes) ramenées en phase 0 au lieu d'être repoussées.
6. **Dates** : date de vente et date de saisie sont toutes deux stockées ; la question est tranchée dans le modèle.
7. **Quantité facultative** ajoutée pour collecter la donnée sans l'inventer — condition nécessaire à la phase 7.
8. **Doublons à l'import** détectés par lot et référence source, ce qui lève la contradiction avec le principe « deux lignes identiques restent distinctes ».
9. **Restauration testée dès le MVP** (une sauvegarde jamais restaurée n'est pas une sauvegarde).
10. **Identification de l'utilisateur dès le MVP**, nécessaire aux corrections tracées et aux ajustements de stock.
11. **Réceptions sans commande** ajoutées ; stock négatif signalé au lieu d'être écrasé.
12. **Contexte marocain** : PPV, loi 09-08 / CNDP, non-remplacement des registres réglementaires.
13. **OR-Tools** : précision sur l'exécution sans serveur.
14. **Mise en forme** : tableaux convertis en Markdown standard, niveaux de titres cohérents, intégration continue ajoutée.
