---
title: Raccourcis clavier
description: Tous les gestes de souris et raccourcis clavier de l'éditeur de Psice.
---

Dans Psice, appuie sur <kbd>?</kbd> (ou clique sur **Raccourcis (?)** dans la barre d'état) pour
afficher cette liste à tout moment.

## Fichier

| Raccourci             | Action                                  |
| --------------------- | --------------------------------------- |
| <kbd>Ctrl+N</kbd>     | Nouveau schéma                          |
| <kbd>Ctrl+O</kbd>     | Ouvrir un schéma (Psice ou LTspice)     |
| <kbd>Ctrl+S</kbd>     | Enregistrer le schéma                   |
| <kbd>Ctrl+Maj+S</kbd> | Enregistrer le schéma sous un autre nom |
| <kbd>Ctrl+,</kbd>     | Ouvrir les paramètres                   |

## Sélection

| Geste                                 | Action                                                                     |
| ------------------------------------- | -------------------------------------------------------------------------- |
| Clic                                  | Sélectionner                                                               |
| <kbd>Maj</kbd> + clic                 | Ajouter ou retirer de la sélection                                         |
| Glisser de haut en bas dans le vide   | Sélectionner ce qui est entièrement dans la zone (tronçons de fil compris) |
| Glisser de bas en haut dans le vide   | Sélectionner tout ce qui touche la zone (rectangle vert en pointillés)     |
| <kbd>Maj</kbd> + glisser dans le vide | Ajouter ce que la zone prend, retirer ce qui était déjà sélectionné        |
| <kbd>Ctrl+A</kbd>                     | Tout sélectionner                                                          |
| <kbd>Échap</kbd>                      | Vider la sélection                                                         |

## Modifier

| Geste                                                            | Action                                                                                            |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Glisser                                                          | Déplacer la sélection (les fils suivent)                                                          |
| <kbd>Ctrl</kbd> + glisser                                        | Déplacer sans que les fils suivent                                                                |
| Flèches                                                          | Déplacer la sélection d'un pas                                                                    |
| <kbd>R</kbd>                                                     | Tourner                                                                                           |
| <kbd>Maj+R</kbd>                                                 | Tourner de 45° (composants à deux broches) ; un texte libre : tourner dans l'autre sens           |
| <kbd>M</kbd>                                                     | Miroir                                                                                            |
| Glisser un nom ou une valeur                                     | Déplacer ce texte seul (demi-case, près de son composant)                                         |
| <kbd>O</kbd>                                                     | Replacer automatiquement les textes de la sélection                                               |
| <kbd>Suppr</kbd> / <kbd>Retour arrière</kbd>                     | Supprimer                                                                                         |
| <kbd>Ctrl+C</kbd> / <kbd>Ctrl+V</kbd>                            | Copier / coller (avec de nouveaux noms)                                                           |
| <kbd>Ctrl+D</kbd>                                                | Dupliquer la sélection                                                                            |
| Clic (après coller ou dupliquer)                                 | Poser la copie qui suit la souris (<kbd>R</kbd> / <kbd>M</kbd> avant : la tourner / la retourner) |
| <kbd>Ctrl+Z</kbd> / <kbd>Ctrl+Y</kbd> (ou <kbd>Ctrl+Maj+Z</kbd>) | Annuler / rétablir                                                                                |
| Double-clic sur un composant                                     | Changer sa valeur sur le schéma                                                                   |
| Clic droit sur un composant                                      | Menu des actions                                                                                  |

## Composants

| Geste                          | Action                                                          |
| ------------------------------ | --------------------------------------------------------------- |
| <kbd>1</kbd> à <kbd>9</kbd>    | Choisir l'un des neuf premiers outils de la palette             |
| <kbd>Ctrl+K</kbd>              | Rechercher un composant ou un modèle réel (LT1055…) et le poser |
| <kbd>Ctrl+F</kbd>              | Rechercher un composant dans la palette                         |
| <kbd>Entrée</kbd> (recherche)  | Choisir le premier composant trouvé                             |
| <kbd>Échap</kbd> (recherche)   | Effacer la recherche                                            |
| Clic (outil composant)         | Poser le composant                                              |
| <kbd>Échap</kbd> ou clic droit | Arrêter de poser                                                |

## Fils

| Geste                                    | Action                                                              |
| ---------------------------------------- | ------------------------------------------------------------------- |
| <kbd>W</kbd>, ou tirer depuis une broche | Tracer un fil                                                       |
| Clic (outil fil)                         | Coude, ou fin du fil sur une broche ou un fil                       |
| Double-clic (outil fil)                  | Finir le fil dans le vide                                           |
| <kbd>Échap</kbd> (outil fil)             | Enlever le dernier coude                                            |
| Clic sur un fil                          | Sélectionner un coude ou un tronçon, à glisser (dans tous les sens) |
| Double-clic sur un fil                   | Sélectionner le fil entier                                          |
| <kbd>Suppr</kbd> (coude / tronçon)       | Supprimer le fil entier / couper le fil à cet endroit               |

## Texte libre

| Geste                                     | Action                                       |
| ----------------------------------------- | -------------------------------------------- |
| <kbd>T</kbd>, puis clic                   | Poser un texte, à écrire dans les propriétés |
| Double-clic sur un texte                  | Modifier son contenu                         |
| <kbd>Ctrl+Entrée</kbd> / <kbd>Échap</kbd> | Valider / annuler la saisie du texte         |

## Sonde

| Geste                                          | Action                                            |
| ---------------------------------------------- | ------------------------------------------------- |
| <kbd>P</kbd>                                   | Sonder (après une simulation)                     |
| Clic sur un fil (sonde)                        | Tracer la tension de son nœud                     |
| Clic sur un composant (sonde)                  | Tracer le courant qui le traverse                 |
| <kbd>Alt</kbd> + clic sur un composant (sonde) | Tracer la puissance dissipée (`v·i`, en W)        |
| Nouveau clic (sonde)                           | Retirer la sonde                                  |
| <kbd>Ctrl</kbd> + clic sur deux points (sonde) | Tracer leur différence (point `+` puis point `−`) |
| <kbd>Échap</kbd> (sonde)                       | Arrêter de sonder                                 |

## Vue

| Geste                           | Action                    |
| ------------------------------- | ------------------------- |
| Molette                         | Zoom                      |
| <kbd>F</kbd>                    | Ajuster la vue au circuit |
| Clic droit ou molette maintenus | Déplacer la vue           |

## Aide

| Raccourci             | Action                          |
| --------------------- | ------------------------------- |
| <kbd>?</kbd>          | Afficher ou masquer cette liste |
| <kbd>Ctrl+Maj+E</kbd> | Invoquer l'équipe               |

Le bouton **À propos** de la barre d'état ouvre la même fenêtre sans l'animation : version,
auteurs, licence et lien du dépôt. <kbd>Échap</kbd> ou un clic la ferme.

Dans une fenêtre ou un panneau ouvert, <kbd>Tab</kbd> passe au bouton ou au champ suivant (entouré en
bleu) et <kbd>Échap</kbd> ferme, sans vider la sélection du schéma.

:::tip[Pour les développeurs]
Cette liste est la copie de `frontend/src/editor/shortcuts.ts`, qui alimente le panneau
<kbd>?</kbd> de l'application. Si tu ajoutes un raccourci, mets les deux à jour.
:::
