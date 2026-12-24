# Aktualisieren und deinstallieren

[English](./updating.md) · **Deutsch** · [Zurück zur README](../README.de.md)

Wie Updates ablaufen, steht in der [README](../README.de.md#aktualisieren). Mit der Erweiterung aus dem Chrome Web Store ist nichts zu tun.

## Beim Neuladen

Beim Neuladen schließt Chromium alle Seiten der Erweiterung, auch die Ablage-Markierungen. Die Ablage-Fenster tauchen dann kurz in der Taskleiste auf, bis die Erweiterung sie nach ein bis zwei Sekunden wieder markiert. Die Tabs bleiben dabei, wo sie sind.

## Einmalig: vor dem Update auf Helium 0.22

Helium ab 0.22 teilt angeheftete Tabs zwischen allen Fenstern. Ältere Versionen der Erweiterung hefteten die Ablage-Markierung an, die Helium dann in jedes Fenster legt; Ablagen und Wechsel funktionieren so nicht mehr. Deshalb zuerst die Erweiterung aktualisieren und unter `chrome://extensions` neu laden, erst danach Helium. Zeigt Helium 0.22 schon in jedem Fenster Ablage-Markierungen (`chrome-extension://…/stash.html#…`) als angeheftete Tabs, diese lösen und schließen, dann die Erweiterung aktualisieren und neu laden. Sind die Workspaces danach durcheinander, den Export oder die neueste automatische Sicherung mit **Ersetzen** importieren.

## Einmalig: Umstieg auf die feste Erweiterungs-ID (ab Version 0.3.0)

Bis Version 0.2.23 hing die ID der Erweiterung vom Pfad ihres Ordners ab. Seit 0.3.0 legt das Feld `key` in `manifest.json` sie fest. Beim ersten Neuladen danach bekommt sie deshalb einmalig die neue ID `jchklfejnmfphkbcpnhdejmeoncejjbe`, und Helium behandelt sie wie eine neu installierte Erweiterung mit leerem Speicher: Workspaces, Sicherung, Einstellungen und Schlüssel fehlen, und Chromium schließt die Ablage-Seiten. Die Tabs bleiben in ihren Fenstern, die alten Ablagen sind danach normale minimierte Fenster. So kommt alles zurück:

1. **Vor dem Update exportieren:** In den Einstellungen der Workspace-Liste **Exportieren / Importieren** öffnen und den Export speichern. Fehlt er, geht auch die neueste Datei der automatischen Sicherung aus `Downloads/helium-workspaces/`, die mit dem jüngsten Änderungsdatum.
2. **Aktualisieren** wie in der [README](../README.de.md#aktualisieren) beschrieben: `./install.sh --update`, dann in `chrome://extensions` auf **Neu laden**. Diesen Umstieg gibt es nur mit der entpackten Erweiterung aus dem Repository-Ordner. Die Workspace-Liste zeigt danach nur „Standard“. Helium bis nach dem Import nicht neu starten, sonst stellt es die alten Ablagen als normale Fenster wieder her, und sie bleiben auch danach sichtbar.
3. **Importieren mit Ersetzen:** **Exportieren / Importieren** öffnen, die Datei aus Schritt 1 wählen, **Ersetzen** wählen und **Importieren** zweimal anklicken. Fenster, deren Tabs alle zu einem Workspace der Datei gehören, übernimmt die Erweiterung samt Tabs und Verlauf: Das sichtbare Fenster zeigt wieder seinen Workspace, die minimierten werden wieder Ablagen. Was darin fehlt, kommt aus der Datei dazu.
4. **Neuen Schlüssel eintragen:** **Exportieren / Importieren** öffnen, unter **Schlüssel für install.sh** auf **Kopieren** klicken und den Befehl in einem Terminal ausführen. Bis dahin stehen die Ablage-Fenster in der Taskleiste. `install.sh` nennt danach den alten und den neuen Schlüssel, den alten trägt `~/.local/share/helium-workspaces/app/install.sh --remove <alter Schlüssel>` aus.
5. **Einstellungen prüfen:** **Ablagen stummschalten**, **Ablagen entladen nach** und **Automatisch sichern** übernimmt der Import aus einer Datei von Version 0.2.22 oder neuer, sonst neu setzen. Selbst festgelegte Tastenkürzel unter `chrome://extensions/shortcuts` neu festlegen. Automatische Sicherungen mit Datum im Namen in `Downloads/helium-workspaces/`, von Versionen vor 0.3.5, räumt die Erweiterung nicht mehr auf, sie lassen sich von Hand löschen.

In den Einstellungen des Profils bleibt danach ein Eintrag mit der alten ID und demselben Ordner. Beim nächsten Start von Helium verhindert er, dass die Erweiterung lädt: Die Ablage-Seiten zeigen „… ist gesperrt“ mit `ERR_BLOCKED_BY_CLIENT`, das Symbol der Erweiterung fehlt. In `chrome://extensions` taucht der Eintrag nicht auf. Deshalb nach dem Import Helium beenden und `./install.sh` im Repository-Ordner ausführen (die Schlüssel bleiben). Es entfernt den alten Eintrag, siehe [Probleme beheben](./troubleshooting.de.md#nach-einem-neustart-ist-die-erweiterung-weg-und-ablagen-zeigen-err_blocked_by_client).

## Einmalig: von einer Version mit `extension/token.js`

Einmalig beim Update von einer Version, in der der Schlüssel noch in `extension/token.js` stand: Nach dem Neuladen legt die Erweiterung einen neuen Schlüssel an, und die Ablage-Fenster sind sichtbar. Nach dem Neuladen deshalb **Exportieren / Importieren** öffnen, unter **Schlüssel für install.sh** auf **Kopieren** klicken und den Befehl in einem Terminal ausführen. Eine alte `extension/token.js` im Repository-Ordner löscht `./install.sh` dort beim nächsten Aufruf.

## Deinstallieren

Ohne die Erweiterung verlieren die Ablage-Fenster ihre Markierung, ihre Tabs bleiben aber in den Fenstern. Damit keine Tabs unsichtbar weiterlaufen:

1. **Sichern.** In den Einstellungen der Workspace-Liste **Exportieren / Importieren** öffnen und den Export speichern.
2. **Alle Workspaces einmal anzeigen.** Einmal durch alle Workspaces wechseln, damit jeder als Fenster existiert. Workspaces, die nur in der Sicherung stehen (zum Beispiel nach einem Start mit neuer Tab-Seite), werden dabei angelegt. Hinweise „Tabs nicht wiederhergestellt“ mit **Erneut versuchen** erledigen.
3. **KWin-Skript entfernen.**

   ```bash
   ~/.local/share/helium-workspaces/app/install.sh --uninstall
   ```

   Das holt die Ablage-Fenster zurück in Taskleiste und Alt+Tab, entlädt dann das Skript, entfernt es und löscht seine Einträge aus `kwinrc`. Wie beim Installieren in einem Terminal in der Plasma-Sitzung ausführen. Erreicht es KWin nicht, bricht es ab, ohne etwas zu entfernen. Zum Schluss löscht es `~/.local/share/helium-workspaces/app/` samt `install.sh` und `native-host.sh` und meldet `native-host.sh` bei den Browsern ab.
4. **Erweiterung entfernen.** In `chrome://extensions` bei „Workspaces für KDE Plasma“ auf **Entfernen** klicken. Das löscht die Workspaces und die Sicherung aus dem Profil. Helium merkt sich das und installiert sie nicht wieder. Einen Klon des Repositorys kann man danach löschen. Die automatischen Sicherungen in `~/.local/share/helium-workspaces/backups/` bleiben, bis man sie selbst löscht.

Die Ablage-Fenster bleiben minimiert, bis man sie anklickt. Jedes enthält die Tabs eines Workspace. Die Tabs nach Wunsch zusammenführen oder schließen. Übrig gebliebene Tabs mit der Adresse `chrome-extension://…/stash.html#…` sind leer und können zu. Bleibt doch ein Fenster unsichtbar, Helium beenden und neu starten.
