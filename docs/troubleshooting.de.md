# Probleme beheben

[English](./troubleshooting.md) · **Deutsch** · [Zurück zur README](../README.de.md)

## Ablage-Fenster sind in Taskleiste oder Alt+Tab zu sehen

Ein sichtbares Ablage-Fenster hat einen Titel wie `HWS-Ablage 3f9c… · Uni` und als ersten Tab die Seite „Workspace-Ablage“. Nicht schließen, sonst sind die Tabs dieses Workspace zu. Läuft das KWin-Skript nicht, kennt es den Schlüssel nicht oder ist es älter als die Erweiterung, repariert die Erweiterung das beim Start selbst über `native-host.sh`. Klappt das nicht, zeigt das Popup einen Befehl zum Kopieren, der alles neu einrichtet. Ist `native-host.sh` gar nicht eingerichtet, zeigt das Popup denselben Befehl. Sonst der Reihe nach prüfen:

1. Läuft das KWin-Skript?

   ```bash
   qdbus6 org.kde.KWin /Scripting org.kde.kwin.Scripting.isScriptLoaded helium-workspaces
   ```

   Steht dort nicht `true`, den Befehl aus der [Installation](../README.de.md#installation) erneut ausführen. Er installiert, aktiviert und lädt das Skript.
2. Stimmen die Schlüssel überein?

   ```bash
   kreadconfig6 --file kwinrc --group Script-helium-workspaces --key token
   ```

   In der Ausgabe muss der Schlüssel stehen, den **Exportieren / Importieren** unter **Schlüssel für install.sh** am Ende des Befehls zeigt (bei mehreren Browsern oder Profilen kommagetrennt), und der Fenstertitel muss ihn nach `HWS-Ablage` zeigen. Steht im Titel kein Schlüssel (`HWS-Ablage · Uni`), die Erweiterung in `chrome://extensions` neu laden.
3. Zum Reparieren den Befehl aus der [Installation](../README.de.md#installation) in einem Terminal ausführen (meldet `native-host.sh` neu an, die Schlüssel bleiben) und den Browser neu starten. Bleiben die Ablagen sichtbar, **Exportieren / Importieren** öffnen, unter **Schlüssel für install.sh** auf **Kopieren** klicken und den kopierten Befehl in einem Terminal ausführen. Er trägt den Schlüssel ein und lädt das KWin-Skript neu, nach ein bis zwei Sekunden verschwinden die Ablagen aus der Taskleiste.

## `install.sh` bricht ab

- **`Es fehlen Programme, die install.sh braucht`**: Die darunter genannten Programme aus den [Voraussetzungen](../README.de.md#voraussetzungen) installieren. `install.sh` hat noch nichts geändert.
- **`Herunterladen fehlgeschlagen`**: `install.sh` hat das Release auf GitHub nicht erreicht, etwa ohne Internet. Es hat noch nichts geändert. Später erneut ausführen.
- **`Ungültiger Schlüssel`**: Hinter `install.sh` stand ein unvollständiger Schlüssel. Ohne Schlüssel trägt die Erweiterung ihn selbst ein. Unter **Exportieren / Importieren** bei **Schlüssel für install.sh** auf **Kopieren** klicken und den kopierten Befehl ausführen. Der Schlüssel besteht aus 24 Zeichen `0`–`9` und `a`–`f`.
- **`Could not connect to D-Bus server`**, **`Service 'org.kde.KWin' does not exist.`** oder **`Cannot find 'org.kde.kwin.Scripting.isScriptLoaded' in object /Scripting at org.kde.KWin`**: `install.sh` erreicht KWin nicht, etwa über SSH, in einer Textkonsole oder außerhalb von Plasma. `install.sh` hat noch nichts geändert. In einem Terminal in der Plasma-Sitzung erneut starten.
- **`KWin-Skript wurde nicht geladen`**: KWin war erreichbar, und das Paket samt `kwinrc` ist schon aktualisiert, aber KWin hat das Skript danach nicht geladen. Den Befehl aus der [Installation](../README.de.md#installation) in einem Terminal in der Plasma-Sitzung erneut ausführen (die Schlüssel bleiben) und prüfen, ob das Skript in den Systemeinstellungen unter *Fensterverwaltung → KWin-Skripte* geladen werden kann. Mit der entpackten Erweiterung ist das Repository nach `--update` schon auf dem neuen Stand; sobald `./install.sh` durchläuft, die Erweiterung in `chrome://extensions` neu laden.

## Tabs fehlen nach einem Neustart

Zeigt die Workspace-Liste „… Tabs nicht wiederhergestellt“, konnte Helium diese Tabs nicht neu anlegen. **Erneut versuchen** wechselt in den Workspace und legt sie noch einmal an. Fehlen Tabs ohne diesen Hinweis, kurz warten. Die Zuordnung nach dem Start dauert bis zu 20 Sekunden.

## Nach einem Neustart ist die Erweiterung weg und Ablagen zeigen `ERR_BLOCKED_BY_CLIENT`

Zeigt ein Fenster nach dem Start „jchklfejnmfphkbcpnhdejmeoncejjbe ist gesperrt – Diese Seite wurde von Helium blockiert“ und fehlt das Symbol der Erweiterung, hat Helium sie beim Start nicht geladen. Ursache ist ein Eintrag mit der alten ID aus der Zeit vor 0.3.0, der auf denselben Ordner zeigt (siehe [Umstieg auf die feste Erweiterungs-ID](./updating.de.md#einmalig-umstieg-auf-die-feste-erweiterungs-id-ab-version-030)). In `chrome://extensions` taucht keiner der beiden auf.

1. Die Ablage-Fenster mit der Fehlerseite **nicht schließen**, ihre Tabs gehören zu den Workspaces.
2. Helium beenden.
3. `./install.sh` im Repository-Ordner ausführen. Es meldet „Alte Einträge der Erweiterung entfernt“. Dafür braucht es `python3`. Läuft Helium noch, ändert es nichts und weist darauf hin.
4. Helium starten. Die Erweiterung lädt wieder mit Workspaces, Sicherung und Schlüssel, die Ablagen werden wieder versteckt. Tastenkürzel des alten Eintrags wie <kbd>Alt</kbd>+<kbd>W</kbd> hat sie übernommen.

## <kbd>Alt</kbd>+<kbd>W</kbd> öffnet die Workspace-Liste nicht

Chromium vergibt die Tastenkürzel aus `manifest.json` nur beim Installieren oder Aktualisieren der Erweiterung, und nur, wenn sie frei sind. Beim Umstieg auf die feste ID (ab 0.3.0) hatte der alte Eintrag <kbd>Alt</kbd>+<kbd>W</kbd> und <kbd>Alt</kbd>+<kbd>Q</kbd> noch, die Erweiterung ging deshalb leer aus. Hat eine ältere Fassung von `install.sh` den alten Eintrag entfernt, sind die Kürzel seitdem frei, gehören aber niemandem. Ebenso beim Umstieg auf die Version aus dem Chrome Web Store, solange die entpackte noch installiert ist. Fehlt direkt nach dem Installieren ein Kürzel, weist das Popup einmal darauf hin, **Tastenkürzel festlegen** öffnet `chrome://extensions/shortcuts`.

- Unter `chrome://extensions/shortcuts` bei „Workspaces für KDE Plasma“ die Kürzel selbst festlegen, oder
- bei der entpackten Erweiterung in `chrome://extensions` bei „Workspaces für KDE Plasma“ auf **Neu laden** klicken. Helium vergibt dabei die freien Kürzel nach, die nicht von Hand geändert wurden.

Bleibt ein Kürzel nach **Neu laden** leer, hat es eine andere Erweiterung. Unter `chrome://extensions/shortcuts` lässt es sich trotzdem setzen. Kommt es dort beim Eintippen nicht an oder reagiert es danach nicht, fängt es ein Kurzbefehl von Plasma ab (Systemeinstellungen → Tastatur → Kurzbefehle).

## Die Erweiterung ist deaktiviert oder reagiert nicht

Ist die Erweiterung in `chrome://extensions` ausgeschaltet, war meist der Entwicklermodus aus. Die Ablage-Fenster stehen dann in der Taskleiste. Den Entwicklermodus wieder einschalten, dann ist die Erweiterung wieder aktiv und markiert die Ablagen neu.

Sonst bei „Workspaces für KDE Plasma“ auf **Fehler** oder auf **Service Worker** klicken. Meldungen der Erweiterung beginnen mit `[workspaces]`. Oft hilft **Neu laden**, die Tabs bleiben dabei erhalten.
