# Tests de bout en bout (Robot Framework)

Suites Robot Framework + [Browser library](https://robotframework-browser.org/) (Playwright),
exécutées contre l'application en mode SQLite local, dans un vrai navigateur Chromium.

## Installation (une fois)

```bash
pip install -r e2e/requirements.txt
rfbrowser init chromium
npm run db:build            # data/pharmaopt.db : base de départ de l'application
```

## Lancer

```bash
npm run test:e2e                                 # toutes les suites, sans fenêtre
npm run test:e2e -- e2e/tests/03_register.robot  # une suite
npm run test:e2e -- --test "Cash Sale*"          # un test (options passées à robot)
E2E_HEADED=1 npm run test:e2e                    # voir le navigateur
E2E_BASE_URL=http://localhost:5188/ npm run test:e2e   # serveur déjà lancé
```

`e2e/run.mjs` démarre Vite (`VITE_DB_ADAPTER=sqlite`) sur le port 5189 (`E2E_PORT`), lance
`python -m robot`, puis arrête le serveur. Rapport : `e2e/results/report.html`, journal
détaillé avec captures d'écran des échecs : `e2e/results/log.html`.

## Couverture

| Suite | Vérifie |
|---|---|
| `01_auth` | connexion, mauvais mot de passe, déconnexion, pages protégées |
| `02_dashboard` | bouton « Nouvelle vente », raccourci F1, menu |
| `03_register` | ticket, quantités, encaissement et monnaie rendue, client de passage sans crédit, fiche client et vente à crédit, annulation avec motif, réglages du ticket |
| `04_roles` | caissier : vend, sans remise, sans annulation, réglages en lecture seule |
| `05_journal_catalogue` | journal (2 lignes, annulation motivée, historique), recherche catalogue |
| `06_i18n` | arabe : `dir=rtl`, libellés traduits, montants « 12,50 DH » |

Chaque test ouvre un contexte de navigateur neuf : stockage vide, la base est recopiée
depuis `data/pharmaopt.db` au chargement. Les tests ne dépendent donc pas les uns des autres.
Un test échoue aussi si la page lève une erreur JavaScript non interceptée.
