# Probleme beheben

[English](./troubleshooting.md) · **Deutsch** · [Zurück zur README](../README.de.md)

Meistens hilft es, den [Installationsbefehl](../README.de.md#installation) noch einmal auszuführen und den Browser neu zu starten. Workspaces und Einstellungen bleiben dabei erhalten.

## Ablage-Fenster sind in Taskleiste oder Alt+Tab zu sehen

Diese Fenster haben einen Titel wie `HWS-Ablage 3f9c… · Uni`.

> [!CAUTION]
> Nicht schließen. Sonst sind die Tabs dieses Workspace zu.

1. Zeigt die Workspace-Liste einen Hinweis mit einem Befehl, ihn kopieren und in einem Terminal ausführen. Ist „Ablagen noch nicht eingerichtet“ eingeklappt, vorher aufklappen. Sonst den [Installationsbefehl](../README.de.md#installation) erneut ausführen. Danach den Browser neu starten.
2. Sind sie immer noch zu sehen, **Exportieren / Importieren** öffnen, den Befehl unter **Schlüssel für install.sh** kopieren und ausführen. Nach ein bis zwei Sekunden sollten die Ablagen verschwinden.
3. Prüfen, ob das KWin-Skript läuft. Hier muss `true` stehen:

   ```bash
   qdbus6 org.kde.KWin /Scripting org.kde.kwin.Scripting.isScriptLoaded helium-workspaces
   ```

4. Die Schlüssel vergleichen. In der Ausgabe muss der Schlüssel aus dem Fenstertitel stehen:

   ```bash
   kreadconfig6 --file kwinrc --group Script-helium-workspaces --key token
   ```

   Steht im Titel kein Schlüssel (`HWS-Ablage · Uni`), die Erweiterung in `chrome://extensions` aus- und gleich wieder einschalten.

Direkt nach dem Einschalten oder Neuladen der Erweiterung sind die Ablagen ein bis zwei Sekunden zu sehen. Das ist normal.

Steht dein Browser nicht in der Standardliste, [trage ihn ein](./how-it-works.de.md#andere-browser).

## `install.sh` bricht ab

| Meldung | Was tun |
| --- | --- |
| `Es fehlen Programme, die install.sh braucht` | Die genannten Programme installieren. Bei Arch heißen die Pakete `coreutils`, `tar`, `curl`, `kpackage`, `kconfig` und `qt6-tools`. Statt `qdbus6` gehen auch `qdbus-qt6` (Fedora) oder `qdbus`. |
| `Herunterladen fehlgeschlagen` | GitHub war nicht erreichbar. Später noch einmal versuchen. |
| `Ungültiger Schlüssel` | Der Schlüssel war unvollständig. Den ganzen Befehl unter **Exportieren / Importieren → Schlüssel für install.sh** kopieren. |
| `Could not connect to D-Bus server`, `Service 'org.kde.KWin' does not exist.` oder `Cannot find 'org.kde.kwin.Scripting.isScriptLoaded' …` | KWin ist nicht erreichbar, etwa über SSH. Den Befehl in einem Terminal in der Plasma-Sitzung ausführen. |
| `KWin-Skript wurde nicht geladen` | Den Befehl erneut ausführen. Hilft das nicht, in den Systemeinstellungen unter *Fensterverwaltung → KWin-Skripte* prüfen, ob sich das Skript einschalten lässt. Es heißt dort „Helium Workspaces“. |

Außer bei der letzten Meldung wurde noch nichts geändert.

## Tabs fehlen nach einem Neustart

Erst 20 Sekunden warten, so lange braucht die Erweiterung, um alle Fenster zuzuordnen. Zeigt die Liste „… Tabs nicht wiederhergestellt“, auf **Erneut versuchen** klicken.

Fehlen immer noch Tabs, bietet **Exportieren / Importieren → Importieren** die drei letzten Stände von vor einem Browserstart an.

## Ein Tastenkürzel geht nicht

Unter `chrome://extensions/shortcuts` festlegen. Der Browser vergibt die Standardkürzel nur beim Installieren und nur, wenn keine andere Erweiterung sie benutzt.

Kommt der Tastendruck dort nicht an, fängt ihn ein Kurzbefehl von Plasma ab. Nachsehen in den Systemeinstellungen unter *Tastatur → Kurzbefehle*.

## Die Erweiterung reagiert nicht

In `chrome://extensions` den Schalter bei „Workspaces für KDE Plasma“ aus- und gleich wieder einschalten. Die Tabs bleiben geladen. Solange sie aus ist, sind die Ablagen in der Taskleiste zu sehen, lass sie offen.

Hast du sie aus dem Repository geladen und sie ist ausgeschaltet, den **Entwicklermodus** einschalten und sie wieder aktivieren.

Für einen Fehlerbericht die Meldungen kopieren, die mit `[workspaces]` beginnen. Sie stehen bei eingeschaltetem **Entwicklermodus** unter **Fehler** oder **Service Worker**.

## Nach einem Neustart ist die Erweiterung weg und Ablagen zeigen `ERR_BLOCKED_BY_CLIENT`

Das betrifft nur entpackte Erweiterungen, die vor Version 0.3.0 installiert wurden. Ein Eintrag mit der alten ID verhindert, dass die Erweiterung lädt.

1. Die Fenster mit der Fehlerseite nicht schließen. Ihre Tabs gehören zu deinen Workspaces.
2. Helium beenden.
3. Im Repository-Ordner `./install.sh` ausführen. Es braucht dafür `python3` und meldet „Alte Einträge der Erweiterung entfernt“.
4. Helium starten. Deine Workspaces sind wieder da.
