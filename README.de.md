# Workspaces für KDE Plasma

[English](./README.md) · **Deutsch**

Mehrere Tab-Sätze in einem Browserfenster, wie die Workspaces in Opera. Gemacht für [Helium](https://github.com/imputnet/helium-linux), läuft auch in Google Chrome und Chromium. Beim Wechseln laden die Tabs nicht neu: Videos laufen weiter, Formulare bleiben ausgefüllt.

![Wechsel von „Ich“ zu „Uni“ und zurück in der Workspace-Liste](docs/switch-de.gif)

**[Chrome Web Store](https://chromewebstore.google.com/detail/lgbjnmadobikjaclledhpooneefdojao)** · [Installation](#installation) · [Benutzung](#benutzung) · [Probleme beheben](./docs/troubleshooting.de.md)

## Warum nicht Profile?

Profile trennen auch Logins, Verlauf und Erweiterungen, und jedes braucht ein eigenes Fenster. Ich wollte nur die Tabs trennen und überall eingeloggt bleiben.

## Installation

In einem Terminal in der Plasma-Sitzung ausführen:

```bash
curl -fsSL https://github.com/Jerry0205dotde/helium-workspaces/releases/latest/download/install.sh | bash
```

- **Helium:** einmal beenden und neu starten. Es installiert die Erweiterung dann selbst.
- **Chrome, Chromium und andere:** die Erweiterung aus dem [Chrome Web Store](https://chromewebstore.google.com/detail/lgbjnmadobikjaclledhpooneefdojao) hinzufügen.

Das Skript richtet das KWin-Skript ein, das die Fenster im Hintergrund versteckt, dazu einen kleinen Helfer für Sicherungen und Updates und die Starteinstellung „Dort weitermachen, wo ich aufgehört habe“. [Was es genau ändert](./docs/how-it-works.de.md#was-installsh-einrichtet)

Updates kommen von selbst. Zum Entfernen der Anleitung unter [Deinstallieren](./docs/updating.de.md#deinstallieren) folgen, damit keine Tabs in versteckten Fenstern weiterlaufen.

### Voraussetzungen

- KDE Plasma 6, unter Wayland oder X11
- Helium (getestet mit 0.22) oder Google Chrome bzw. Chromium ab Version 139. Brave, Vivaldi und Edge werden mit eingerichtet, sind aber nicht getestet. [Andere Browser](./docs/how-it-works.de.md#andere-browser) muss man selbst eintragen.
- `curl` oder `wget`, `tar`, `kpackagetool6`, `kreadconfig6`, `kwriteconfig6` und `qdbus6`. Fehlt etwas, meldet das Skript es und ändert nichts. Damit es die Starteinstellung selbst setzen kann, braucht es `python3`.

## Benutzung

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/popup-de-dark.png">
  <img src="docs/popup-de-light.png" width="320" alt="Die Workspace-Liste mit dem Suchfeld oben, den Workspaces Ich, Uni und Projekte und darunter Neu und Mit diesem Tab">
</picture>

| Aktion | So geht's |
| --- | --- |
| Workspace-Liste öffnen | <kbd>Alt</kbd>+<kbd>W</kbd> oder der Button in der Symbolleiste |
| Nächster / vorheriger Workspace | <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>↓</kbd> / <kbd>↑</kbd> |
| Zuletzt benutzter Workspace | <kbd>Alt</kbd>+<kbd>Q</kbd> |
| Direkt zu einem bestimmten Workspace | Klick in der Liste oder eine [eigene Taste](./docs/usage.de.md#eigene-tasten) |
| Tab in irgendeinem Workspace finden | Liste öffnen und lostippen |
| Tabs oder eine Tab-Gruppe verschieben | Rechtsklick auf die Seite |
| Link in einem anderen Workspace öffnen | Rechtsklick auf den Link |

Alles Weitere steht unter [Benutzung im Detail](./docs/usage.de.md): eigene Tasten, Farben, Stummschalten, Entladen, Export und Sicherung.

## Gut zu wissen

- Jeder gerade nicht gezeigte Workspace liegt in einem eigenen minimierten Fenster. Das KWin-Skript versteckt diese Fenster vor Taskleiste und Alt+Tab, ohne das Skript sind sie sichtbar. [So funktioniert's](./docs/how-it-works.de.md)
- Tabs im Hintergrund brauchen weiter Arbeitsspeicher und spielen Ton ab. Sie lassen sich [entladen](./docs/usage.de.md#ablagen-entladen) oder [stummschalten](./docs/usage.de.md#ton).
- Angeheftete Tabs gehören zu allen Workspaces.
- Workspaces und Sicherungen bleiben auf deinem Rechner. [Datenschutzerklärung](./PRIVACY.de.md)

Das ist ein Hobbyprojekt, rechne also mit Fehlern. Melde sie in den [Issues](https://github.com/Jerry0205dotde/helium-workspaces/issues). Wer am Code mitarbeiten will, findet alles unter [Mitmachen](./CONTRIBUTING.de.md).

## Lizenz

[GPL-3.0-or-later](./LICENSE)
