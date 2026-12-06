# PharmaOpt

Application locale de gestion et d'aide à la décision pour une pharmacie marocaine.
Interface en français et en arabe, montants en dirhams (« 12,50 DH »), fonctionnement
sans Internet sur le poste principal.

> PharmaOpt est un outil de gestion. Il **ne remplace pas** les registres
> réglementaires de la pharmacie (ordonnancier, registre des substances vénéneuses et
> stupéfiants, etc.) et ne stocke aucune donnée médicale nominative.

Projet issu de School Store Manager. Feuille de route : [`plan-pharmaopt-corrige.md`](plan-pharmaopt-corrige.md).
Décisions techniques : [`docs/architecture.md`](docs/architecture.md).

## Démarrage

```bash
npm ci
cp .env.example .env     # adaptateur sqlite par défaut
npm run dev
```

Comptes de démonstration créés dans une base neuve : `manager@demo.com` / `demo1234`
(pharmacien) et `agent@demo.com` / `demo1234` (assistant). **Changez-les avant un usage
réel.**

## Où sont les données ?

Avec l'adaptateur `sqlite` (par défaut), la base `pharmaopt.db` est conservée dans le
stockage privé du navigateur (OPFS), sur ce poste, pour cette adresse :

- utilisez toujours **le même navigateur (Chrome ou Edge) et la même adresse** ;
- « Effacer les données du site » supprime la base ;
- faites des **exports réguliers** depuis l'écran *Sauvegarde* vers une clé USB ou un
  second poste.

Une base School Store existante (`school_store.db`) est reprise automatiquement au
premier lancement (copie ; l'original est conservé).

## Commandes

| Commande | Rôle |
| --- | --- |
| `npm run dev` | Serveur de développement |
| `npm run lint` | ESLint |
| `npm run test:run` | Tests (Vitest) |
| `npm run build` | Build de production dans `dist/` |

## Configuration

Voir [`.env.example`](.env.example). Principales variables :

| Variable | Défaut | Rôle |
| --- | --- | --- |
| `VITE_DB_ADAPTER` | `sqlite` | `sqlite`, `local`, `supabase` (optionnel) |
| `VITE_SQLITE_DB_NAME` | `pharmaopt.db` | Nom du fichier de base |
| `VITE_APP_CURRENCY` | `MAD` | Devise |
| `VITE_FEATURE_LEGACY_SALES` | `false` | Réaffiche facturation, POS, clients et rapports hérités |
| `VITE_BASE_PATH` | `/` | Sous-chemin de déploiement (ex. `/pharmaopt/`) |

## Version en ligne (Supabase, optionnel)

Le schéma de base de données d'un **nouveau** projet Supabase est dans
[`supabase/schema.sql`](supabase/schema.sql) ; procédure de mise en place, rôles et sécurité :
[`supabase/README.md`](supabase/README.md).

## Contribuer

Voir [`CONTRIBUTING.md`](CONTRIBUTING.md). Ne jamais modifier `main` directement.
