# PomoTasker

Minuteur Pomodoro relié à une liste de tâches, en application de bureau (Tauri 2, React, Rust). Cible principale : Windows ; Ubuntu est aussi pris en charge.

## Installer

Les installateurs Windows (`.exe`) et Linux (`.deb`, `.rpm`) sont sur la [page des releases](https://github.com/LoicMartinInside/pomotasker/releases).

## Développer

Prérequis : Node 20+, Rust stable et les [dépendances système de Tauri](https://v2.tauri.app/start/prerequisites/).

```bash
npm install
npm run app          # application en développement, rechargement à chaud
npm test             # logique métier (TypeScript)
npm run test:rust    # persistance (Rust)
npm run test:hooks   # hooks Claude Code (Python)
npm run app:build    # installateur : .exe (NSIS) sous Windows, .deb et .rpm sous Linux
```

L'installateur se construit sur le système visé. Sous Windows, travaillez depuis une copie sur le disque Windows : `node_modules` et `target` ne se partagent pas avec WSL.

Sous WSL, si l'application met plus de 20 s à s'afficher, le portail de bureau n'a pas accès à l'affichage :

```bash
systemctl --user import-environment DISPLAY WAYLAND_DISPLAY
systemctl --user reset-failed
```

### Publier une version

1. Changer la version : `npm version 0.2.0 --no-git-tag-version`, puis la même dans `src-tauri/tauri.conf.json` et `src-tauri/Cargo.toml`.
2. Commiter, puis pousser le tag : `git tag v0.2.0 && git push origin main v0.2.0`.
3. La CI construit les installateurs, vérifie qu'ils s'installent et démarrent, puis crée une release en brouillon : la relire et la publier sur GitHub.

## Données

`data.json` et `backups/` (une copie par jour, 14 conservées) se trouvent dans :

- Windows : `%APPDATA%\fr.pomotasker.desktop`
- Linux : `~/.local/share/fr.pomotasker.desktop`

La version de développement utilise le sous-dossier `dev`. La variable `POMOTASKER_DATA_DIR` impose un autre emplacement.

**Reprendre les données de la version web :** bouton « Restaurer une sauvegarde », puis choisir l'ancien `data.json`.

## Planifier sa journée

Chaque jour, un bandeau propose de choisir les tâches du jour. Sont cochées d'avance : les tâches prévues un jour précédent et non terminées, celles arrivées à échéance et la tâche active. La vue « Ma journée » n'affiche ensuite que ces tâches, et le raccourci « tâche suivante » s'y limite.

Si la journée n'est pas planifiée à 9 h, une notification le rappelle, une fois par jour. L'heure se change, et le rappel se désactive, dans Réglages > Application.

## Terminer une tâche en plein focus

`J`, ou le bouton à double coche, termine la tâche en cours et passe à la suivante sans arrêter le minuteur. S'il reste moins de focus que la durée d'une pause courte, la pause démarre tout de suite : le Pomodoro est compté pour la tâche terminée, pas pour la suivante.

## Mails et messageries

`M`, ou le bouton enveloppe, démarre la lecture des messages comme une réunion : le minuteur se met en pause et le temps est compté à part, sous « Messagerie ». Il figure aussi dans la feuille de temps.

Au bout de 10 minutes, une notification demande si vous y êtes toujours. Dans la fenêtre ou la mini-fenêtre : « Oui » relance le délai, « Non, terminé » arrête maintenant et « Fini à … » arrête à l'heure de la question. Sans réponse, le temps continue et la question revient après le même délai, réglable dans Réglages > Minuteur.

## Suivre des générations IA

Le minuteur suit votre attention, les générations avancent à côté. Le bouton robot d'une tâche, ou `G` pour la tâche active, lance une génération, puis la marque « à relire ». Le bandeau « Générations IA » permet aussi de la signaler bloquée ou d'arrêter le suivi.

- « Relire » rend la tâche active : un focus en cours continue et son temps lui est attribué.
- Le temps de génération est compté à part, sous « Temps IA » dans l'onglet Historique et sous le type « IA » dans l'export CSV. Il est enregistré quand la génération se termine ou se bloque ; l'attente n'est pas comptée. Des générations simultanées s'additionnent.
- La feuille de temps ne contient que votre temps : le temps IA n'y figure pas.
- Une tâche bloquée devient la prochaine tâche : elle s'affiche juste après la tâche active, avec la mention « Suivante », et rejoint la journée si celle-ci est planifiée. Les tâches à relire viennent ensuite. Terminer la tâche en cours y mène directement.
- `D` renvoie la tâche active à l'IA et démarre le focus sur la suivante. Les tâches en cours de génération sont sautées.
- La fin d'un Pomodoro rappelle les générations bloquées, à relire et en cours.
- Au-delà de 3 générations simultanées, un avertissement s'affiche. Le seuil se change dans Réglages > Minuteur.

Sans les hooks ci-dessous, l'état est mis à jour à la main.

### Suivi automatique de Claude Code

```bash
python3 hooks/claude_code.py install     # ajoute les hooks à ~/.claude/settings.json (copie de l'original à côté)
python3 hooks/claude_code.py uninstall
```

L'installation détecte les données de PomoTasker sous Linux et, depuis WSL, celles de Windows ; un autre dossier peut être passé en argument. Le script est copié dans `~/.claude/hooks/` : relancer `install` après l'avoir modifié.

- Chaque session écrit son état dans `<données>/claude/<session>.json`, lu chaque seconde : identifiant, état, heures et nom du dossier, jamais le texte des échanges.
- Au premier prompt, la session est rattachée à la tâche confiée à l'IA depuis moins de 10 minutes (`D` ou `G`), sinon à la tâche active. Si une session y travaille déjà, elle apparaît « À rattacher » dans le bandeau. L'icône de lien corrige un rattachement.
- Une tâche n'a qu'une session à la fois. Une session reprise avec `--resume` retrouve sa tâche.
- La croix arrête le suivi de la session jusqu'à sa fin.
- Après une autorisation, la tâche reste « bloquée » tant que l'outil autorisé n'a pas terminé : Claude Code ne signale pas l'accord lui-même.

## Raccourcis clavier

Tous se changent, ou se retirent, dans Réglages > Raccourcis clavier. Ceux d'origine :

| Action | Dans la fenêtre | Partout (à activer dans les réglages) |
| --- | --- | --- |
| Démarrer / mettre en pause | `Espace` | `Ctrl+Alt+P` |
| Lancer un focus (écourte la pause en cours) | `F` | `Ctrl+Alt+F` |
| Terminer la tâche en cours et passer à la suivante | `J` | `Ctrl+Alt+J` |
| Confier la tâche en cours à l'IA (ou la relancer) et démarrer la suivante | `D` | `Ctrl+Alt+D` |
| Lancer une génération IA sur la tâche active, puis la marquer à relire | `G` | – |
| Entrer / sortir de réunion | `R` | `Ctrl+Alt+R` |
| Ouvrir / quitter la messagerie | `M` | `Ctrl+Alt+M` |

## Architecture

- `src/state.ts` : toute la logique métier (reducer pur). La fenêtre principale détient l'état.
- `src/shortcuts.ts` : raccourcis clavier, valeurs d'origine et règles de validité.
- `src/native.ts` : seul point de contact entre l'interface et Rust.
- `src/components/MiniApp.tsx` : mini-fenêtre ; elle affiche l'état reçu et renvoie des actions.
- `src-tauri/src/storage.rs` : lecture, écriture atomique, copies de sécurité.
- `src-tauri/src/commands.rs` : commandes appelées par l'interface.
- `src-tauri/src/ai_sessions.rs` : lecture des états écrits par `hooks/claude_code.py`.
- `src-tauri/src/lib.rs` : cycle de vie, horloge native, fermeture. `tray.rs` : zone de notification.

L'horloge native envoie un signal chaque seconde quand un minuteur tourne (toutes les 30 s sinon), car les minuteries JavaScript sont ralenties dans une fenêtre masquée.

## Non repris de la version web

Détection d'absence et Google Agenda. Leurs champs restent dans le format de données pour ne rien perdre.

## Limites connues

- Sous Wayland, « toujours visible » et les raccourcis système dépendent de l'environnement de bureau.
- Sous Linux, le clic gauche sur l'icône de notification n'ouvre pas la fenêtre : passer par le menu.

## Licence

PomoTasker est placé dans le domaine public sous [CC0 1.0](LICENSE) : vous pouvez l'utiliser, le modifier et le redistribuer sans condition.

Les bibliothèques qu'il embarque gardent leur propre licence, listée dans [THIRD_PARTY_LICENSES.txt](THIRD_PARTY_LICENSES.txt). Ce fichier est installé avec l'application et doit accompagner toute copie de l'exécutable. Après un changement de dépendance, le régénérer avec `npm run licenses`.
