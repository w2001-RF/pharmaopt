# Diagrammes des processus métier

Pages HTML autonomes (ouvrir dans un navigateur). Chaque boîte renvoie vers le code source
qui porte la règle, au commit `388245c`.

| Diagramme | Contenu |
|---|---|
| [pos-sale.html](pos-sale.html) | Vente au comptoir : scan → ticket → encaissement → droits, remise, client de passage, stock → transaction unique → ticket imprimé |
| [invoice-lifecycle.html](invoice-lifecycle.html) | Statuts d'une vente : ticket ouvert, refusée, payée, en attente (crédit), annulée ; retours |
| [sales-journal.html](sales-journal.html) | Journal des ventes : saisie rapide, import de fichier, correction tracée, annulation motivée |
| [catalogue-build.html](catalogue-build.html) | Construction du catalogue : CNOPS 2014 + AMMPS → data/pharmaopt.db → poste (OPFS) / export Supabase |

Les fichiers `*.archify.json` sont les sources des diagrammes ([Archify](https://github.com/tt-a1i/archify)) :
`node <archify>/bin/archify.mjs deliver workflow docs/diagrams/pos-sale.archify.json docs/diagrams/pos-sale.html --repo-root .`
