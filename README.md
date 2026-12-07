# PharmaOpt

Logiciel de gestion pour une pharmacie d'officine au Maroc.

- Interface en **français** et en **arabe** (de droite à gauche).
- Montants en **dirhams** : « 12,50 DH ».
- Fonctionne **sans Internet** sur le poste de la pharmacie.

Aujourd'hui, PharmaOpt sert à :

- **saisir le carnet de ventes** rapidement, au clavier, ligne par ligne, sans rien
  inventer : une quantité ou une date inconnue reste vide ;
- **retrouver un médicament** parmi 5 709 références officielles, par nom, DCI ou
  code-barres ;
- **garder une trace** de chaque correction et de chaque annulation ;
- **sauvegarder et restaurer** les données du poste.

Les achats, le stock par lot, les péremptions et l'aide à la commande viendront ensuite.
La feuille de route est dans [`plan-pharmaopt-corrige.md`](plan-pharmaopt-corrige.md).

> PharmaOpt est un outil de gestion. Il **ne remplace pas** les registres
> réglementaires de la pharmacie (ordonnancier, registre des substances vénéneuses et
> des stupéfiants…) et ne conserve **aucune donnée médicale nominative**.

## Démarrer

```bash
npm ci
cp .env.example .env
npm run dev
```

Ouvrez l'adresse affichée, puis connectez-vous avec `manager@demo.com` / `demo1234`
(pharmacien) ou `agent@demo.com` / `demo1234` (assistant). **Changez ces comptes avant
un usage réel.**

## Les données

### Au premier lancement

L'application charge [`data/pharmaopt.db`](data/pharmaopt.db), une base livrée avec elle.
Elle contient :

- le catalogue des médicaments issu du référentiel officiel publié sur data.gov.ma ;
- les comptes de démonstration ;
- aucune vente.

**Les prix de ce référentiel datent de 2014 : vérifiez-les.** Source, licence, limites et
procédure pour régénérer la base : [`data/README.md`](data/README.md).

### Ensuite

La base vit dans le stockage privé du navigateur, sur ce poste et pour cette adresse
uniquement. Trois règles en découlent :

1. utilisez toujours **le même navigateur** (Chrome ou Edge) **et la même adresse** ;
2. « Effacer les données du site » **efface la base** ;
3. exportez régulièrement une sauvegarde depuis l'écran **Sauvegarde**, vers une clé USB
   ou un autre poste. L'application fait aussi une copie automatique par jour, mais
   celle-ci reste sur le même poste.

### Version en ligne (facultative)

Pour utiliser PharmaOpt sur plusieurs postes, une base Supabase peut remplacer la base
locale. Schéma, rôles et mise en place : [`supabase/README.md`](supabase/README.md).

## Commandes

| Commande | Rôle |
| --- | --- |
| `npm run dev` | Lance l'application en développement |
| `npm run build` | Produit la version à déployer dans `dist/` |
| `npm run test:run` | Lance les tests |
| `npm run lint` | Vérifie le code |
| `npm run db:build` | Régénère `data/pharmaopt.db` à partir du fichier officiel |
| `npm run db:export-supabase -- <id>` | Prépare le catalogue pour une pharmacie Supabase (voir [`supabase/README.md`](supabase/README.md)) |

## Configuration

Les variables se règlent dans `.env` ; la liste complète est dans
[`.env.example`](.env.example).

| Variable | Valeur par défaut | Rôle |
| --- | --- | --- |
| `VITE_DB_ADAPTER` | `sqlite` | `sqlite` (local, hors ligne) ou `supabase` (en ligne) |
| `VITE_SQLITE_DB_NAME` | `pharmaopt.db` | Nom de la base dans le navigateur |
| `VITE_APP_CURRENCY` | `MAD` | Devise |
| `VITE_FEATURE_LEGACY_SALES` | `false` | Réaffiche facturation, caisse, clients et rapports hérités (base locale uniquement) |
| `VITE_BASE_PATH` | `/` | Sous-chemin de déploiement, par exemple `/pharmaopt/` |

## Documentation

| Document | Contenu |
| --- | --- |
| [`docs/architecture.md`](docs/architecture.md) | Choix techniques et limites connues |
| [`data/README.md`](data/README.md) | Base livrée, source officielle et licence |
| [`supabase/README.md`](supabase/README.md) | Version en ligne : schéma, rôles, sécurité |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | Règles de contribution |

## Contribuer

Ne modifiez jamais `main` directement : créez une branche par sujet, puis ouvrez une
demande de fusion. Les détails sont dans [`CONTRIBUTING.md`](CONTRIBUTING.md).

## Licence des données

Le catalogue des médicaments provient du Portail Open Data du Maroc (data.gov.ma). Il est
diffusé sous [Open Database License (ODbL) 1.0](https://opendatacommons.org/licenses/odbl/1-0/) :
voir [`data/README.md`](data/README.md).
