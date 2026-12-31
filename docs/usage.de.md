# Benutzung im Detail

[English](./usage.md) · **Deutsch** · [Zurück zur README](../README.de.md)

Eine **Ablage** ist das versteckte Fenster mit den Tabs eines Workspace, den du gerade nicht siehst.

## Die Workspace-Liste

Öffnen mit <kbd>Alt</kbd>+<kbd>W</kbd> oder dem Button in der Symbolleiste. Zeigst du auf einen Workspace, erscheinen seine Tabzahl und seine Knöpfe. Der Stift ändert Name, Farbe und Emoji oder löscht ihn. Die Reihenfolge änderst du durch Ziehen oder mit den Pfeilknöpfen hinter dem Stift. Das Reglersymbol oben rechts öffnet die Einstellungen und eine Übersicht der Tasten.

| Taste | Wirkung |
| --- | --- |
| <kbd>↑</kbd> / <kbd>↓</kbd>, dann <kbd>Enter</kbd> | Workspace auswählen und dorthin wechseln |
| Lostippen, <kbd>/</kbd> oder <kbd>Strg</kbd>+<kbd>F</kbd> | suchen |
| <kbd>Tab</kbd> | durch die Bedienelemente springen |
| <kbd>Esc</kbd> | Suche leeren, Editor oder Einstellungen schließen |

**Die Suche** findet Workspace-Namen sowie Titel und Adressen aller Tabs. Liegt der gewählte Tab in einem anderen Workspace, wechselt dieses Fenster dorthin. Zeigt schon ein anderes Fenster den Workspace, kommt stattdessen dieses nach vorn. Passt kein Workspace-Name, kannst du einen Workspace mit dem Suchtext als Namen anlegen.

**Rückgängig** oben in der Liste holt einen gelöschten Workspace bis zum nächsten Browserstart zurück. Seine Tabs laden neu, wenn du dorthin wechselst.

## Farben

- **Workspace:** hinter dem Stift. Der bunte Kreis neben den vorgegebenen Farben öffnet einen Farbwähler und ein Feld für einen Hex-Code wie `#ff8800`.
- **Popup und Exportseite:** **Farbe** in den Einstellungen. Zur Wahl stehen **Standard**, **Systemfarbe** (die Akzentfarbe von KDE, braucht die Einrichtung per `install.sh`) und **Eigene**. Hell oder dunkel folgt immer dem System.

## Tabs verschieben

- **Mit der Maus:** Rechtsklick auf die Seite → **Tab in Workspace verschieben** oder **Gruppe in Workspace verschieben**. Ab Helium 0.22 und Chromium 150 geht auch ein Rechtsklick auf den Tab selbst → **In Workspace verschieben**. In der Liste geht es mit dem Pfeil neben dem Ziel.
- **Mehrere Tabs:** vorher mit <kbd>Strg</kbd> oder <kbd>Shift</kbd> markieren. Ganz markierte Gruppen bleiben Gruppen.
- **In einen neuen Workspace:** **＋ Neuer Workspace** im Kontextmenü oder **Mit diesem Tab** in der Liste.
- **Links:** Rechtsklick → **Link in Workspace öffnen**. Der Tab öffnet sich im Hintergrund.

## Eigene Tasten

**In der offenen Liste:** **Tasten für Workspaces** in den Einstellungen einschalten, dann hinter dem Stift unter **Taste** einen Buchstaben oder eine Ziffer eintragen. Die Taste steht danach rechts neben dem Workspace und wechselt sofort dorthin, statt eine Suche zu beginnen. Suchen geht weiter mit <kbd>/</kbd>. Ausgeschaltet bleiben vergebene Tasten gespeichert.

**Überall im Browser:** Unter `chrome://extensions/shortcuts` kannst du Kürzel festlegen, um direkt zu Workspace 1–20 zu wechseln oder den aktuellen Tab in den nächsten, den vorherigen oder in Workspace 1–9 zu verschieben. **Anpassen** in den Einstellungen führt dorthin. Voreingestellt sind sie nicht, weil eine Erweiterung in Chromium nur vier Kürzel vorschlagen darf.

## Mehrere Fenster

Mehrere Fenster können denselben Workspace zeigen, etwa nach <kbd>Strg</kbd>+<kbd>N</kbd>. Ein Klick auf einen Workspace, den ein anderes Fenster zeigt, holt dieses Fenster nach vorn.

Wechselt eines dieser Fenster weg, kommen seine Tabs des Workspace in die Ablage. Klicke den Workspace in dem Fenster, das ihn noch zeigt, erneut an, um sie dorthin zu holen.

## Ton

- Der Lautsprecher neben einem Workspace schaltet ihn stumm. Er erscheint, solange darin etwas zu hören ist.
- **Ablagen stummschalten** in den Einstellungen schaltet alle nicht gezeigten Workspaces stumm. Beim Zurückwechseln bekommen die Tabs ihren Ton wieder, von Hand stummgeschaltete bleiben stumm.

## Ablagen entladen

**Ablagen entladen nach** in den Einstellungen gibt den Arbeitsspeicher von Tabs frei, die so lange in einer Ablage liegen. Standard ist **nie**.

Entladene Tabs behalten Adresse, Titel, Gruppe und Zurück-Verlauf. Sie laden neu, sobald du sie anzeigst, Scrollposition, ungespeicherte Eingaben und laufende Videos sind dann weg.

Geladen bleiben:

