# 🎯 DartCam

Web app mobile (PWA) qui compte les scores de fléchettes avec la caméra du téléphone.
Fonctionne dans le navigateur (Chrome Android, Safari iOS) : rien à installer, pas de serveur.

## Modes de jeu
- **X01** : 301 / 501 / 701, double out, double in, finishs proposés, moyenne sur 3 fléchettes
- **Cricket** : 15–20 + Bull, avec ou sans points
- **Tour d'horloge** : 1 → 20 puis Bull

## Comment ça marche
1. **Calibration** : on touche 4 repères sur l'image (bord extérieur du double 20, 6, 3, 11).
   On en tire une *homographie* qui fait correspondre chaque pixel à une position sur la cible (en mm),
   même si le téléphone filme de biais.
2. **Détection** : l'app garde une image de référence. Quand l'image redevient stable après un
   mouvement, la zone qui a changé est la nouvelle fléchette. Sa pointe est l'extrémité la plus fine de la
   tache (les ailettes sont larges).
3. **Fin du tour** : quand l'image redevient identique à la cible vide (fléchettes retirées), on passe
   automatiquement au joueur suivant.
4. **Corrections** : toucher une fléchette du tour pour la corriger, « Saisie » pour le pavé manuel,
   ou toucher directement l'image à l'endroit de la fléchette.

## Lancer en local (PC)
```powershell
python -m http.server 8080 --directory dartcam
```
Puis ouvrir http://localhost:8080 (webcam du PC) ou http://localhost:8080/?demo
(fausse caméra avec une cible dessinée et un bouton « Lancer », pour tester sans matériel).

## Sur le téléphone
Le navigateur n'autorise la caméra qu'en **HTTPS**. Le plus simple : héberger le dossier `dartcam`
gratuitement (GitHub Pages, Netlify Drop, Cloudflare Pages…), puis l'ouvrir sur le téléphone et
« Ajouter à l'écran d'accueil ».

## Conseils pour une bonne détection
- Téléphone **fixe** (pied, support), cible entièrement visible, bon éclairage sans ombres qui bougent.
- Recalibrer dès que le téléphone bouge.
- Réglages ⚙ : *sensibilité* si des fléchettes ne sont pas vues (ou si du bruit est détecté),
  *pointe* « plus basse / plus haute » si la caméra est sur le côté, *prolongement de la pointe*
  si les coups sont systématiquement décalés vers le corps de la fléchette.
- La précision dépend beaucoup de l'angle : de face, la pointe est cachée par la fléchette ; un angle
  de 30–45° sur le côté ou par dessous marche mieux.

## Structure
| Fichier | Rôle |
|---|---|
| `js/board.js` | géométrie de la cible, calcul du score, homographie |
| `js/vision.js` | détection des fléchettes (différence d'images, tache, pointe) |
| `js/games.js` | règles X01 / Cricket / Tour d'horloge, annulation, finishs |
| `js/app.js` | interface, caméra, calibration, rendu |
| `js/demo.js` | fausse caméra pour tester (`?demo`) |
