# 🎯 DartCam

Web app mobile qui compte les scores de fléchettes avec la caméra du téléphone.
En ligne : https://pbiscaro.github.io/dartcam/ (rien à installer ; fonctionne hors ligne après la première ouverture).

## Modes de jeu
- **X01** : 301 / 501 / 701, double out, double in, finishs proposés, moyenne sur 3 fléchettes
- **Cricket** : 15–20 + Bull, avec ou sans points
- **Tour d'horloge** : 1 → 20 puis Bull

## Bien placer le téléphone
- **De côté, entre 30 et 45°** (ou au-dessus / en dessous), jamais de face : de face, les ailettes
  cachent la pointe. L'app prévient si l'angle est trop faible.
- Fixe, sur un support, la cible remplissant le plus possible l'image, bien éclairée.
- Recalibrer dès que le téléphone bouge.

## Comment ça marche
1. **Calibration** : on touche 4 repères (bord extérieur du double 20, 6, 3, 11). L'app en déduit où se trouve
   chaque point de la cible et d'où la caméra la regarde.
2. **Détection** : quand l'image redevient stable, la zone qui a changé est la nouvelle fléchette. Les ombres et
   les variations de lumière sont écartées, puis l'axe de la fléchette est suivi jusqu'à sa pointe.
3. **Fin du tour** : quand les fléchettes sont retirées, on passe au joueur suivant.
4. **Corrections** : toucher une fléchette du tour, « Saisie », ou toucher l'image à l'endroit de l'impact.

## Tester
- `?demo` à la fin de l'adresse : fausse caméra devant une cible simulée en 3D.
- `tests/` : suite automatique (règles, géométrie, détection simulée). `tests/?seed=123` change les tirages.

En local, il faut un petit serveur web, par exemple `python -m http.server 8080` (Python doit être installé).

## Structure
| Fichier | Rôle |
|---|---|
| `js/board.js` | géométrie de la cible, calcul du score, homographie |
| `js/vision.js` | détection des fléchettes |
| `js/games.js` | règles, annulation, finishs |
| `js/app.js` | interface, caméra, calibration, rendu |
| `js/scene.js`, `js/demo.js` | cible simulée en 3D et mode démo |
| `sw.js` | fonctionnement hors ligne |

À chaque publication, augmenter le `?v=5` dans `index.html`, `js/`, `tests/` et `sw.js`.