- Tabs, die in dieser Zeit Ton abgespielt haben, etwa ein Videocall, außer sie sind stummgeschaltet
- Tabs, die der Browser nicht entladen darf (`autoDiscardable: false`), etwa weil eine andere Erweiterung sie ausnimmt

## Fenster schließen

**Das letzte Fenster:** Die Ablagen schließen mit, und der Browser beendet sich. Beim nächsten Start kommen die Workspaces aus der Sicherung der Erweiterung zurück. Die Seiten laden dann neu und verlieren ihren Zurück-Verlauf. Beendest du den Browser stattdessen über sein Menü, kommen alle Fenster samt Verlauf zurück.

**Eines von mehreren Fenstern mit verschiedenen Workspaces:** Seine Tabs schließen mit, sein Workspace ist danach leer. <kbd>Strg</kbd>+<kbd>Shift</kbd>+<kbd>T</kbd> öffnet das Fenster samt Verlauf wieder. **Rückgängig** in der Liste holt die Tabs bis zum nächsten Browserstart aus der Sicherung zurück. Danach sind sie weg. Zeigt ein anderes Fenster denselben Workspace, bleiben die Tabs in jenem Fenster.

## Exportieren und importieren

In den Einstellungen unter **Exportieren / Importieren**. Der Export ist eine JSON-Datei mit allen Workspaces, ihren Tabs, Gruppen und angehefteten Tabs sowie den Einstellungen für Stummschalten, Entladen, Sicherung, Tasten und Farbe. So kommen sie auf ein anderes Gerät oder in ein anderes Profil.

Vor dem Import zeigt die Seite, was in der Datei steht und welche Einstellungen sich ändern. Dann wählst du:

- **Zusammenführen** ergänzt fehlende Workspaces und Tabs. Workspaces mit gleichem Namen werden zusammengelegt, ebenso solche, die du seit dem Export umbenannt hast.
- **Ersetzen** löscht vorher die bisherigen Workspaces und fragt deshalb nach. Fenster, deren Tabs zu einem Workspace der Datei passen, bleiben offen und behalten ihren Verlauf. Bis zum nächsten Browserstart holt **Rückgängig** die gelöschten Workspaces zurück.

> [!WARNING]
> Exporte und automatische Sicherungen enthalten die vollständigen Adressen aller Tabs im Klartext, also auch Zugangstoken, Freigabelinks oder Links zum Zurücksetzen von Passwörtern darin. Denk daran, bevor du sie weitergibst oder synchronisierst.

## Automatisch sichern

Die Erweiterung speichert täglich einen Export unter `~/.local/share/helium-workspaces/backups/<Schlüssel>/`. Unter **Exportieren / Importieren → Automatisch sichern** lässt sich das auf wöchentlich oder nie ändern. Jedes Browserprofil hat einen eigenen Ordner mit den letzten 10 Sicherungen.

- Zum Wiederherstellen die Datei mit **Ersetzen** importieren.
- Die Sicherungen überstehen das Entfernen der Erweiterung, `install.sh --uninstall` und ein kaputtes Profil.
- Sie brauchen die Einrichtung per `install.sh`, weil Erweiterungen selbst nur in den Download-Ordner schreiben können. Fehlt sie, zeigt die Liste einen Hinweis mit dem Befehl dafür. Er lässt sich einklappen.
- Nur dein eigener Benutzer kann die Dateien lesen.
- Ist `XDG_DATA_HOME` gesetzt, liegt der Ordner dort statt unter `~/.local/share`.

Alte Versionen haben nach `Downloads/helium-workspaces/` gesichert. Diesen Ordner kannst du löschen.

## Was erhalten bleibt

| | Wechsel | Neustart mit „Dort weitermachen, wo ich aufgehört habe“ | Neu aufgebaut aus der Sicherung |
| --- | --- | --- | --- |
| Tabs, Gruppen, angeheftete Tabs | ja | ja | ja |
| Logins | ja | ja | ja |
| Zurück-Verlauf | ja | ja | nein |
| Seite bleibt geladen | ja | nein | nein |

Aus der Sicherung aufgebaut werden Workspaces, deren Fenster fehlen: nach dem Schließen des letzten Fensters per X, nach einem Start mit anderer Starteinstellung oder beim Import. Die Erweiterung lädt dann höchstens sechs Tabs gleichzeitig und entlädt jeden danach wieder, außer dem aktiven. Beim Anklicken laden sie neu.

Nach einem Neustart kann es bis zu 20 Sekunden dauern, bis alle Fenster ihrem Workspace zugeordnet sind. Landet dabei etwas falsch, bietet **Exportieren / Importieren → Importieren** die drei letzten Stände von vor einem Browserstart an.

## Probleme melden

**Problem melden** in den Einstellungen und **Auf GitHub melden** neben einer unerwarteten Fehlermeldung öffnen ein vorausgefülltes Issue. Namen, Adressen und Pfade in der Meldung werden vorher entfernt. Abgeschickt wird es erst auf GitHub, dafür brauchst du dort ein Konto.

## Inkognito-Fenster

Unter `chrome://extensions` in den Details der Erweiterung **Im Inkognitomodus zulassen** einschalten. Jede Inkognito-Sitzung beginnt mit deinen Workspaces, aber ohne deren Tabs, und Änderungen bleiben in ihr. Inkognito-Tabs werden nie gesichert und sind weg, sobald du das letzte Inkognito-Fenster schließt.
