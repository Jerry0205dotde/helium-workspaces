# Aktualisieren und deinstallieren

[English](./updating.md) · **Deutsch** · [Zurück zur README](../README.de.md)

Wie Updates ablaufen, steht in der [README](../README.de.md#aktualisieren). Mit der Erweiterung aus dem Chrome Web Store ist nichts zu tun.

## Beim Neuladen

Beim Neuladen schließt Chromium alle Seiten der Erweiterung, auch die Ablage-Markierungen. Die Ablage-Fenster tauchen dann kurz in der Taskleiste auf, bis die Erweiterung sie nach ein bis zwei Sekunden wieder markiert. Die Tabs bleiben dabei, wo sie sind.

## Deinstallieren

Ohne die Erweiterung verlieren die Ablage-Fenster ihre Markierung, ihre Tabs bleiben aber in den Fenstern. Damit keine Tabs unsichtbar weiterlaufen:

1. **Sichern.** In der Workspace-Liste **Exportieren / Importieren** öffnen und den Export speichern.
2. **Alle Workspaces einmal anzeigen.** Einmal durch alle Workspaces wechseln, damit jeder als Fenster existiert. Workspaces, die nur in der Sicherung stehen (zum Beispiel nach einem Start mit neuer Tab-Seite), werden dabei angelegt. Hinweise „Tabs nicht wiederhergestellt“ mit **Erneut versuchen** erledigen.
3. **KWin-Skript entfernen.**

   ```bash
   ~/.local/share/helium-workspaces/app/install.sh --uninstall
   ```

   Das holt die Ablage-Fenster zurück in Taskleiste und Alt+Tab, entlädt dann das Skript, entfernt es und löscht seine Einträge aus `kwinrc`. Wie beim Installieren in einem Terminal in der Plasma-Sitzung ausführen. Erreicht es KWin nicht, bricht es ab, ohne etwas zu entfernen. Zum Schluss löscht es `~/.local/share/helium-workspaces/app/` samt `install.sh` und `native-host.sh` und meldet `native-host.sh` bei den Browsern ab.
4. **Erweiterung entfernen.** In `chrome://extensions` bei „Workspaces für KDE Plasma“ auf **Entfernen** klicken. Das löscht die Workspaces und die Sicherung aus dem Profil. Helium merkt sich das und installiert sie nicht wieder. Einen Klon des Repositorys kann man danach löschen. Die automatischen Sicherungen in `~/.local/share/helium-workspaces/backups/` bleiben, bis man sie selbst löscht.

Die Ablage-Fenster bleiben minimiert, bis man sie anklickt. Jedes enthält die Tabs eines Workspace. Die Tabs nach Wunsch zusammenführen oder schließen. Übrig gebliebene Tabs mit der Adresse `chrome-extension://…/stash.html#…` sind leer und können zu. Bleibt doch ein Fenster unsichtbar, Helium beenden und neu starten.
