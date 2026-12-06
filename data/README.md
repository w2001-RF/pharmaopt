# Données livrées avec PharmaOpt

| Fichier | Contenu |
| --- | --- |
| `pharmaopt.db` | Base SQLite de départ, chargée au **premier lancement** sur un poste |
| `sources/ref-des-medicaments-cnops-2014.xlsx` | Fichier officiel d'origine, non modifié |

## Ce que contient `pharmaopt.db`

- Le schéma complet de l'application : catalogue, journal des ventes, audit, imports.
  C'est le code de l'application (`SQLiteAdapter`) qui le crée.
- Trois catégories : Médicaments, Parapharmacie, Dispositifs médicaux.
- Deux comptes de démonstration : `manager@demo.com` et `agent@demo.com`, mot de passe
  `demo1234`. **À remplacer avant tout usage réel.**
- **5 709 médicaments** issus du référentiel officiel. Pour chacun : nom, code-barres
  (EAN-13), DCI, dosage, forme, présentation, PPV, prix hôpital, taux de remboursement,
  princeps ou générique.
- Aucune vente, aucun stock, aucune donnée de patient.

Au premier lancement, l'application copie cette base dans le stockage privé du navigateur.
Ensuite elle n'y touche plus : la mettre à jour ne modifie pas les données d'un poste
déjà en service.

## Source et licence

> **Référentiel des médicaments**, fichier « Réf des médicaments » (CNOPS, 2014).
> Portail Open Data du Maroc, <https://data.gov.ma/data/fr/dataset/referentiel-des-medicaments>.
> Licence : [Open Database License (ODbL) 1.0](https://opendatacommons.org/licenses/odbl/1-0/).

L'ODbL autorise la réutilisation à deux conditions :

- citer la source ;
- diffuser toute base dérivée sous la même licence.

`pharmaopt.db` est une base dérivée : sa partie catalogue est donc diffusée sous ODbL,
avec la mention ci-dessus. L'empreinte SHA-256 du fichier source est enregistrée dans la
table `app_meta`.

## Limites à connaître

- **Les prix datent de 2014.** C'est la seule liste officielle publiée en fichier
  téléchargeable ; l'AMMPS ne propose plus qu'une recherche en ligne. Le pharmacien doit
  vérifier un prix avant de s'en servir. L'écran *Médicaments* le rappelle et chaque prix
  y porte la mention « PPV 2014 ».
- **208 médicaments sont écartés** parce qu'ils n'ont pas de PPV : ils sont réservés à
  l'hôpital.
- Le stock est laissé **inconnu** (vide), pas à zéro : une référence du catalogue n'est
  pas un produit en rayon.
- Le laboratoire et la classe thérapeutique ne figurent pas dans la source ; ces champs
  restent vides.
- Le nom affiché est construit à partir du nom commercial, du dosage et de la
  présentation, par exemple `ZELDOX 40 MG — 1 BOITE 14 GELULE`. Sans cela, plusieurs
  présentations porteraient le même nom.

## Régénérer la base

```bash
npm run db:build                        # depuis le fichier de data/sources/
npm run db:build -- chemin/nouveau.xlsx # depuis une version plus récente du fichier
```

Le script `scripts/build-reference-db.mjs` crée la base à partir de zéro, sans accès
réseau. Un même code-barres donne toujours le même identifiant de produit, ce qui garde
les liens du journal valables d'une génération à l'autre. Les colonnes attendues et les
règles de conversion sont dans `src/services/catalog/referenceCatalog.js`.
