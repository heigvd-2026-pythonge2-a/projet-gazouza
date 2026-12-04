// Every mouse gesture and keyboard shortcut of the editor, shown in the shortcuts panel of the
// status bar. Texts in French. Keep in sync with the handlers: keys in `keyboard.ts`, mouse in
// `Editor.tsx`.

export interface Shortcut {
  keys: string;
  action: string;
}

export interface ShortcutGroup {
  title: string;
  items: Shortcut[];
}

export const SHORTCUT_GROUPS: readonly ShortcutGroup[] = [
  {
    title: "Fichier",
    items: [
      { keys: "Ctrl+N", action: "Nouveau schéma" },
      { keys: "Ctrl+O", action: "Ouvrir un schéma" },
      { keys: "Ctrl+S", action: "Enregistrer le schéma" },
      { keys: "Ctrl+Maj+S", action: "Enregistrer le schéma sous un autre nom" },
    ],
  },
  {
    title: "Sélection",
    items: [
      { keys: "Clic", action: "Sélectionner" },
      { keys: "Maj + clic", action: "Ajouter ou retirer de la sélection" },
      {
        keys: "Glisser de haut en bas dans le vide",
        action: "Sélectionner ce qui est entièrement dans la zone (tronçons de fil compris)",
      },
      {
        keys: "Glisser de bas en haut dans le vide",
        action: "Sélectionner tout ce qui touche la zone (rectangle vert en pointillés)",
      },
      {
        keys: "Maj + glisser dans le vide",
        action: "Ajouter ce que la zone prend, retirer ce qui était déjà sélectionné",
      },
      { keys: "Ctrl+A", action: "Tout sélectionner" },
      { keys: "Échap", action: "Vider la sélection" },
    ],
  },
  {
    title: "Modifier",
    items: [
      { keys: "Glisser", action: "Déplacer la sélection (les fils suivent)" },
      { keys: "Ctrl + glisser", action: "Déplacer sans que les fils suivent" },
      { keys: "Flèches", action: "Déplacer la sélection d'un pas" },
      { keys: "R", action: "Tourner" },
      { keys: "Maj+R", action: "Tourner de 45° (composants à deux broches)" },
      { keys: "M", action: "Miroir" },
      {
        keys: "Glisser un nom ou une valeur",
        action: "Déplacer ce texte seul (demi-case, près de son composant)",
      },
      { keys: "O", action: "Replacer automatiquement les textes de la sélection" },
      { keys: "Suppr", action: "Supprimer" },
      { keys: "Ctrl+C / Ctrl+V", action: "Copier / coller (avec de nouveaux noms)" },
      { keys: "Ctrl+D", action: "Dupliquer la sélection" },
      {
        keys: "Clic (après coller ou dupliquer)",
        action: "Poser la copie qui suit la souris (R / M avant : la tourner / la retourner)",
      },
      { keys: "Ctrl+Z / Ctrl+Y", action: "Annuler / rétablir" },
      { keys: "Double-clic sur un composant", action: "Changer sa valeur sur le schéma" },
      { keys: "Clic droit sur un composant", action: "Menu des actions" },
    ],
  },
  {
    title: "Composants",
    items: [
      { keys: "1 à 9", action: "Choisir l'un des neuf premiers outils de la palette" },
      { keys: "Ctrl+F", action: "Rechercher un composant dans la palette" },
      { keys: "Entrée (recherche)", action: "Choisir le premier composant trouvé" },
      { keys: "Échap (recherche)", action: "Effacer la recherche" },
      { keys: "Clic (outil composant)", action: "Poser le composant" },
      { keys: "Échap ou clic droit", action: "Arrêter de poser" },
    ],
  },
  {
    title: "Fils",
    items: [
      { keys: "W, ou tirer depuis une broche", action: "Tracer un fil" },
      { keys: "Clic (outil fil)", action: "Coude, ou fin du fil sur une broche ou un fil" },
      { keys: "Double-clic (outil fil)", action: "Finir le fil dans le vide" },
      { keys: "Échap (outil fil)", action: "Enlever le dernier coude" },
      {
        keys: "Clic sur un fil",
        action: "Sélectionner un coude ou un tronçon, à glisser (dans tous les sens)",
      },
      { keys: "Double-clic sur un fil", action: "Sélectionner le fil entier" },
      {
        keys: "Suppr (coude / tronçon)",
        action: "Supprimer le fil entier / couper le fil à cet endroit",
      },
    ],
  },
  {
    title: "Texte libre",
    items: [
      { keys: "T, puis clic", action: "Poser un texte, à écrire dans les propriétés" },
      { keys: "Double-clic sur un texte", action: "Modifier son contenu" },
      { keys: "Ctrl+Entrée / Échap", action: "Valider / annuler la saisie du texte" },
    ],
  },
  {
    title: "Sonde",
    items: [
      { keys: "P", action: "Sonder (après une simulation)" },
      { keys: "Clic sur un fil (sonde)", action: "Tracer la tension de son nœud" },
      { keys: "Clic sur un composant (sonde)", action: "Tracer le courant qui le traverse" },
      {
        keys: "Alt + clic sur un composant (sonde)",
        action: "Tracer la puissance dissipée (v·i, en W)",
      },
      {
        keys: "Ctrl + clic sur deux points (sonde)",
        action: "Tracer leur différence (point + puis point −)",
      },
      { keys: "Nouveau clic (sonde)", action: "Retirer la sonde" },
      { keys: "Échap (sonde)", action: "Arrêter de sonder" },
    ],
  },
  {
    title: "Vue",
    items: [
      { keys: "Molette", action: "Zoom" },
      { keys: "F", action: "Ajuster la vue au circuit" },
      { keys: "Clic droit ou molette maintenus", action: "Déplacer la vue" },
    ],
  },
  {
    title: "Aide",
    items: [
      { keys: "?", action: "Afficher ou masquer cette liste" },
      { keys: "Ctrl+Maj+E", action: "Invoquer l'équipe" },
    ],
  },
];
