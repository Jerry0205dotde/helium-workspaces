# So funktioniert's

[English](./how-it-works.md) · **Deutsch** · [Zurück zur README](../README.de.md)

Jedes normale Fenster zeigt einen Workspace. Die Tabs der anderen liegen in **Ablagen**: minimierten Fenstern, eins pro Workspace. Beim Wechseln werden Tabs zwischen diesen Fenstern verschoben statt geschlossen, deshalb bleiben sie geladen.

- **Die Erweiterung** verschiebt die Tabs und legt die Ablagen an. Der erste Tab jeder Ablage ist eine Seite der Erweiterung, die den Fenstertitel auf `HWS-Ablage <Schlüssel> · <Workspace-Name>` setzt.
- **Das KWin-Skript** sucht Browserfenster mit diesem Titel und einem bekannten Schlüssel. Es hält sie minimiert und nimmt sie aus Taskleiste, Alt+Tab, Übersicht und Pager.
- **[`native-host.sh`](../native-host.sh)** verbindet beide. Es trägt den Schlüssel ein, schreibt die automatischen Sicherungen, liest die Akzentfarbe von KDE und hält das KWin-Skript aktuell.

Ab Helium 0.22 teilen sich alle Fenster ihre angehefteten Tabs. Deshalb enthält jede Ablage auch entladene Kopien davon.

## Was `install.sh` einrichtet

- **Das KWin-Skript**, installiert und in der laufenden Sitzung aktiviert.
- **`native-host.sh`** unter `~/.local/share/helium-workspaces/app/`, angemeldet bei Helium, Google Chrome, Chromium, Brave, Vivaldi und Edge. Nur diese Erweiterung kann es aufrufen.
- **Die Erweiterung in Helium** aus dem Chrome Web Store, wenn sie noch in keinem Profil ist. Helium lädt sie über seine eigenen Dienste, die dafür eingeschaltet sein müssen. Es fragt beim ersten Start danach.
- **„Dort weitermachen, wo ich aufgehört habe“** in jedem Profil mit der Erweiterung, damit der Browser die Ablagen beim Start wiederherstellt. Das passiert einmalig und nur, wenn im Profil noch der Standard gilt. Eigene Startseiten bleiben, das Skript nennt dann das Profil.
- **Den angehefteten Button in der Symbolleiste** in jedem Profil mit der Erweiterung.

Die letzten beiden brauchen `python3`. Läuft der Browser gerade, wartet ein Helfer im Hintergrund, bis er beendet ist, und ändert sie dann.

`~/.local/share/helium-workspaces/app/install.sh --help` zeigt alle Optionen.

## Der Schlüssel

Der Schlüssel verhindert, dass sich eine Webseite als Ablage ausgibt und ihr Fenster versteckt wird. Die Erweiterung erzeugt ihn beim ersten Start zufällig, jedes Browserprofil hat also einen eigenen. Webseiten können ihn nicht lesen. Andere Erweiterungen mit der Berechtigung `tabs` können es, weil er im Fenstertitel steht.

Die Erweiterung gibt ihren Schlüssel an `native-host.sh` weiter, das ihn für das KWin-Skript in `~/.config/kwinrc` einträgt. Ist `native-host.sh` in einem Browser nicht angemeldet, zeigt **Exportieren / Importieren → Schlüssel für install.sh** einen Befehl, der ihn von Hand einträgt.

Einen Schlüssel, den du nicht mehr brauchst, etwa den eines gelöschten Profils, trägst du so aus:

```bash
~/.local/share/helium-workspaces/app/install.sh --remove <Schlüssel>
```

## Google Chrome und Chromium

Die Erweiterung funktioniert dort ab Version 139 genauso. Die CI testet sie mit dem aktuellen Chrome Stable. Das Verstecken der Ablagen wurde von Hand mit Google Chrome 157 und Chromium 157 unter KWin 6.8.2 getestet, mit Wayland und XWayland.

## Andere Browser

Das KWin-Skript erkennt Browser an ihrer Fensterklasse (X11) bzw. App-ID (Wayland). Standardmäßig sind das:

`helium,google-chrome,chromium,chromium-browser,google-chrome-beta,google-chrome-unstable,brave-browser,vivaldi-stable,microsoft-edge`

Für einen weiteren Browser brauchst du zuerst seine Klasse. Diesen Befehl in der Plasma-Sitzung ausführen und ein Fenster des Browsers anklicken:

```bash
qdbus6 org.kde.KWin /KWin org.kde.KWin.queryWindowInfo | grep resourceClass
```

Dann die Liste setzen. Sie ersetzt den Standard, muss also jeden Browser nennen, den du benutzt:

```bash
~/.local/share/helium-workspaces/app/install.sh --browsers helium,opera
```

Die Profile anderer Browser kennt `install.sh` nicht, deshalb dort noch zwei Dinge selbst erledigen:

- Einmal den Befehl unter **Exportieren / Importieren → Schlüssel für install.sh** ausführen. Ohne den Schlüssel bleiben die Ablagen sichtbar.
- In den Browser-Einstellungen „Dort weitermachen, wo ich aufgehört habe“ einschalten.

Automatische Sicherung, Systemfarbe und die selbstständige Reparatur des KWin-Skripts funktionieren in diesen Browsern nicht.

Updates behalten die Liste. `--browsers ''` stellt den Standard wieder her. Flatpak-Fassungen können eine andere Klasse melden als das Systempaket.
