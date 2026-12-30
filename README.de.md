# Helium Workspaces

[English](./README.md) · **Deutsch**

Helium Workspaces bringt Arbeitsbereiche wie in Opera in den [Helium-Browser](https://github.com/imputnet/helium-linux): mehrere Tab-Sätze im selben Fenster, umschaltbar per Klick oder Tastenkürzel. Beim Wechseln wird nichts neu geladen, Videos und Logins laufen einfach weiter.

![Wechsel von „Ich“ zu „Uni“ und zurück in der Workspace-Liste: Die Tabs des anderen Workspace erscheinen, und „Ich“ kommt mit demselben offenen Tab zurück](docs/switch-de.gif)

Besteht aus einer Browser-Erweiterung und einem kleinen KWin-Skript für KDE Plasma. Die Erweiterung spricht Deutsch und Englisch und richtet sich nach der Sprache des Browsers.

## „Warum nicht einfach Profile?“

Profile trennen alles: Logins, Verlauf, Erweiterungen, und jedes Profil braucht ein eigenes Fenster. Ich wollte nur die Tabs trennen, zum Beispiel „Ich“ und „Uni“, und trotzdem überall eingeloggt bleiben.

Helium hat das nicht eingebaut, also habe ich es gebaut.

## So funktioniert's

Jedes normale Fenster zeigt genau einen Workspace. Die Tabs der anderen Workspaces liegen in versteckten **Ablage-Fenstern**, eins pro Workspace. Beim Wechseln werden die Tabs zwischen den Fenstern verschoben, nicht geschlossen, deshalb bleiben sie geladen. Das KWin-Skript versteckt die Ablage-Fenster vor Taskleiste und Alt+Tab. Mehr unter [So funktioniert's](./docs/how-it-works.de.md).

### Grenzen

- Tabs in Ablagen bleiben geladen. Sie brauchen weiter Arbeitsspeicher, und Videos oder Musik laufen im Hintergrund weiter. Mit **Ablagen stummschalten** in den Einstellungen der Workspace-Liste sind sie dabei wenigstens stumm. Mit **Ablagen entladen nach** werden sie nach einer gewählten Zeit entladen (siehe [Ablagen entladen](./docs/usage.de.md#ablagen-entladen)).
- Angeheftete Tabs gehören zu allen Workspaces und bleiben immer im Hauptfenster.
- Mehrere Fenster können denselben Workspace zeigen, etwa nach <kbd>Strg</kbd>+<kbd>N</kbd>.
- In Inkognito-Fenstern läuft die Erweiterung nur, wenn man sie unter `chrome://extensions` bei ihren Details mit **Im Inkognitomodus zulassen** freigibt. Dann hat jede Inkognito-Sitzung eigene Workspaces: Sie beginnt mit denen des normalen Profils, ohne deren Tabs, und Änderungen bleiben in ihr. Inkognito-Tabs werden nicht gesichert, auch nicht automatisch, und sind mit dem letzten Inkognito-Fenster weg.
- Ohne das KWin-Skript funktioniert die Erweiterung auch, die Ablage-Fenster sind dann aber als minimierte Fenster sichtbar. Auch die automatische Sicherung braucht `install.sh`.

## Voraussetzungen

- [Helium](https://github.com/imputnet/helium-linux) unter Linux. Getestet mit Helium 0.22. Google Chrome und Chromium gehen auch, laut Manifest ab Version 139; regelmäßig getestet wird aber nur gegen das aktuelle Chrome Stable. Brave, Vivaldi und Microsoft Edge kennen `install.sh` und das KWin-Skript ebenfalls, getestet sind sie nicht. Andere Browser müssen erst in die Liste des KWin-Skripts, siehe [Google Chrome, Chromium und andere Browser](./docs/how-it-works.de.md#google-chrome-und-chromium).
- KDE Plasma 6 mit KWin 6, unter Wayland oder X11. Andere Desktops verstecken die Ablage-Fenster nicht.
- Für `install.sh`: `bash`, `sed`, `tr`, `tar` und `curl` oder `wget` sowie `kpackagetool6`, `kreadconfig6`, `kwriteconfig6` und `qdbus6`. Bei Arch heißen die Pakete `coreutils`, `tar`, `curl`, `kpackage`, `kconfig` und `qt6-tools`. Statt `qdbus6` nimmt `install.sh` auch `qdbus-qt6` (so bei Fedora) oder `qdbus`. Fehlt etwas, nennt `install.sh` die Programme und bricht ab, bevor es etwas ändert. Mit `python3` stellt `install.sh` außerdem den Start des Browsers ein (siehe unten) und entfernt einen alten Eintrag der Erweiterung aus der Zeit vor 0.3.0 (siehe [Probleme beheben](./docs/troubleshooting.de.md#nach-einem-neustart-ist-die-erweiterung-weg-und-ablagen-zeigen-err_blocked_by_client)). `git` braucht es nur für `./install.sh --update` in einem Klon des Repositorys.
- Eine laufende Plasma-Sitzung. `install.sh` lädt das Skript über den D-Bus dieser Sitzung direkt in KWin. Am sichersten in einem Terminal innerhalb der Sitzung starten.
- Im Browser unter *Einstellungen → Beim Start* die Option **„Dort weitermachen, wo ich aufgehört habe“**. Mit einer anderen Starteinstellung stellt der Browser die Ablage-Fenster beim Start nicht wieder her. Die Erweiterung baut die Workspaces dann aus ihrer Sicherung neu auf, die Tabs laden dabei aber neu und verlieren ihren Verlauf (siehe [Was erhalten bleibt](./docs/usage.de.md#was-erhalten-bleibt)). `install.sh` stellt die Option in jedem Profil mit der Erweiterung einmalig selbst ein, solange dort noch der Standard „Neuer Tab“ gilt. Wer bestimmte Startseiten gewählt hat, behält sie; solche Profile nennt `install.sh` am Ende.

## Installation

1. In einem Terminal innerhalb der Plasma-Sitzung diesen Befehl ausführen:

   ```bash
   curl -fsSL https://github.com/Jerry0205dotde/helium-workspaces/releases/latest/download/install.sh | bash
   ```

   Das ist alles. Am Ende steht `Fertig, KWin-Skript <Version> installiert.`. `install.sh` antwortet auf Deutsch, wenn die Sprache der Sitzung Deutsch ist (`LANGUAGE`, `LC_ALL`, `LC_MESSAGES` oder `LANG`), sonst auf Englisch. Der Befehl holt das neueste Release und richtet ohne Rückfrage ein:
   - das KWin-Skript, installiert, aktiviert und geladen,
   - `native-host.sh` unter `~/.local/share/helium-workspaces/app/`, angemeldet bei Helium, Google Chrome, Chromium, Brave, Vivaldi und Edge. Darüber trägt die Erweiterung ihren Schlüssel ein (siehe [Der Schlüssel](./docs/how-it-works.de.md#der-schlüssel)), schreibt die tägliche Sicherung und hält KWin-Skript und Host auf ihrem Stand,
   - in Helium die Erweiterung **Workspaces für KDE Plasma** aus dem [Chrome Web Store](https://chromewebstore.google.com/detail/lgbjnmadobikjaclledhpooneefdojao), wenn sie dort noch in keinem Profil ist. Helium installiert sie beim nächsten Start ohne Rückfrage und hält sie danach selbst aktuell. Läuft Helium gerade, einmal beenden und neu starten. Helium lädt sie wie jede Erweiterung aus dem Store über seine Dienste, die dafür eingeschaltet sein müssen (Helium fragt beim ersten Start danach),
   - in jedem Profil mit der Erweiterung „Dort weitermachen, wo ich aufgehört habe“ (siehe [Voraussetzungen](#voraussetzungen)) und den angehefteten Workspace-Button. Läuft der Browser gerade, wartet ein kleiner Helfer im Hintergrund, bis er beendet ist, und stellt es dann ein.
2. Nur für Google Chrome und die anderen Browser: dort **Workspaces für KDE Plasma** aus dem [Chrome Web Store](https://chromewebstore.google.com/detail/lgbjnmadobikjaclledhpooneefdojao) mit **Hinzufügen** installieren. Den Rest erledigt die Erweiterung beim ersten Start selbst.
3. Zum Prüfen einen zweiten Workspace anlegen und hin- und herwechseln. In der Taskleiste darf kein zusätzliches Browserfenster auftauchen.

Die Erweiterung zuerst installiert und den Befehl noch nicht ausgeführt? Dann zeigt ihr Popup ihn mit einem Knopf zum Kopieren an. `./install.sh --help` im Ordner `~/.local/share/helium-workspaces/app/` zeigt alle Optionen.

Schon mit der entpackten Erweiterung aus dem Repository unterwegs? Die Store-Version hat eine andere ID und beginnt leer. Der Umstieg geht per Export und Import, wie unter [Das Paket](./docs/webstore.de.md#das-paket) beschrieben. Solange die entpackte Erweiterung in Helium ist, installiert `install.sh` die Store-Version nicht dazu.

### Ohne Chrome Web Store

Die Erweiterung lässt sich auch direkt aus dem Repository laden, etwa um eine Änderung vor dem Release auszuprobieren. Automatische Updates gibt es dann nicht.

1. Repository klonen:

   ```bash
   git clone https://github.com/Jerry0205dotde/helium-workspaces.git
   cd helium-workspaces
   ```

2. In Helium `chrome://extensions` öffnen und oben rechts den **Entwicklermodus** einschalten.
3. **Entpackte Erweiterung laden** wählen und den Ordner `extension/` aus dem Repository auswählen.
4. Im Repository-Ordner `./install.sh` ausführen. Es richtet alles ein wie der Befehl oben, nur ohne die Erweiterung aus dem Chrome Web Store.

Helium lädt die Erweiterung bei jedem Start aus genau diesem Ordner. Wird er verschoben oder an anderer Stelle neu geklont, in `chrome://extensions` mit **Entpackte Erweiterung laden** den neuen Ordner `extension/` wählen. Workspaces, Sicherung und Schlüssel bleiben dabei erhalten, denn das Feld `key` in [`manifest.json`](./extension/manifest.json) gibt der Erweiterung unabhängig vom Ordner immer die ID `jchklfejnmfphkbcpnhdejmeoncejjbe`. Den Entwicklermodus eingeschaltet lassen. Ohne ihn deaktiviert Helium entpackte Erweiterungen.

### Aktualisieren

Nichts zu tun. Die Erweiterung aus dem Chrome Web Store aktualisiert sich selbst, meist ein paar Tage nach einem neuen Release, weil der Store jede Version erst prüft. Danach fragt sie `native-host.sh`, welches KWin-Skript läuft. Ist es älter, holt `native-host.sh` das Release mit der Version der Erweiterung und richtet KWin-Skript und sich selbst neu ein. Dasselbe passiert, wenn das KWin-Skript nicht geladen ist oder ihren Schlüssel nicht kennt. Schlüssel und Browserliste bleiben dabei.

Von Hand geht es mit dem Befehl aus der [Installation](#installation) oder mit `~/.local/share/helium-workspaces/app/install.sh --update`, das das neueste Release holt. Mit einer Version dahinter, etwa `--update 0.3.69`, holt es genau diese.

Die entpackte Erweiterung bekommt keine automatischen Updates. Helium lädt sie direkt aus dem Repository-Ordner, eine neue Version kommt also erst an, wenn du sie selbst holst:

1. Im Repository-Ordner `./install.sh --update` ausführen. Das führt `git pull --ff-only` aus und richtet alles ohne Rückfrage neu ein.
2. In `chrome://extensions` bei „Workspaces für KDE Plasma“ auf **Neu laden** (Kreispfeil) klicken oder Helium neu starten. `install.sh` nennt am Ende die neue Version, das Popup zeigt sie oben rechts in den Einstellungen.

Wer von Version 0.2.23 oder älter aktualisiert, braucht vorher einen Export: siehe [Umstieg auf die feste Erweiterungs-ID](./docs/updating.de.md#einmalig-umstieg-auf-die-feste-erweiterungs-id-ab-version-030).

Die Erweiterung zum Aktualisieren nicht entfernen und neu hinzufügen. Beim Entfernen löscht Helium alle Workspaces und die Sicherung im Browser. Übrig bleiben die automatischen Sicherungen unter `~/.local/share/helium-workspaces/backups/` und eigene Exporte (siehe [Exportieren und importieren](./docs/usage.de.md#exportieren-und-importieren)).

## Benutzung

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/popup-de-dark.png">
  <img src="docs/popup-de-light.png" width="320" alt="Die Workspace-Liste mit dem Suchfeld oben, den Workspaces Ich, Uni und Projekte und darunter Neu und Mit diesem Tab">
</picture>

| Aktion | So geht's |
| --- | --- |
| Workspace-Liste öffnen | Button in der Symbolleiste oder <kbd>Alt</kbd>+<kbd>W</kbd> |
| Nächster / vorheriger Workspace | <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>↓</kbd> / <kbd>↑</kbd>, oder in der Liste <kbd>↓</kbd> / <kbd>↑</kbd> und <kbd>Enter</kbd> |
| Zurück zum zuletzt benutzten Workspace | <kbd>Alt</kbd>+<kbd>Q</kbd>, erneut drücken springt wieder hin (wie Alt+Tab) |
| Direkt zu Workspace 1–20 | Kürzel unter `chrome://extensions/shortcuts` selbst festlegen, in den Einstellungen der Liste führt **Anpassen** dorthin (Chromium schlägt höchstens vier vor), oder ihm im Stift eine Taste für die offene Liste geben (in den Einstellungen **Tasten für Workspaces** einschalten) |
| Tab in irgendeinem Workspace finden | in der Liste lostippen oder <kbd>/</kbd> drücken, <kbd>Enter</kbd> öffnet den ersten Treffer, <kbd>↓</kbd> wählt andere |
| Tab in einen neuen Workspace auslagern | in der Liste → **Mit diesem Tab** |
| Workspace anlegen, umbenennen, Farbe oder Emoji ändern, löschen | in der Liste |
| Reihenfolge ändern | in der Liste ziehen |
| Tab in einen anderen Workspace schieben | Rechtsklick irgendwo auf die Seite, auch auf einen Link, ein Bild oder markierten Text → **Tab in Workspace verschieben**, Rechtsklick auf den Tab in der Tab-Leiste → **In Workspace verschieben** (ab Helium 0.22), oder in der Liste auf den Pfeil neben dem Ziel, der beim Überfahren erscheint. Ganz unten in jedem Kontextmenü der Erweiterung, auch beim Link und bei der Gruppe, legt **＋ Neuer Workspace** einen an und verschiebt den Tab, die Gruppe oder den Link gleich dorthin |
| Tab per Tastatur schieben | Kürzel für **Tab in den nächsten Workspace verschieben**, **Tab in den vorherigen Workspace verschieben** oder **Tab verschieben in Workspace 1–9** unter `chrome://extensions/shortcuts` selbst festlegen, siehe [Benutzung im Detail](./docs/usage.de.md#tabs-per-tastatur-verschieben) |
| Link in einem anderen Workspace öffnen | Rechtsklick auf den Link → **Link in Workspace öffnen**. Der Tab öffnet sich im Hintergrund in einem Fenster, das den Workspace zeigt, sonst in seiner Ablage |
| Mehrere Tabs auf einmal schieben | Tabs mit <kbd>Strg</kbd> / <kbd>Shift</kbd> markieren, dann wie oben. Ganz markierte Gruppen behalten Titel und Farbe. |
| Ganze Tab-Gruppe schieben | in einem Tab der Gruppe Rechtsklick auf die Seite oder in der Tab-Leiste Rechtsklick auf einen ihrer Tabs (ab Helium 0.22) → **Gruppe in Workspace verschieben** |
| Workspaces exportieren oder importieren | in den Einstellungen der Liste (Reglersymbol oben rechts) → **Exportieren / Importieren** |
| Ton eines Workspace ausschalten | in der Liste auf den Lautsprecher neben dem Workspace klicken (erscheint, solange darin etwas zu hören ist) |
| Ton wieder einschalten | in der Liste auf den durchgestrichenen Lautsprecher neben dem Workspace klicken (erscheint, solange darin etwas stumm läuft, das sonst zu hören wäre) |
| Nicht gezeigte Workspaces immer stumm | in den Einstellungen der Liste **Ablagen stummschalten** einschalten. Beim Zurückholen bekommen die Tabs ihren Ton wieder, von Hand stummgeschaltete bleiben stumm. |
| Tabs nicht gezeigter Workspaces entladen | in den Einstellungen der Liste → **Ablagen entladen nach** |

Rückgängig, Entladen, Export und Import, automatische Sicherung und was einen Neustart übersteht: [Benutzung im Detail](./docs/usage.de.md).

## Mehr

- [Probleme beheben](./docs/troubleshooting.de.md): Ablage-Fenster in der Taskleiste, `install.sh` bricht ab, fehlende Tabs
- [Aktualisieren und deinstallieren](./docs/updating.de.md): Umstieg auf die feste Erweiterungs-ID und alles entfernen, ohne dass Tabs unsichtbar weiterlaufen
- [So funktioniert's](./docs/how-it-works.de.md): Ablage-Fenster, der Schlüssel, Google Chrome, Chromium und andere Browser
- [Mitmachen](./CONTRIBUTING.de.md): Tests, Versionen und der Aufbau des Codes
- [Datenschutzerklärung](./PRIVACY.de.md): was die Erweiterung speichert, alles nur auf deinem Rechner
- [Chrome Web Store](./docs/webstore.de.md): das Paket für den Store und was ins Entwickler-Dashboard kommt

Das ist ein privates Bastelprojekt. Rechne mit Fehlern.

## Lizenz

[GPL-3.0-or-later](./LICENSE). Du darfst Helium Workspaces benutzen, ändern und weitergeben, solange alles, was du darauf aufbauend weitergibst, ebenfalls unter der GPL steht und mit Quellcode kommt.
